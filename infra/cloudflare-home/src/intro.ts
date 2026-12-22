// SPDX-License-Identifier: AGPL-3.0-or-later
// IntroGate role (INVITES_INTROGATE_AND_SPAM.md section 5/6). One Durable Object per recipient service. The recipient (holder
// of the service capability) issues narrow tickets; an unknown sender submits one sealed MessageRequest per use. The gate
// rejects before any expensive work: ticket shape, expiry, use count, payload limit, queue quota and a per-service rate.
// It cannot open a request, learns no sender identity, and a ticket is never account or relationship authority.
//
// ticket_id = service_prefix(8) || random(8): the frozen 16-byte id carries the routing prefix, so a Home needs no global
// ticket index. Guessing a ticket id succeeds with probability 2^-64 per attempt against a per-service rate limit.
import { DurableObject } from "cloudflare:workers";
import {
  HomeError, concat, decodeTicketParams, encodeDrainResponse, encodeDepositReceipt, encodeTicketList, quotaDetail, sha256, parseDeposit,
  type IntroTicketRequest, type IntroductionTicket, type RelayDrainRequest,
} from "@om/home-wire";
import type { Env } from "./env";
import { closed, closesAt, noteEnding, noteMaker } from "./guest-made";
import { LIMITS, limitsOf } from "./limits";
import { MAILBOX_SCHEMA, cursorOf, enqueue, nextExpiry, page, purgeExpired } from "./mailbox";
import { metaNumber, metaString, one, run, setMeta, metered, type Metered } from "./sql";
import { capHash, fingerprint, nowSeconds, reply, takeToken, type Reply } from "./util";

const SCHEMA = `${MAILBOX_SCHEMA}
CREATE TABLE IF NOT EXISTS tickets (id BLOB PRIMARY KEY, expires_at INTEGER NOT NULL, max_uses INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, payload_limit INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS uses (ticket_id BLOB NOT NULL, fp TEXT NOT NULL, PRIMARY KEY (ticket_id, fp));
`;

