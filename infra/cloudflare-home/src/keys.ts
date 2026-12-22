// SPDX-License-Identifier: AGPL-3.0-or-later
// KeyMaterialProvider role (ASYNC_KEY_MATERIAL.md, home-api.md section 3.3). One Durable Object per DeviceID. It stores the
// device's signed bundle and its one-time prekeys as opaque bytes, hands them out under a fetch throttle, and never
// decides whether a bundle is valid or fresh for a peer: clients verify signatures, the ACS binding and their own
// generation floor (PC-K05). The provider-side checks here are availability aids only.
import { DurableObject } from "cloudflare:workers";
import { HomeError, encodeKeyFetchResponse, quotaDetail, readBundleFacts, type KeyPublishRequest } from "@om/home-wire";
import type { Env } from "./env";
import { closed, closesAt, noteEnding, noteMaker } from "./guest-made";
import { LIMITS } from "./limits";
import { all, metaNumber, metaString, one, run, setMeta, metered, type Metered } from "./sql";
import { capHash, fingerprint, nowSeconds, reply, takeToken, type Reply } from "./util";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v);
CREATE TABLE IF NOT EXISTS prekeys (id INTEGER PRIMARY KEY AUTOINCREMENT, kind INTEGER NOT NULL, item BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS ops (request_id TEXT PRIMARY KEY, fp TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fetch_caps (h TEXT PRIMARY KEY, tokens REAL NOT NULL, tokens_at INTEGER NOT NULL);
`;

export class KeyPool extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly store: Metered;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = metered(ctx, env);
    this.sql = this.store.sql;
    this.init();
  }

  private init(): void {
    this.sql.exec(SCHEMA);
    // One-time rows remember the generation of the bundle that was current when they were published (0 = unknown, older Homes).
    if (!all<{ name: string }>(this.sql, "SELECT name FROM pragma_table_info('prekeys')").some((c) => c.name === "gen")) {
      this.sql.exec("ALTER TABLE prekeys ADD COLUMN gen INTEGER NOT NULL DEFAULT 0");
    }
  }

  private get hard(): boolean {
    return this.env.OM_HARD_FREE_TIER === "1";
  }

  private notClosed(): void {
    if (closed(this.sql)) throw new HomeError("revoked");
  }

  /** The guest who made this pool has left (guests.ts): it keeps working for the 30-day floor, then closes (R-266). */
  async guestEnded(endedAt: number, guestId: string): Promise<void> {
    if (noteEnding(this.sql, endedAt, guestId)) await this.store.setAlarm(Math.max(Date.now() + 1000, (closesAt(this.sql) ?? 0) * 1000 + 1000));
  }

  /** Closing drops everything but the closing time; that tombstone is swept after the retry horizon, like a retired queue's. */
  override async alarm(): Promise<void> {
    const at = closesAt(this.sql);
    if (at === undefined) return;
    const sweep = at + LIMITS.idempotencySeconds;
    if (nowSeconds() >= sweep) {
      await this.ctx.storage.deleteAll();
      await this.store.emptied();
      this.init();
      return;
    }
    if (closed(this.sql)) {
      run(this.sql, "DELETE FROM prekeys");
      run(this.sql, "DELETE FROM fetch_caps");
      run(this.sql, "DELETE FROM ops");
      run(this.sql, "DELETE FROM meta WHERE k <> 'closes_at'");
    }
    await this.store.setAlarm((closed(this.sql) ? sweep : at) * 1000 + 1000);
  }

  /** key_publish_cap: the first publish for a DeviceID claims it; every later publish/revoke must present the same capability. */
  private async publishAuth(cap: Uint8Array, claim: boolean): Promise<void> {
    const h = await capHash(cap);
    const owner = metaString(this.sql, "owner");
    if (owner === undefined) {
      if (!claim) throw new HomeError("unauthorized");
      setMeta(this.sql, "owner", h);
      return;
    }
    if (owner !== h) throw new HomeError("unauthorized");
  }

  publish(cap: Uint8Array, deviceId: Uint8Array, req: KeyPublishRequest, maker = ""): Promise<Reply> {
    return reply(async () => {
      const fp = await fingerprint(req.bundle, ...req.opks, ...req.pqopks);
      const rid = await fingerprint(req.requestId);
      const prior = one<{ fp: string }>(this.sql, "SELECT fp FROM ops WHERE request_id = ?", rid);
      this.notClosed();
      await this.publishAuth(cap, true);
      noteMaker(this.sql, maker);
      if (prior) {
        if (prior.fp !== fp) throw new HomeError("invalid_request", { hint: "request_id reused with different operation" });
        return new Uint8Array(0);
      }
      const facts = readBundleFacts(req.bundle);
      const now = nowSeconds();
      let dropBelow = 0;
      if (facts) {
        if (facts.deviceId.length !== deviceId.length || facts.deviceId.some((b, i) => b !== deviceId[i])) throw new HomeError("invalid_request", { hint: "bundle is for another device" });
        if (facts.expiresAt + LIMITS.skewSeconds < now) throw new HomeError("expired");
        if (facts.generation < metaNumber(this.sql, "highest_generation")) throw new HomeError("stale_generation");
        // One-time items of a lower generation can never verify under a higher one, and one unverifiable item fails a whole
        // client fetch, so a newly published higher generation drops them (availability aid, deviation D28).
        if (facts.generation > metaNumber(this.sql, "highest_generation")) dropBelow = facts.generation;
        setMeta(this.sql, "highest_generation", facts.generation);
        setMeta(this.sql, "bundle_generation", facts.generation);
      }
      if (dropBelow > 0) run(this.sql, "DELETE FROM prekeys WHERE gen < ?", dropBelow);
      const gen = facts?.generation ?? 0;
      const ec = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM prekeys WHERE kind = 1")?.n ?? 0;
      const pq = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM prekeys WHERE kind = 2")?.n ?? 0;
      if (ec + req.opks.length > LIMITS.maxOneTimePerKind || pq + req.pqopks.length > LIMITS.maxOneTimePerKind) throw new HomeError("quota", { detail: quotaDetail(4, this.hard) });
      setMeta(this.sql, "bundle", req.bundle);
      for (const k of req.opks) run(this.sql, "INSERT INTO prekeys (kind, item, gen) VALUES (1, ?, ?)", k, gen);
      for (const k of req.pqopks) run(this.sql, "INSERT INTO prekeys (kind, item, gen) VALUES (2, ?, ?)", k, gen);
      run(this.sql, "DELETE FROM ops WHERE expires_at < ?", now);
      run(this.sql, "INSERT INTO ops (request_id, fp, expires_at) VALUES (?, ?, ?)", rid, fp, now + LIMITS.idempotencySeconds);
      return new Uint8Array(0);
    });
  }

  /**
   * `PUT /v1/keys/bundles/{device}/fetch-caps` (feature om.keys.relationship-caps.v1): the owner (holder of the device's
   * key_publish_cap) grants fetch capabilities, one per accepted relationship. Only hashes are kept. A retry grants the
   * same capability again, which changes nothing.
   */
  grantFetch(cap: Uint8Array, caps: readonly Uint8Array[]): Promise<Reply> {
    return reply(async () => {
      this.notClosed();
      await this.publishAuth(cap, false);
      const now = nowSeconds();
      const have = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM fetch_caps")?.n ?? 0;
      for (const c of caps) {
        const h = await capHash(c);
        if (one(this.sql, "SELECT 1 AS x FROM fetch_caps WHERE h = ?", h)) continue;
        if (have + 1 > LIMITS.maxFetchCapabilities) throw new HomeError("quota", { detail: quotaDetail(4, this.hard) });
        run(this.sql, "INSERT INTO fetch_caps (h, tokens, tokens_at) VALUES (?, ?, ?)", h, LIMITS.fetchBurst, now);
      }
      return new Uint8Array(0);
    });
  }

  /**
   * Returns `[bundle, one-time item?, pq one-time item?]` to the holder of a relationship fetch capability the owner
   * granted (ASYNC_KEY_MATERIAL 2.1); anyone else gets `unauthorized`. Consumption is throttled per capability and per
   * device, so one capability cannot drain the pool faster than it refills; a throttled fetch gets the signed bundle
   * without one-time items, which is the specified degraded (not weaker) handshake.
   */
  fetchItems(cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      this.notClosed();
      const h = await capHash(cap);
      const granted = one<{ tokens: number; tokens_at: number }>(this.sql, "SELECT tokens, tokens_at FROM fetch_caps WHERE h = ?", h);
      if (!granted) throw new HomeError("unauthorized");
      const bundle = getBundle(this.sql);
      if (!bundle) throw new HomeError("not_found");
      const now = nowSeconds();
      const items: Uint8Array[] = [bundle];
      const refill = 1 / LIMITS.fetchRefillSeconds;
      const device = takeToken(metaNumber(this.sql, "tokens", LIMITS.fetchBurst), metaNumber(this.sql, "tokens_at", now), now, LIMITS.fetchBurst, refill);
      const held = takeToken(granted.tokens, granted.tokens_at, now, LIMITS.fetchBurst, refill);
      if (device.allowed && held.allowed) {
        for (const kind of [1, 2]) {
          const row = one<{ id: number; item: Uint8Array }>(this.sql, "SELECT id, item FROM prekeys WHERE kind = ? ORDER BY id LIMIT 1", kind);
          if (!row) continue;
          run(this.sql, "DELETE FROM prekeys WHERE id = ?", row.id);
          items.push(new Uint8Array(row.item));
        }
        setMeta(this.sql, "tokens", device.tokens);
        setMeta(this.sql, "tokens_at", now);
        run(this.sql, "UPDATE fetch_caps SET tokens = ?, tokens_at = ? WHERE h = ?", held.tokens, now, h);
      }
      return encodeKeyFetchResponse({ items });
    });
  }

  /** Best-effort cleanup after rotation or compromise: idempotent, and never evidence that an older generation is safe (PC-K06). */
  revokeGeneration(cap: Uint8Array, generation: number): Promise<Reply> {
    return reply(async () => {
      this.notClosed();
      await this.publishAuth(cap, false);
      if (metaNumber(this.sql, "bundle_generation", -1) === generation) {
        run(this.sql, "DELETE FROM meta WHERE k = 'bundle'");
        run(this.sql, "DELETE FROM prekeys");
      }
      return new Uint8Array(0);
    });
  }

  inventory(): { ec: number; pq: number } {
    const rows = all<{ kind: number; n: number }>(this.sql, "SELECT kind, COUNT(*) AS n FROM prekeys GROUP BY kind");
    return { ec: rows.find((r) => r.kind === 1)?.n ?? 0, pq: rows.find((r) => r.kind === 2)?.n ?? 0 };
  }
}

function getBundle(sql: SqlStorage): Uint8Array | undefined {
  const r = one<{ v: Uint8Array | null }>(sql, "SELECT v FROM meta WHERE k = 'bundle'");
  return r?.v ? new Uint8Array(r.v) : undefined;
}
