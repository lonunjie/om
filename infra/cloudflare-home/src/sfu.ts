// SPDX-License-Identifier: AGPL-3.0-or-later
// Group-call forwarding rooms, om.media.sfu.v1 (ADR-0305). One SQLite Durable Object per room. The room knows seats only by
// index and holds only hashes of their capabilities; it never learns a DeviceID, account, call id or key. It names every
// published track itself (`<index>-<serial>`), meters each pulled track at its layer's ceiling for every started minute
// (ADR-0304 rule 3), and closes the tracks of a seat that stops checking in. It keeps no SDP after answering and logs nothing.
import { DurableObject } from "cloudflare:workers";
import {
  HomeError, MEDIA_SFU_MAX_ROOM_SECONDS, MEDIA_SFU_MAX_SEATS, encodeSfuAdded, encodeSfuExpiry, encodeSfuOk, encodeSfuPullReply,
  encodeSfuRoom, encodeSfuSessionReply, encodeSfuTracks, pullMatchesKind, quotaDetail,
  type MediaKind, type MediaLayer, type SfuPullItem, type SfuPulled, type SfuSession, type TrackId,
} from "@om/home-wire";
import type { Env } from "./env";
import { CloudflareRealtime, ForwarderError, type ForwardingBackend, type PullTrack, type Rid } from "./sfu-backend";
import { all, getMeta, metaNumber, one, run, setMeta, metered, type Metered } from "./sql";
import { capHash, nowSeconds, randomBytes, reply, type Reply } from "./util";

/** A seat that has not checked in (session or track list) for this long has its tracks closed. Clients list tracks at least every 20 s. */
export const SFU_STALE_SECONDS = 45;
const TICK_SECONDS = 15;
const MINUTE = 60;
/** Bytes charged per started minute of one pulled track, at its layer's ceiling including transport overhead (ADR-0305 rule 8). */
export const SFU_BYTES_PER_MINUTE = { audio: 300_000, low: 5_250_000, high: 13_500_000 } as const;

const bytesPerMinute = (kind: number, layer: number): number =>
  kind === 1 ? SFU_BYTES_PER_MINUTE.audio : layer === 2 ? SFU_BYTES_PER_MINUTE.high : SFU_BYTES_PER_MINUTE.low;
const ridOf = (layer: MediaLayer | undefined): Rid | undefined => (layer === undefined ? undefined : layer === 2 ? "h" : "l");
const trackName = (index: number, serial: number): string => `${String(index)}-${String(serial)}`;
const month = (now: number): number => { const d = new Date(now * 1000); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };

/** The forwarder this deployment configured, or none. Release builds reach Cloudflare itself; tests bind a stand-in. */
export function forwarderOf(env: Env): ForwardingBackend | undefined {
  const base = env.OM_REALTIME_API_BASE?.trim(), id = env.OM_REALTIME_APP_ID?.trim(), token = env.OM_REALTIME_APP_TOKEN?.trim();
  if (!base || !id || !token) return undefined;
  const api = env.REALTIME_API;
  try {
    return new CloudflareRealtime(base, id, token, api === undefined ? (r) => fetch(r) : (r) => api.fetch(r));
  } catch {
    return undefined;
  }
}

/** The month's media budget in bytes (OM_MEDIA_BUDGET_GB, default 900 GB). */
export function mediaBudgetBytes(env: Env): number {
  const n = Number(env.OM_MEDIA_BUDGET_GB ?? "");
  return Math.floor((Number.isFinite(n) && n > 0 && n <= 1_000_000 ? n : 900) * 1_000_000_000);
}

const fail = (name: ConstructorParameters<typeof HomeError>[0], detail?: Uint8Array): never => {
  throw new HomeError(name, detail === undefined ? {} : { detail });
};

interface TrackRow { idx: number; serial: number; kind: number; mid: string }
interface PullRow { idx: number; mid: string; t_idx: number; t_serial: number; layer: number; paid_until: number }

