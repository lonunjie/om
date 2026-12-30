// SPDX-License-Identifier: AGPL-3.0-or-later
// One Durable Object per relay queue (SQLite-backed). It stores sealed ciphertext it cannot open, behind separate deposit
// and receive capabilities it holds only as hashes. It never learns who deposits, who drains, an AccountID or a name.
import { DurableObject } from "cloudflare:workers";
import {
  CborError, HomeError, WAKE_AUTH_SECONDS, WAKE_CLOSE, WAKE_FRAME_MAX, WAKE_PING, WAKE_PONG, WAKE_SUBPROTOCOL, concat, decodeWakeAuth, encodeWakeEvent, encodeDepositCapabilityRecord, encodeDepositReceipt, encodeDrainResponse, encodePresenceResponse, encodeRotateResponse, parseDeposit, quotaDetail,
  type DepositCapabilityRecord, type MintDepositCapabilityRequest, type PresenceRequest, type PresenceState, type WakeAuth, type QueueCreateRequest, type QueueRetireRequest, type RelayAckRequest, type RelayDepositRequest, type RelayDrainRequest, type RelayRotateRequest,
} from "@om/home-wire";
import type { Env } from "./env";
import { fail } from "./http";
import { pushOn } from "./capabilities";
import { DAY, GUEST_LIMITS, LIMITS, MAILBOX_CLOSES_HEADER, limitsOf } from "./limits";
import { depositCapStatus, receiveStatus, sealedExpiry } from "./rules";
import { MAILBOX_SCHEMA, ack, cursorOf, enqueue, nextExpiry, page, purgeExpired } from "./mailbox";
import { metaNumber, metaString, one, run, setMeta, metered, type Metered } from "./sql";
import { capHash, fingerprint, nowSeconds, randomBytes, reply, takeToken, type Reply } from "./util";

const SCHEMA = `${MAILBOX_SCHEMA}
CREATE TABLE IF NOT EXISTS dcaps (hash TEXT PRIMARY KEY, id BLOB NOT NULL, generation INTEGER NOT NULL, expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0, max_items INTEGER, tokens REAL NOT NULL, tokens_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS dcaps_id ON dcaps (id);
`;

/**
 * ADR-0229 section 3. A queue no one has used for this long is retired by the Home itself: 400 days, or the longest lifetime a
 * grant on it could carry plus 14 days when that is longer. A grant lifetime is bounded by the mint cap.
 */
const MAX_GRANT_SECONDS = LIMITS.maxRetentionSeconds * 4;
const IDLE_SECONDS = Math.max(400 * DAY, MAX_GRANT_SECONDS + 14 * DAY);

/** Per-socket state, kept in the socket attachment so it survives hibernation. `at` is the connect time (ms since epoch). */
interface WakeState { readonly authed: boolean; readonly at: number; readonly share?: boolean }

/**
 * Presence (ADR-0403). A client pings every 45 seconds, so a socket silent for longer than `PRESENCE_LIVE_MS` is not counted as
 * connected. The one stored time is rounded down to `PRESENCE_STEP` seconds and is not told once older than `PRESENCE_KEEP`.
 */
const PRESENCE_LIVE_MS = 100_000;
const PRESENCE_STEP = 300;
const PRESENCE_KEEP = 30 * DAY;

interface CapRow { hash: string; id: Uint8Array; generation: number; expires_at: number | null; revoked: number; max_items: number | null; tokens: number; tokens_at: number }