export class IntroGate extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly store: Metered;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = metered(ctx, env);
    this.sql = this.store.sql;
    this.sql.exec(SCHEMA);
  }

  private get hard(): boolean {
    return this.env.OM_HARD_FREE_TIER === "1";
  }

  private async schedule(): Promise<void> {
    const t = nextExpiry(this.sql);
    const tickets = one<{ t: number | null }>(this.sql, "SELECT MIN(expires_at) AS t FROM tickets")?.t ?? undefined;
    const soonest = [t, tickets, closesAt(this.sql)].filter((x): x is number => x !== undefined);
    if (soonest.length === 0) { await this.ctx.storage.deleteAlarm(); return; }
    await this.store.setAlarm(Math.max(Date.now() + 1000, Math.min(...soonest) * 1000 + 1000));
  }

  override async alarm(): Promise<void> {
    const now = nowSeconds();
    if (closed(this.sql)) { // the guest's floor is over: nothing stays
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      await this.store.emptied();
      this.sql.exec(SCHEMA);
      return;
    }
    purgeExpired(this.sql, now);
    run(this.sql, "DELETE FROM uses WHERE ticket_id IN (SELECT id FROM tickets WHERE expires_at + ? < ?)", LIMITS.skewSeconds, now);
    run(this.sql, "DELETE FROM tickets WHERE expires_at + ? < ?", LIMITS.skewSeconds, now);
    await this.schedule();
  }

  /** The guest who made this service has left (guests.ts): it works for the 30-day floor, then closes and keeps nothing (R-266). */
  async guestEnded(endedAt: number, guestId: string): Promise<void> {
    if (noteEnding(this.sql, endedAt, guestId)) await this.schedule();
  }

  /** Recipient authority over this service: first use claims it, every later use must present the same capability. */
  private async serviceAuth(cap: Uint8Array, claim: boolean): Promise<void> {
    const h = await capHash(cap);
    const owner = metaString(this.sql, "owner");
    if (owner === undefined) {
      if (!claim) throw new HomeError("unauthorized");
      setMeta(this.sql, "owner", h);
      return;
    }
    if (owner !== h) throw new HomeError("unauthorized");
  }

  issueTickets(cap: Uint8Array, req: IntroTicketRequest, maker = ""): Promise<Reply> {
    return reply(async () => {
      let params;
      try { params = decodeTicketParams(req.params); } catch { throw new HomeError("invalid_request"); }
      const count = req.count ?? 1;
      if (count < 1 || count > 16) throw new HomeError("invalid_request");
      if (params.ttlSeconds < 1 || params.ttlSeconds > LIMITS.maxTicketSeconds || params.maxUses < 1 || params.maxUses > LIMITS.maxTicketUses
        || params.payloadLimitBytes < 1 || params.payloadLimitBytes > LIMITS.maxTicketPayload) throw new HomeError("policy_denied");
      // A retried issue request returns the same tickets: ids derive from (service, request_id, index).
      if (closed(this.sql)) throw new HomeError("revoked");
      await this.serviceAuth(cap, true);
      noteMaker(this.sql, maker);
      const prefix = cap.slice(0, 8);
      const now = nowSeconds();
      const active = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM tickets WHERE revoked = 0 AND expires_at + ? >= ?", LIMITS.skewSeconds, now)?.n ?? 0;
      const out: IntroductionTicket[] = [];
      const binding = (await sha256(prefix)).slice(0, 16);
      // The recipient's Core signs its own ticket and names it after the invite (ADR-0181 section 4): it may name the id, which
      // must route to this service (same 8-byte prefix) and then stands for exactly one ticket.
      if (params.ticketId && (count !== 1 || !params.ticketId.subarray(0, 8).every((b, i) => b === prefix[i]))) throw new HomeError("invalid_request");
      for (let i = 0; i < count; i++) {
        const idTail = (await sha256(prefix, req.requestId, new Uint8Array([i]))).slice(0, 8);
        const id = params.ticketId ?? concat(prefix, idTail);
        const row = one<{ expires_at: number; max_uses: number; payload_limit: number }>(this.sql, "SELECT expires_at, max_uses, payload_limit FROM tickets WHERE id = ?", id);
        // A named ticket that exists keeps the terms it was opened with: a retry is the same call, anything else is another invite's id.
        if (row && params.ticketId && (row.max_uses !== params.maxUses || row.payload_limit !== params.payloadLimitBytes)) throw new HomeError("invalid_request");
        if (!row) {
          if (active + out.length >= LIMITS.maxTicketsPerService) throw new HomeError("quota", { detail: quotaDetail(4, this.hard) });
          run(this.sql, "INSERT INTO tickets (id, expires_at, max_uses, payload_limit) VALUES (?, ?, ?, ?)", id, now + params.ttlSeconds, params.maxUses, params.payloadLimitBytes);
        }
        out.push({
          ticketId: id, serviceBinding: binding, expiresAt: row?.expires_at ?? now + params.ttlSeconds, maxUses: row?.max_uses ?? params.maxUses,
          payloadLimitBytes: row?.payload_limit ?? params.payloadLimitBytes, nonce: (await sha256(id, new Uint8Array([1]))).slice(0, 16),
          ...(params.allowAttachments === undefined ? {} : { allowAttachments: params.allowAttachments }),
          ...(params.allowCalls === undefined ? {} : { allowCalls: params.allowCalls }),
        });
      }
      await this.schedule();
      return encodeTicketList(out);
    });
  }

  /** Revoke one ticket (idempotent). */
  revokeTicket(cap: Uint8Array, ticketId: Uint8Array): Promise<Reply> {
    return reply(async () => {
      await this.serviceAuth(cap, false);
      run(this.sql, "UPDATE tickets SET revoked = 1 WHERE id = ?", ticketId);
      return new Uint8Array(0);
    });
  }

  /** `POST /v1/intro/requests`: no credential beyond the ticket inside the MessageRequest. */
  submit(request: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const now = nowSeconds();
      const mr = (() => { try { return parseDeposit(request); } catch { return undefined; } })();
      if (mr?.kind !== "message_request") throw new HomeError("invalid_request");
      if (closed(this.sql)) throw new HomeError("admission_denied");
      const ticket = one<{ expires_at: number; max_uses: number; used: number; payload_limit: number; revoked: number }>(
        this.sql, "SELECT expires_at, max_uses, used, payload_limit, revoked FROM tickets WHERE id = ?", mr.ticketId);
      if (!ticket || ticket.revoked) throw new HomeError("admission_denied"); // unknown, revoked: one answer, no oracle
      if (ticket.expires_at + LIMITS.skewSeconds < now) throw new HomeError("expired");
      // The rate limit is charged only to requests that name a real ticket, so junk aimed at a service's public ticket prefix
      // cannot starve the people holding real tickets.
      const t = takeToken(metaNumber(this.sql, "tokens", LIMITS.submitBurst), metaNumber(this.sql, "tokens_at", now), now, LIMITS.submitBurst, LIMITS.submitRefillPerSecond);
      setMeta(this.sql, "tokens", t.tokens);
      setMeta(this.sql, "tokens_at", now);
      if (!t.allowed) throw new HomeError("rate_limited", { retryAfterSeconds: t.waitSeconds });
      if (request.length > ticket.payload_limit + 1024) throw new HomeError("payload_too_large"); // framing + HPKE enc + tag over the payload limit
      const fp = await fingerprint(request);
      const retry = one(this.sql, "SELECT 1 AS x FROM uses WHERE ticket_id = ? AND fp = ?", mr.ticketId, fp) !== undefined;
      if (!retry && ticket.used >= ticket.max_uses) throw new HomeError("spent_token");
      purgeExpired(this.sql, now);
      const pending = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM items")?.n ?? 0;
      if (!retry && pending >= LIMITS.maxPendingRequests) throw new HomeError("quota", { detail: quotaDetail(1, this.hard) });
      const q = enqueue(this.sql, { bytes: request, fp, tupleKey: undefined, expiresAt: Math.min(ticket.expires_at, now + LIMITS.maxRetentionSeconds), capHash: undefined, hard: this.hard, maxItems: limitsOf(this.env).maxQueueItems, maxBytes: limitsOf(this.env).maxQueueBytes });
      if (!retry) {
        run(this.sql, "INSERT INTO uses (ticket_id, fp) VALUES (?, ?)", mr.ticketId, fp);
        run(this.sql, "UPDATE tickets SET used = used + 1 WHERE id = ?", mr.ticketId);
      }
      await this.schedule();
      return encodeDepositReceipt({ itemId: q.id, seq: q.seq });
    });
  }

  /** Drain accepted requests with sequence greater than `after`; items at or below `after` are acknowledged and deleted. */
  drain(req: RelayDrainRequest): Promise<Reply> {
    return reply(async () => {
      if (closed(this.sql)) throw new HomeError("revoked");
      await this.serviceAuth(req.cap, false);
      const after = req.after ?? 0;
      run(this.sql, "DELETE FROM items WHERE seq <= ?", after);
      const p = page(this.sql, after, nowSeconds());
      const last = p.items.at(-1);
      await this.schedule();
      return encodeDrainResponse({ items: p.items.map((i) => ({ id: i.id, bytes: i.bytes, seq: i.seq })), ...(p.more && last ? { next: cursorOf(last.seq) } : {}) });
    });
  }
}