export class SfuRoom extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly store: Metered;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = metered(ctx, env);
    this.sql = this.store.sql;
    this.init();
  }

  private init(): void {
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS seats (idx INTEGER PRIMARY KEY, cap TEXT NOT NULL UNIQUE, revoked INTEGER NOT NULL DEFAULT 0)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS sessions (idx INTEGER PRIMARY KEY, session TEXT NOT NULL, seen INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS tracks (idx INTEGER NOT NULL, serial INTEGER NOT NULL, kind INTEGER NOT NULL, mid TEXT NOT NULL, PRIMARY KEY (idx, serial))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS pulls (idx INTEGER NOT NULL, mid TEXT NOT NULL, t_idx INTEGER NOT NULL, t_serial INTEGER NOT NULL, layer INTEGER NOT NULL, paid_until INTEGER NOT NULL, PRIMARY KEY (idx, mid))");
  }

  private forwarder(): ForwardingBackend {
    return forwarderOf(this.env) ?? fail("not_found");
  }

  private expiresAt(): number {
    return metaNumber(this.sql, "expires_at");
  }

  private live(): void {
    const at = this.expiresAt();
    if (at === 0) fail("unauthorized");
    if (at <= nowSeconds()) fail("expired");
  }

  private async newSeats(from: number, count: number): Promise<Uint8Array[]> {
    const caps: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const cap = randomBytes(32);
      run(this.sql, "INSERT INTO seats (idx, cap) VALUES (?, ?)", from + i, await capHash(cap));
      caps.push(cap);
    }
    return caps;
  }

  private async schedule(): Promise<void> {
    const busy = one<{ n: number }>(this.sql, "SELECT count(*) AS n FROM sessions")?.n ?? 0;
    const at = busy > 0 ? nowSeconds() + TICK_SECONDS : this.expiresAt();
    if (at > 0) await this.store.setAlarm(at * 1000);
  }

  // ---- owner ----

  /** Makes the room. A second request for the same room (the same idempotency identity) is `spent_token`: capabilities are shown once. */
  async create(roomId: Uint8Array, seats: number): Promise<Reply> {
    return reply(async () => {
      if (getMeta(this.sql, "expires_at") !== undefined || getMeta(this.sql, "ended") !== undefined) fail("spent_token");
      const expiresAt = nowSeconds() + MEDIA_SFU_MAX_ROOM_SECONDS;
      setMeta(this.sql, "expires_at", expiresAt);
      setMeta(this.sql, "serial", 0);
      const capabilities = await this.newSeats(0, seats);
      await this.schedule();
      return encodeSfuRoom({ roomId, capabilities, expiresAt }, nowSeconds());
    });
  }

  async revoke(indexes: readonly number[]): Promise<Reply> {
    return reply(async () => {
      this.live();
      for (const idx of indexes) {
        run(this.sql, "UPDATE seats SET revoked = 1 WHERE idx = ?", idx);
        await this.dropSeat(idx);
      }
      await this.schedule();
      return encodeSfuOk();
    });
  }

  async add(count: number): Promise<Reply> {
    return reply(async () => {
      this.live();
      const next = (one<{ m: number | null }>(this.sql, "SELECT max(idx) AS m FROM seats")?.m ?? -1) + 1;
      if (next + count > MEDIA_SFU_MAX_SEATS) fail("quota", quotaDetail(1, false));
      return encodeSfuAdded({ firstIndex: next, capabilities: await this.newSeats(next, count) });
    });
  }

  async renew(): Promise<Reply> {
    return reply(async () => {
      this.live();
      const expiresAt = nowSeconds() + MEDIA_SFU_MAX_ROOM_SECONDS;
      setMeta(this.sql, "expires_at", expiresAt);
      await this.schedule();
      return encodeSfuExpiry(expiresAt, nowSeconds());
    });
  }

  async remove(): Promise<Reply> {
    return reply(async () => {
      this.live();
      await this.end();
      return encodeSfuOk();
    });
  }

  // ---- participants ----

  /** The seat a capability holds, or `unauthorized` (also for a revoked seat or another room's capability). */
  private async seat(cap: Uint8Array): Promise<number> {
    this.live();
    const row = one<{ idx: number }>(this.sql, "SELECT idx FROM seats WHERE cap = ? AND revoked = 0", await capHash(cap));
    return row?.idx ?? fail("unauthorized");
  }

  private sessionOf(idx: number): string {
    return one<{ session: string }>(this.sql, "SELECT session FROM sessions WHERE idx = ?", idx)?.session ?? fail("invalid_request");
  }

  private seen(idx: number): void {
    run(this.sql, "UPDATE sessions SET seen = ? WHERE idx = ?", nowSeconds(), idx);
  }

  async session(cap: Uint8Array, req: SfuSession): Promise<Reply> {
    return reply(async () => {
      const idx = await this.seat(cap);
      const forwarder = this.forwarder();
      await this.dropSeat(idx);
      const first = metaNumber(this.sql, "serial");
      if (first + req.publish.length > 0xffff) fail("quota", quotaDetail(1, false));
      const names = req.publish.map((p, i) => ({ mid: p.mid, name: trackName(idx, first + i) }));
      let opened: { session: string; answer: string };
      try { opened = await forwarder.open(req.offer, names); } catch (e) { return this.forwarderFailed(e); }
      setMeta(this.sql, "serial", first + req.publish.length);
      run(this.sql, "INSERT INTO sessions (idx, session, seen) VALUES (?, ?, ?)", idx, opened.session, nowSeconds());
      req.publish.forEach((p, i) => { run(this.sql, "INSERT INTO tracks (idx, serial, kind, mid) VALUES (?, ?, ?, ?)", idx, first + i, p.kind, p.mid); });
      await this.schedule();
      return encodeSfuSessionReply({
        answer: opened.answer,
        published: req.publish.map((p, i) => ({ mid: p.mid, track: { index: idx, serial: first + i } })),
      });
    });
  }

  async tracks(cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const idx = await this.seat(cap);
      this.seen(idx);
      const rows = all<TrackRow>(this.sql, "SELECT idx, serial, kind FROM tracks ORDER BY idx, serial");
      return encodeSfuTracks(rows.map((r) => ({ track: { index: r.idx, serial: r.serial }, kind: r.kind as MediaKind })));
    });
  }

  async pull(cap: Uint8Array, items: readonly SfuPullItem[]): Promise<Reply> {
    return reply(async () => {
      const idx = await this.seat(cap);
      const session = this.sessionOf(idx);
      this.seen(idx);
      const now = nowSeconds();
      if (metaNumber(this.sql, "quota_month") === month(now)) fail("quota", quotaDetail(2, true));
      const forwarder = this.forwarder();
      const known: { item: SfuPullItem; kind: number; owner: string }[] = [];
      const listed = new Set<string>();
      for (const item of items) {
        // a track listed twice is refused rather than charged twice (call review C-4)
        const name = trackName(item.track.index, item.track.serial);
        if (listed.has(name)) fail("invalid_request");
        listed.add(name);
        const t = one<TrackRow>(this.sql, "SELECT idx, serial, kind, mid FROM tracks WHERE idx = ? AND serial = ?", item.track.index, item.track.serial) ?? fail("not_found");
        if (t.idx === idx || !pullMatchesKind(item, t.kind as MediaKind)) fail("invalid_request");
        known.push({ item, kind: t.kind, owner: this.sessionOf(t.idx) });
      }
      const existing = (t: TrackId): PullRow | undefined =>
        one<PullRow>(this.sql, "SELECT * FROM pulls WHERE idx = ? AND t_idx = ? AND t_serial = ?", idx, t.index, t.serial);
      const fresh = known.filter((k) => existing(k.item.track) === undefined);
      // A switch to a dearer layer pays the rest of the current minute at the new ceiling now, not from the next minute
      // (call review C-4); a switch to a cheaper layer is not refunded.
      const upgrade = known.reduce((n, k) => {
        const row = existing(k.item.track);
        if (row === undefined || k.item.layer === undefined || k.item.layer === row.layer) return n;
        return n + Math.max(0, bytesPerMinute(k.kind, k.item.layer) - bytesPerMinute(k.kind, row.layer));
      }, 0);
      const cost = fresh.reduce((n, k) => n + bytesPerMinute(k.kind, k.item.layer ?? 0), 0) + upgrade;
      if (cost > 0 && !(await this.charge(cost))) fail("quota", quotaDetail(2, true));
      const mids = new Map<string, string>();
      let offer: string | undefined;
      try {
        for (const k of known) {
          const row = existing(k.item.track);
          if (row === undefined) continue;
          if (k.item.layer !== undefined && k.item.layer !== row.layer) {
            await forwarder.layer(session, row.mid, ridOf(k.item.layer) ?? "l");
            run(this.sql, "UPDATE pulls SET layer = ? WHERE idx = ? AND mid = ?", k.item.layer, idx, row.mid);
          }
          mids.set(trackName(k.item.track.index, k.item.track.serial), row.mid);
        }
        if (fresh.length > 0) {
          const got = await forwarder.pull(session, fresh.map((k): PullTrack => {
            const rid = ridOf(k.item.layer), name = trackName(k.item.track.index, k.item.track.serial);
            return rid === undefined ? { session: k.owner, name } : { session: k.owner, name, rid };
          }));
          offer = got.offer;
          fresh.forEach((k, i) => {
            const mid = got.mids[i] ?? "";
            run(this.sql, "INSERT OR REPLACE INTO pulls (idx, mid, t_idx, t_serial, layer, paid_until) VALUES (?, ?, ?, ?, ?, ?)",
              idx, mid, k.item.track.index, k.item.track.serial, k.item.layer ?? 0, now + MINUTE);
            mids.set(trackName(k.item.track.index, k.item.track.serial), mid);
          });
        }
      } catch (e) {
        return this.forwarderFailed(e);
      }
      await this.schedule();
      const pulled: SfuPulled[] = items.map((it) => ({ track: it.track, mid: mids.get(trackName(it.track.index, it.track.serial)) ?? fail("retryable") }));
      return encodeSfuPullReply(offer === undefined ? { pulled } : { pulled, offer });
    });
  }

  async renegotiate(cap: Uint8Array, answer: string): Promise<Reply> {
    return reply(async () => {
      const idx = await this.seat(cap);
      const session = this.sessionOf(idx);
      this.seen(idx);
      try { await this.forwarder().renegotiate(session, answer); } catch (e) { return this.forwarderFailed(e); }
      return encodeSfuOk();
    });
  }

  async close(cap: Uint8Array, closing: readonly string[]): Promise<Reply> {
    return reply(async () => {
      const idx = await this.seat(cap);
      const session = this.sessionOf(idx);
      this.seen(idx);
      try { await this.forwarder().close(session, closing); } catch (e) { return this.forwarderFailed(e); }
      for (const mid of closing) {
        const t = one<TrackRow>(this.sql, "SELECT idx, serial, kind, mid FROM tracks WHERE idx = ? AND mid = ?", idx, mid);
        if (t !== undefined) await this.closeTrack(t);
        run(this.sql, "DELETE FROM pulls WHERE idx = ? AND mid = ?", idx, mid);
      }
      await this.schedule();
      return encodeSfuOk();
    });
  }

  // ---- upkeep ----

  /** Settles the meter for pulls whose paid minute has run out, closes stale seats, and ends an expired room. */
  override async alarm(): Promise<void> {
    const now = nowSeconds();
    if (this.expiresAt() === 0) return;
    if (this.expiresAt() <= now) { await this.end(); return; }
    for (const s of all<{ idx: number }>(this.sql, "SELECT idx FROM sessions WHERE seen < ?", now - SFU_STALE_SECONDS)) await this.dropSeat(s.idx);
    const due = all<PullRow & { kind: number }>(this.sql,
      "SELECT p.*, t.kind AS kind FROM pulls p JOIN tracks t ON t.idx = p.t_idx AND t.serial = p.t_serial WHERE p.paid_until <= ?", now);
    if (due.length > 0) {
      const cost = due.reduce((n, p) => n + bytesPerMinute(p.kind, p.layer), 0);
      if (await this.charge(cost)) {
        for (const p of due) run(this.sql, "UPDATE pulls SET paid_until = paid_until + ? WHERE idx = ? AND mid = ?", MINUTE, p.idx, p.mid);
      } else {
        setMeta(this.sql, "quota_month", month(now));
        await this.closePulls(all<PullRow>(this.sql, "SELECT * FROM pulls"));
      }
    }
    await this.schedule();
  }

  private async charge(bytes: number): Promise<boolean> {
    const usage = this.env.USAGE;
    if (usage === undefined) return false;
    try { return await usage.get(usage.idFromName("meter")).mediaCharge(bytes, mediaBudgetBytes(this.env)); } catch { return false; }
  }

  private forwarderFailed(e: unknown): never {
    if (e instanceof ForwarderError) fail("retryable");
    throw e;
  }

  /** Closes pulls at the forwarder, best effort per session, and forgets them. */
  private async closePulls(rows: readonly PullRow[]): Promise<void> {
    const bySeat = new Map<number, string[]>();
    for (const r of rows) bySeat.set(r.idx, [...(bySeat.get(r.idx) ?? []), r.mid]);
    const forwarder = forwarderOf(this.env);
    for (const [idx, mids] of bySeat) {
      const s = one<{ session: string }>(this.sql, "SELECT session FROM sessions WHERE idx = ?", idx)?.session;
      if (s !== undefined && forwarder !== undefined) { try { await forwarder.close(s, mids); } catch { /* the session may already be gone */ } }
      for (const mid of mids) run(this.sql, "DELETE FROM pulls WHERE idx = ? AND mid = ?", idx, mid);
    }
  }

  /** A published track ended: every other seat's pull of it closes too. */
  private async closeTrack(t: TrackRow): Promise<void> {
    await this.closePulls(all<PullRow>(this.sql, "SELECT * FROM pulls WHERE t_idx = ? AND t_serial = ?", t.idx, t.serial));
    run(this.sql, "DELETE FROM tracks WHERE idx = ? AND serial = ?", t.idx, t.serial);
  }

  /** Closes a seat's session: its published tracks (and others' pulls of them) and its own pulls. */
  private async dropSeat(idx: number): Promise<void> {
    const s = one<{ session: string }>(this.sql, "SELECT session FROM sessions WHERE idx = ?", idx)?.session;
    if (s === undefined) return;
    const tracks = all<TrackRow>(this.sql, "SELECT idx, serial, kind, mid FROM tracks WHERE idx = ?", idx);
    const own = all<PullRow>(this.sql, "SELECT * FROM pulls WHERE idx = ?", idx);
    const published = tracks.map((t) => t.mid);
    for (const t of tracks) await this.closeTrack(t);
    const forwarder = forwarderOf(this.env);
    const mids = [...own.map((p) => p.mid), ...published];
    if (forwarder !== undefined && mids.length > 0) { try { await forwarder.close(s, mids); } catch { /* best effort */ } }
    run(this.sql, "DELETE FROM pulls WHERE idx = ?", idx);
    run(this.sql, "DELETE FROM sessions WHERE idx = ?", idx);
  }

  /** Ends the room: closes everything at the forwarder and deletes all it held. */
  private async end(): Promise<void> {
    for (const s of all<{ idx: number }>(this.sql, "SELECT idx FROM sessions")) await this.dropSeat(s.idx);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.store.emptied();
    this.init();
    setMeta(this.sql, "ended", 1); // the same room id is never made again
  }
}