export class MailboxQueue extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly store: Metered;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = metered(ctx, env);
    this.sql = this.store.sql;
    this.sql.exec(SCHEMA);
    // Keepalive without waking the object: a client `ping` is answered by the runtime while the queue sleeps.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(WAKE_PING, WAKE_PONG));
  }

  /** A queue a hosted guest made (ADR-0354) keeps the guest's small limits for its whole life. */
  private get guest(): boolean {
    return metaNumber(this.sql, "guest", 0) === 1;
  }

  private get hard(): boolean {
    return this.env.OM_HARD_FREE_TIER === "1";
  }

  private exists(): boolean {
    return metaString(this.sql, "receive") !== undefined;
  }

  /** A retired queue answers `revoked` to everything routed to its address until its tombstone is swept (ADR-0229 section 3). */
  private retired(): boolean {
    return metaNumber(this.sql, "retired_day", -1) >= 0;
  }

  private notRetired(): void {
    if (this.retired()) throw new HomeError("revoked");
  }

  /** Records that the queue was used today (day granularity, written at most once a day) so the idle sweep can tell. */
  private touch(): void {
    const day = Math.floor(nowSeconds() / DAY);
    if (metaNumber(this.sql, "active_day", -1) !== day) setMeta(this.sql, "active_day", day);
  }

  /** The moment an unused queue retires itself, from its last day of use. */
  private idleAt(): number | undefined {
    const day = metaNumber(this.sql, "active_day", -1);
    if (day < 0 || !this.exists()) return undefined;
    return (day + 1) * DAY + Math.max(IDLE_SECONDS, metaNumber(this.sql, "grant_horizon", 0) + 14 * DAY);
  }

  /** A queue whose maker's place ended (a guest, or a removed device: ADR-0377) closes at the end of the 30-day floor (R-266); any other queue never closes this way. */
  private closesAt(): number | undefined {
    const at = metaNumber(this.sql, "closes_at", -1);
    return at < 0 || !this.exists() ? undefined : at;
  }

  /**
   * The guest registry says this guest's place ended at `endedAt` (removed, left, or the grant ran out). The queue keeps taking deposits and
   * serving drains until the 30-day floor is over, says so on every drain, and then retires (the typed closed answer, `revoked`). `moved`:
   * the guest finished setting up elsewhere, so deposits are answered `moved` and the sender uses the newer route the contact already sent it
   * (never a pointer from here: a Home's word is not a route). A queue made under a device admission (ADR-0377) ends the same way when the
   * device is removed, always as `moved`: it takes nothing more, at once. A queue made with the main secret is never closed this way.
   */
  async guestEnded(endedAt: number, moved: boolean, guestId?: string): Promise<void> {
    if (this.retired() || !this.exists()) return;
    // A queue's address is known to contacts, so another guest can be counted for it without having made it: only its maker's end closes it.
    const maker = metaString(this.sql, "maker");
    if (maker === undefined ? !this.guest : maker !== guestId) return;
    const known = metaNumber(this.sql, "ended_at", -1);
    const at = known < 0 ? endedAt : Math.min(known, endedAt);
    setMeta(this.sql, "ended_at", at);
    setMeta(this.sql, "closes_at", at + GUEST_LIMITS.closureFloorSeconds);
    if (moved) setMeta(this.sql, "moved", 1);
    await this.schedule();
  }

  /**
   * Retires the queue: everything it held goes (items, replay rows, receive and admin hashes, grants) and only a tombstone of
   * its address stays, with the day it was retired and the moment the tombstone may be swept: the later of the longest grant
   * lifetime ever issued on it and the retry horizon. `keep` is the idempotency row of the retire request, which lives that long.
   */
  private retireNow(now: number, keep?: { rid: string; fp: string; result: Uint8Array }): void {
    const horizon = Math.max(metaNumber(this.sql, "grant_horizon", 0), this.dcapHorizon(now), LIMITS.idempotencySeconds);
    run(this.sql, "DELETE FROM items");
    run(this.sql, "DELETE FROM seen");
    run(this.sql, "DELETE FROM ops");
    run(this.sql, "DELETE FROM dcaps");
    run(this.sql, "DELETE FROM meta");
    setMeta(this.sql, "retired_day", Math.floor(now / DAY));
    setMeta(this.sql, "tomb_until", now + horizon);
    if (keep) run(this.sql, "INSERT OR REPLACE INTO ops (request_id, fp, result, expires_at) VALUES (?, ?, ?, ?)", keep.rid, keep.fp, keep.result, now + horizon);
    this.closeWake(WAKE_CLOSE.unauthorized);
  }

  /** The longest remaining lifetime of any grant now held: a grant without its own expiry counts as the mint cap. */
  private dcapHorizon(now: number): number {
    const rows = this.sql.exec("SELECT expires_at FROM dcaps WHERE revoked = 0").toArray() as unknown as { expires_at: number | null }[];
    return rows.reduce((m, r) => Math.max(m, r.expires_at === null ? MAX_GRANT_SECONDS : Math.max(0, r.expires_at - now)), 0);
  }

  /** Idempotency: the same request_id and the same operation fingerprint returns the stored outcome; a different one is invalid_request. */
  private async replay(requestId: Uint8Array, fp: string): Promise<Uint8Array | undefined> {
    return this.replayById(await fingerprint(requestId), fp);
  }

  private replayById(rid: string, fp: string): Uint8Array | undefined {
    const r = one<{ fp: string; result: Uint8Array }>(this.sql, "SELECT fp, result FROM ops WHERE request_id = ?", rid);
    if (!r) return undefined;
    if (r.fp !== fp) throw new HomeError("invalid_request", { hint: "request_id reused with different operation" });
    return new Uint8Array(r.result);
  }

  private async remember(requestId: Uint8Array, fp: string, result: Uint8Array, ttl: number): Promise<void> {
    this.rememberById(await fingerprint(requestId), fp, result, ttl);
  }

  private rememberById(rid: string, fp: string, result: Uint8Array, ttl: number): void {
    run(this.sql, "INSERT OR REPLACE INTO ops (request_id, fp, result, expires_at) VALUES (?, ?, ?, ?)", rid, fp, result, nowSeconds() + ttl);
    run(this.sql, "DELETE FROM ops WHERE rowid <= (SELECT MAX(rowid) FROM ops) - ?", LIMITS.maxReplayRows);
  }

  private async schedule(): Promise<void> {
    const due = this.retired() ? metaNumber(this.sql, "tomb_until") : [nextExpiry(this.sql), this.idleAt(), this.closesAt()].reduce<number | undefined>((m, t) => (t === undefined ? m : m === undefined ? t : Math.min(m, t)), undefined);
    if (due === undefined) { await this.ctx.storage.deleteAlarm(); return; }
    await this.store.setAlarm(Math.max(Date.now() + 1000, due * 1000 + 1000));
  }

  override async alarm(): Promise<void> {
    const now = nowSeconds();
    if (this.retired()) {
      if (now >= metaNumber(this.sql, "tomb_until")) {
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll(); // the tombstone is past its horizon: the address is unknown again, and nothing stays
        await this.store.emptied();
      } else await this.schedule();
      return;
    }
    const idle = this.idleAt();
    const closes = this.closesAt();
    if ((idle !== undefined && now >= idle) || (closes !== undefined && now >= closes)) {
      this.ctx.storage.transactionSync(() => { this.retireNow(now); });
      await this.schedule();
      return;
    }
    purgeExpired(this.sql, nowSeconds());
    run(this.sql, "DELETE FROM dcaps WHERE expires_at IS NOT NULL AND expires_at + ? < ? AND revoked = 0", LIMITS.skewSeconds, nowSeconds());
    await this.schedule();
  }

  // ---------------------------------------------------------------------------------------------------- create

  create(req: QueueCreateRequest, guest = false, maker = ""): Promise<Reply> {
    return reply(async () => {
      const fp = await fingerprint(req.receiveCap, req.depositCap, req.adminCap ?? new Uint8Array(0));
      const done = await this.replay(req.requestId, fp);
      if (done) return done;
      const [rh, dh, ah] = [await capHash(req.receiveCap), await capHash(req.depositCap), req.adminCap ? await capHash(req.adminCap) : undefined];
      this.notRetired();
      if (this.exists()) {
        const same = metaString(this.sql, "receive") === rh && one(this.sql, "SELECT 1 AS x FROM dcaps WHERE hash = ? AND generation = 0", dh) !== undefined && (metaString(this.sql, "admin") ?? undefined) === ah;
        if (!same) throw new HomeError("unauthorized");
      } else {
        setMeta(this.sql, "receive", rh);
        setMeta(this.sql, "generation", 0);
        if (ah !== undefined) setMeta(this.sql, "admin", ah);
        if (guest) setMeta(this.sql, "guest", 1);
        if (maker !== "") setMeta(this.sql, "maker", maker);
        run(this.sql, "INSERT INTO dcaps (hash, id, generation, tokens, tokens_at) VALUES (?, ?, 0, ?, ?)", dh, randomBytes(16), LIMITS.depositBurst, nowSeconds());
      }
      this.touch();
      const out = new Uint8Array(0);
      await this.remember(req.requestId, fp, out, LIMITS.idempotencySeconds);
      await this.schedule();
      return out;
    });
  }

  /** Which guest made this queue, told to a holder of one of its deposit capabilities (ADR-0453); "" when no guest did. */
  async guestMaker(cap: Uint8Array): Promise<string> {
    const hash = await capHash(cap);
    return this.guest && one(this.sql, "SELECT 1 AS x FROM dcaps WHERE hash = ?", hash) !== undefined ? (metaString(this.sql, "maker") ?? "") : "";
  }

  // ---------------------------------------------------------------------------------------------------- deposit

  /** `quiet`: an open app still hears of it, but nobody is woken for it (ADR-0387). */
  deposit(req: RelayDepositRequest, quiet = false): Promise<Reply> {
    return reply(async () => {
      const bytes = req.envelope;
      const [rid, fp, hash, wrapperFp] = await Promise.all([
        fingerprint(req.requestId), fingerprint(req.cap, bytes), capHash(req.cap), fingerprint(bytes),
      ]);
      let view: ReturnType<typeof parseDeposit> | undefined;
      if (bytes.length <= LIMITS.maxDepositBytes) {
        try { view = parseDeposit(bytes); } catch { /* Report after checking the capability. */ }
      }
      const tupleKey = view?.kind === "sealed"
        ? `${await fingerprint(view.deliveryKeyId)}:${await fingerprint(view.deliveryId)}`
        : undefined;
      const result = this.ctx.storage.transactionSync(() => {
        const done = this.replayById(rid, fp);
        if (done) return { out: done };
        this.notRetired();
        const now = nowSeconds();
        // A forged, truncated or other-queue capability and a full queue answer identically (PC-A02).
        const full = (): HomeError => new HomeError("quota", { detail: quotaDetail(1, this.hard) });
        const cap = one<CapRow>(this.sql, "SELECT * FROM dcaps WHERE hash = ?", hash);
        if (!this.exists() || !cap) throw full();
        const status = depositCapStatus({ revoked: cap.revoked === 1, expiresAt: cap.expires_at, generation: cap.generation }, { current: metaNumber(this.sql, "generation"), overlapUntil: metaNumber(this.sql, "overlap_until") }, now);
        if (status !== "ok") throw new HomeError(status);
        // Only a holder of a good capability learns that the person moved: a forged one still gets the same answer as a full queue (PC-A02).
        if (metaNumber(this.sql, "moved", 0) === 1) throw new HomeError("moved");
        if (bytes.length > (this.guest ? GUEST_LIMITS.maxDepositBytes : LIMITS.maxDepositBytes)) throw new HomeError("payload_too_large");
        if (view === undefined) throw new HomeError("invalid_request", { hint: "not a sealed delivery envelope or message request" });
        let expiresAt = now + LIMITS.defaultRetentionSeconds;
        if (view.kind === "sealed") {
          const e = sealedExpiry(view.expiresAt, now);
          if (!e.ok) throw new HomeError(e.error);
          expiresAt = e.retainUntil;
        }
        purgeExpired(this.sql, now);
        const known = one(this.sql, "SELECT 1 AS x FROM seen WHERE fp = ?", wrapperFp) !== undefined;
        if (!known) {
          if (cap.max_items !== null) {
            const n = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM items WHERE cap_hash = ?", cap.hash)?.n ?? 0;
            if (n >= cap.max_items) throw full();
          }
          const t = takeToken(cap.tokens, cap.tokens_at, now, LIMITS.depositBurst, LIMITS.depositRefillPerSecond);
          if (!t.allowed) throw new HomeError("rate_limited", { retryAfterSeconds: t.waitSeconds });
          run(this.sql, "UPDATE dcaps SET tokens = ?, tokens_at = ? WHERE hash = ?", t.tokens, now, cap.hash);
        }
        const limits = this.guest ? { ...limitsOf(this.env), maxQueueItems: GUEST_LIMITS.maxQueueItems, maxQueueBytes: GUEST_LIMITS.maxQueueBytes } : limitsOf(this.env);
        const q = enqueue(this.sql, { bytes, fp: wrapperFp, tupleKey, expiresAt, capHash: cap.hash, hard: this.hard, maxItems: limits.maxQueueItems, maxBytes: limits.maxQueueBytes });
        this.touch();
        const out = encodeDepositReceipt({ itemId: q.id, seq: q.seq });
        this.rememberById(rid, fp, out, LIMITS.idempotencySeconds);
        return { out, seq: q.duplicate ? undefined : q.seq };
      });
      if ("seq" in result) {
        await this.schedule();
        if (result.seq !== undefined && this.wake(result.seq) === 0 && !quiet) this.pushWake();
      }
      return result.out;
    });
  }

  // ---------------------------------------------------------------------------------------------------- receive side

  /** Current receive capability always; the previous one only during the rotation overlap. */
  private async receiveAuth(cap: Uint8Array, forAck: boolean): Promise<void> {
    const h = await capHash(cap);
    this.notRetired();
    if (!this.exists()) throw new HomeError("unauthorized");
    if (metaNumber(this.sql, "revoked") === 1) throw new HomeError("revoked");
    const s = receiveStatus(h, metaString(this.sql, "receive"), metaString(this.sql, "prev_receive"), metaNumber(this.sql, "overlap_until"), nowSeconds());
    if (s === "current" || s === "previous_in_overlap") { this.touch(); return; }
    if (s === "previous_expired") throw new HomeError(forAck ? "stale_generation" : "revoked");
    throw new HomeError("unauthorized");
  }

  async drain(req: RelayDrainRequest): Promise<Reply> {
    const r = await this.drainPage(req);
    const closes = this.closesAt();
    // The closure announced through the mailbox itself (R-266): only the holder of the receive capability sees it.
    return r.ok && closes !== undefined ? { ...r, headers: { [MAILBOX_CLOSES_HEADER]: String(closes) } } : r;
  }

  private drainPage(req: RelayDrainRequest): Promise<Reply> {
    return reply(async () => {
      await this.receiveAuth(req.cap, false);
      const now = nowSeconds();
      const p = page(this.sql, req.after ?? 0, now);
      const last = p.items.at(-1);
      return encodeDrainResponse({
        items: p.items.map((i) => ({ id: i.id, bytes: i.bytes, seq: i.seq })),
        ...(p.more && last ? { next: cursorOf(last.seq) } : {}),
      });
    });
  }

  ack(req: RelayAckRequest): Promise<Reply> {
    return reply(async () => {
      const fp = await fingerprint(req.cap, ...req.itemIds);
      const done = await this.replay(req.requestId, fp);
      if (done) return done;
      await this.receiveAuth(req.cap, true);
      if (ack(this.sql, req.itemIds) === 0) throw new HomeError("not_found");
      const out = new Uint8Array(0);
      await this.remember(req.requestId, fp, out, LIMITS.idempotencySeconds);
      await this.schedule();
      return out;
    });
  }

  rotate(req: RelayRotateRequest): Promise<Reply> {
    return reply(async () => {
      const fp = await fingerprint(req.cap);
      const done = await this.replay(req.requestId, fp);
      if (done) return done;
      const h = await capHash(req.cap);
      this.notRetired();
      if (!this.exists() || metaString(this.sql, "receive") !== h) {
        if (this.exists() && metaString(this.sql, "prev_receive") === h) throw new HomeError("stale_generation");
        throw new HomeError(metaNumber(this.sql, "revoked") === 1 ? "revoked" : "unauthorized");
      }
      const prefix = req.cap.slice(0, 16);
      const gen = metaNumber(this.sql, "generation") + 1;
      const receiveCap = concat(prefix, randomBytes(32));
      const depositCap = concat(prefix, randomBytes(32));
      const overlapUntil = nowSeconds() + LIMITS.rotateOverlapSeconds;
      setMeta(this.sql, "prev_receive", h);
      setMeta(this.sql, "receive", await capHash(receiveCap));
      setMeta(this.sql, "generation", gen);
      setMeta(this.sql, "overlap_until", overlapUntil);
      run(this.sql, "INSERT INTO dcaps (hash, id, generation, tokens, tokens_at) VALUES (?, ?, ?, ?, ?)", await capHash(depositCap), randomBytes(16), gen, LIMITS.depositBurst, nowSeconds());
      this.closeWake(WAKE_CLOSE.superseded); // sockets authenticated with the old capability reconnect with the new one
      const out = encodeRotateResponse({ receiveCap, depositCap, overlapUntil });
      await this.remember(req.requestId, fp, out, LIMITS.rotateResultSeconds);
      return out;
    });
  }

  // ---------------------------------------------------------------------------------------------------- wake (om.relay.wake.v1)
  //
  // A hibernatable WebSocket per connected client. The object sleeps between messages, so an idle queue costs nothing; a
  // deposit sends the awake sockets one small frame (the new sequence) and the client drains with the ordinary `drain`.
  // The frame carries no content. The only authority is the receive capability in the client's first frame.

  /** The Worker has already checked the upgrade and the routing label; this accepts the socket or refuses it with a typed answer. */
  override fetch(): Response {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length >= LIMITS.maxWakeSockets) {
      // Make room for an owner: the oldest socket that never authenticated goes first. Only if none exists is the newcomer refused.
      const stale = sockets
        .map((s) => ({ s, st: this.wakeState(s) }))
        .filter((x) => !x.st.authed)
        .sort((a, b) => a.st.at - b.st.at)[0];
      if (!stale) return fail("rate_limited", { retryAfterSeconds: 30 });
      stale.s.close(WAKE_CLOSE.tooMany, "replaced");
    }
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ authed: false, at: Date.now() } satisfies WakeState);
    return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": WAKE_SUBPROTOCOL, "Cache-Control": "no-store" } });
  }

  private wakeState(ws: WebSocket): WakeState {
    const a = ws.deserializeAttachment() as Partial<WakeState> | null;
    return { authed: a?.authed === true, at: typeof a?.at === "number" ? a.at : 0, share: a?.share === true };
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const st = this.wakeState(ws);
    // Only `ping` (answered by the runtime) is text. After authentication the client sends nothing else.
    if (typeof message === "string" || message.byteLength > WAKE_FRAME_MAX || st.authed) { ws.close(WAKE_CLOSE.badFrame, "bad frame"); return; }
    if (Date.now() > st.at + WAKE_AUTH_SECONDS * 1000) { ws.close(WAKE_CLOSE.authTimeout, "too late"); return; }
    let auth: WakeAuth;
    try { auth = decodeWakeAuth(new Uint8Array(message)); } catch (e) {
      if (e instanceof CborError) { ws.close(WAKE_CLOSE.badFrame, "bad frame"); return; }
      throw e;
    }
    try { await this.receiveAuth(auth.cap, false); } catch (e) {
      // A forged capability, a queue that does not exist and a revoked one all end the same way: no existence oracle.
      if (e instanceof HomeError) { ws.close(WAKE_CLOSE.unauthorized, "unauthorized"); return; }
      throw e;
    }
    this.sharePresence(auth.share === true);
    ws.serializeAttachment({ authed: true, at: st.at, share: auth.share === true } satisfies WakeState);
    ws.send(encodeWakeEvent({ kind: "ready", seq: metaNumber(this.sql, "next_seq", 1) - 1 }));
  }

  override webSocketClose(ws: WebSocket, code: number): void {
    this.leftAt(ws);
    try { ws.close(code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000, "bye"); } catch { /* already closed */ }
  }

  override webSocketError(ws: WebSocket): void {
    this.leftAt(ws);
    try { ws.close(1011, "error"); } catch { /* already closed */ }
  }

  // ---------------------------------------------------------------------------------------------------- presence (om.relay.presence.v1)

  /** The owner's latest word wins: a connection that does not share removes the mark and the stored time. */
  private sharePresence(share: boolean): void {
    if (share === (metaNumber(this.sql, "presence", 0) === 1)) return;
    if (share) setMeta(this.sql, "presence", 1);
    else run(this.sql, "DELETE FROM meta WHERE k IN ('presence', 'seen_at')");
  }

  /** When this socket was last heard from: its last ping, or its connect time. */
  private heardAt(ws: WebSocket): number {
    return this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? this.wakeState(ws).at;
  }

  private noteSeen(ms: number): void {
    const at = Math.floor(ms / 1000 / PRESENCE_STEP) * PRESENCE_STEP;
    if (at > metaNumber(this.sql, "seen_at", 0)) setMeta(this.sql, "seen_at", at);
  }

  private leftAt(ws: WebSocket): void {
    if (this.wakeState(ws).share === true && metaNumber(this.sql, "presence", 0) === 1) this.noteSeen(this.heardAt(ws));
  }

  /**
   * What a holder of a deposit capability may learn, only while the owner shares. A capability that is not good, a queue that
   * does not exist and an owner who does not share all answer `none` (no oracle, PC-A02).
   */
  presence(req: PresenceRequest): Promise<Reply> {
    return reply(async () => {
      const hash = await capHash(req.cap);
      return encodePresenceResponse(this.presenceFor(hash));
    });
  }

  private presenceFor(hash: string): PresenceState {
    const none = { state: "none" } as const;
    if (this.retired() || !this.exists() || metaNumber(this.sql, "presence", 0) !== 1 || metaNumber(this.sql, "moved", 0) === 1) return none;
    const now = nowSeconds();
    const cap = one<CapRow>(this.sql, "SELECT * FROM dcaps WHERE hash = ?", hash);
    if (!cap || depositCapStatus({ revoked: cap.revoked === 1, expiresAt: cap.expires_at, generation: cap.generation }, { current: metaNumber(this.sql, "generation"), overlapUntil: metaNumber(this.sql, "overlap_until") }, now) !== "ok") return none;
    const online = this.ctx.getWebSockets().some((ws) => this.wakeState(ws).share === true && Date.now() - this.heardAt(ws) < PRESENCE_LIVE_MS);
    if (online) return { state: "online" };
    // A socket that went quiet without closing (a lost network) still says when it was last heard.
    const quiet = this.ctx.getWebSockets().filter((ws) => this.wakeState(ws).share === true).map((ws) => Math.floor(this.heardAt(ws) / 1000 / PRESENCE_STEP) * PRESENCE_STEP);
    const at = Math.max(metaNumber(this.sql, "seen_at", 0), ...quiet);
    return at > 0 && now - at < PRESENCE_KEEP ? { state: "seen", at } : none;
  }

  /** Tells every authenticated socket that item `seq` arrived. A socket that cannot be written to is dropped; the client falls back to its slow poll. */
  private wake(seq: number): number {
    const frame = encodeWakeEvent({ kind: "wake", seq });
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (!this.wakeState(ws).authed) continue;
      try { ws.send(frame); sent++; } catch { try { ws.close(1011, "error"); } catch { /* gone */ } }
    }
    return sent;
  }

  /**
   * Nobody is listening on the wake channel, so an item that just arrived may be seen only if the owner's device is told (om.relay.push.v1, ADR-0210).
   * Only a queue whose owner registered a push address (`pushArm`) says anything; the call carries the routing label and nothing else, is not waited
   * for, and can never fail or slow the deposit.
   */
  private pushWake(): void {
    const label = metaString(this.sql, "push_label");
    if (label === undefined || !pushOn(this.env) || this.env.PUSH === undefined) return;
    const hub = this.env.PUSH.get(this.env.PUSH.idFromName("hub"));
    this.ctx.waitUntil(hub.notify(label).catch(() => undefined));
  }

  /** Receive-capability proof for a push registration; also remembers the routing label so a later deposit can name this mailbox to the hub. */
  pushArm(cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      await this.receiveAuth(cap, false);
      setMeta(this.sql, "push_label", Array.from(cap.slice(0, 16), (x) => x.toString(16).padStart(2, "0")).join(""));
      return new Uint8Array(0);
    });
  }

  private closeWake(code: number): void {
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(code, "superseded"); } catch { /* gone */ } }
  }

  // ---------------------------------------------------------------------------------------------------- admin

  private async adminAuth(cap: Uint8Array): Promise<void> {
    this.notRetired();
    const admin = metaString(this.sql, "admin");
    if (!this.exists() || admin === undefined || admin !== (await capHash(cap))) throw new HomeError("unauthorized");
    this.touch();
  }

  /** True admin proof only; used to gate reads that are for the queue's owner (the usage read). */
  adminCheck(adminCap: Uint8Array): Promise<Reply> {
    return reply(async () => { await this.adminAuth(adminCap); return new Uint8Array(0); });
  }

  mint(adminCap: Uint8Array, req: MintDepositCapabilityRequest): Promise<Reply> {
    return reply(async () => {
      await this.adminAuth(adminCap);
      const cap = concat(adminCapPrefix(adminCap), randomBytes(32));
      const id = randomBytes(16);
      const [rid, fp, hash] = await Promise.all([
        fingerprint(req.requestId),
        fingerprint(req.label, new TextEncoder().encode(`${String(req.ttlSeconds)}:${String(req.maxItems)}`)),
        capHash(cap),
      ]);
      return this.ctx.storage.transactionSync(() => {
        const done = this.replayById(rid, fp);
        if (done) return done;
        const count = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM dcaps WHERE revoked = 0")?.n ?? 0;
        const rows = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM dcaps")?.n ?? 0;
        if (count >= (this.guest ? GUEST_LIMITS.maxDepositCapabilities : limitsOf(this.env).maxDepositCapabilities) || rows >= LIMITS.maxCapabilityRows) throw new HomeError("quota", { detail: quotaDetail(4, this.hard) });
        const now = nowSeconds();
        const expiresAt = req.ttlSeconds === undefined ? null : now + Math.min(req.ttlSeconds, LIMITS.maxRetentionSeconds * 4);
        run(this.sql, "INSERT INTO dcaps (hash, id, generation, expires_at, max_items, tokens, tokens_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          hash, id, metaNumber(this.sql, "generation"), expiresAt, req.maxItems ?? null, LIMITS.depositBurst, now);
        // The longest lifetime a grant on this queue ever had bounds how long a tombstone must stay (ADR-0229 section 3).
        setMeta(this.sql, "grant_horizon", Math.max(metaNumber(this.sql, "grant_horizon", 0), expiresAt === null ? MAX_GRANT_SECONDS : expiresAt - now));
        const rec: DepositCapabilityRecord = { id, cap, ...(expiresAt === null ? {} : { expiresAt }) };
        const out = encodeDepositCapabilityRecord(rec);
        this.rememberById(rid, fp, out, LIMITS.rotateResultSeconds);
        return out;
      });
    });
  }

  /**
   * Retires this queue (ADR-0229 section 3, om.relay.queue-retire.v1): authorized by the admin capability, idempotent under its
   * request_id (a repeat within the retry horizon returns the stored outcome, a different operation under the same id is
   * `invalid_request`), permanent. Afterwards every operation on the address answers `revoked` until the tombstone is swept.
   */
  retire(adminCap: Uint8Array, req: QueueRetireRequest): Promise<Reply> {
    return reply(async () => {
      const [rid, fp] = await Promise.all([fingerprint(req.requestId), capHash(adminCap).then((h) => fingerprint(new TextEncoder().encode(`retire:${h}`)))]);
      const done = this.replayById(rid, fp);
      if (done) return done;
      await this.adminAuth(adminCap);
      const out = new Uint8Array(0);
      this.ctx.storage.transactionSync(() => { this.retireNow(nowSeconds(), { rid, fp, result: out }); });
      await this.schedule();
      return out;
    });
  }

  revokeDepositCapability(adminCap: Uint8Array, id: Uint8Array): Promise<Reply> {
    return reply(async () => {
      await this.adminAuth(adminCap);
      run(this.sql, "UPDATE dcaps SET revoked = 1 WHERE id = ?", id); // unknown id: success-equivalent
      return new Uint8Array(0);
    });
  }
}

const adminCapPrefix = (cap: Uint8Array): Uint8Array => cap.slice(0, 16);
