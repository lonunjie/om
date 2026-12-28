// SPDX-License-Identifier: AGPL-3.0-or-later
// Optional feature om.room.fanout.v1 (ADR-0332, ADR-0419, home-api.md section 10): one queue per group, on the Home the group's admin
// chose. A sender writes one copy and every device of the group reads it, so a large group does not cost the sender one upload per
// device. One SQLite Durable Object for the whole Home, so that the device budget has one view. The Home treats an item as opaque: it
// is sealed under a key of the group that the Home never holds. It learns how many devices a group has, when they write and read, and
// nothing about who they are. It holds capabilities only as hashes and names a device only by a random handle its registrar chose.
import { DurableObject } from "cloudflare:workers";
import {
  HomeError, ROOM_ITEM_MAX_BYTES, ROOM_PAGE_MAX_BYTES, ROOM_PAGE_MAX_ITEMS, ROOM_SUBPROTOCOL, CborError, WAKE_AUTH_SECONDS, WAKE_CLOSE, WAKE_PING, WAKE_PONG,
  concat, decodeRoomSocketAuth, fromBase64Url, encodeRoomPage, encodeRoomReceipt, encodeRoomSocketEvent, quotaDetail, sha256, toBase64Url, type RoomDeviceCaps,
} from "@om/home-wire";
import type { Env } from "./env";
import { LIMITS } from "./limits";
import { all, one, run, metered, type Metered } from "./sql";
import { capHash, nowSeconds, reply, takeToken, type Reply } from "./util";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (id BLOB PRIMARY KEY, reg_hash TEXT NOT NULL, next_seq INTEGER NOT NULL, bytes INTEGER NOT NULL, items INTEGER NOT NULL, used_day INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices (room BLOB NOT NULL, handle BLOB NOT NULL, read_hash TEXT NOT NULL, write_hash TEXT NOT NULL, PRIMARY KEY (room, handle));
CREATE UNIQUE INDEX IF NOT EXISTS devices_read ON devices (read_hash);
CREATE UNIQUE INDEX IF NOT EXISTS devices_write ON devices (write_hash);
CREATE TABLE IF NOT EXISTS items (room BLOB NOT NULL, seq INTEGER NOT NULL, hash TEXT NOT NULL, bytes BLOB NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (room, seq));
CREATE INDEX IF NOT EXISTS items_hash ON items (room, hash);
CREATE INDEX IF NOT EXISTS items_expiry ON items (expires_at);
`;

const DAY = 86_400;

interface RoomRow { reg_hash: string; next_seq: number; bytes: number; items: number; used_day: number }
interface Attachment { readonly room: string; readonly authed: boolean; readonly at: number; /** The device's handle, once authenticated, so that revoking it closes its sockets. */ readonly handle?: string }
interface Bucket { tokens: number; at: number }

export class RoomFanout extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly store: Metered;
  /** Per-capability buckets, in memory only: a write or a read writes no row for them, and an evicted object starts full again. */
  private readonly reads = new Map<string, Bucket>();
  private readonly writes = new Map<string, Bucket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = metered(ctx, env);
    this.sql = this.store.sql;
    this.sql.exec(SCHEMA);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(WAKE_PING, WAKE_PONG));
  }

  private get hard(): boolean {
    return this.env.OM_HARD_FREE_TIER === "1";
  }

  private room(id: Uint8Array): RoomRow | undefined {
    return one<RoomRow>(this.sql, "SELECT reg_hash, next_seq, bytes, items, used_day FROM rooms WHERE id = ?", id);
  }

  /** The room, if `cap` is its registration capability. An unknown room and a wrong capability are the same answer. */
  private async registrar(id: Uint8Array, cap: Uint8Array): Promise<RoomRow> {
    const h = await capHash(cap);
    const r = this.room(id);
    if (r === undefined || r.reg_hash !== h) throw new HomeError("unauthorized");
    return r;
  }

  /** The handle of the device whose read or write capability this is, or `unauthorized`. */
  private async device(id: Uint8Array, cap: Uint8Array, kind: "read" | "write"): Promise<{ readonly handle: Uint8Array; readonly hash: string }> {
    const hash = await capHash(cap);
    const row = one<{ handle: ArrayBuffer; room: ArrayBuffer }>(this.sql, `SELECT room, handle FROM devices WHERE ${kind}_hash = ?`, hash);
    if (row === undefined || toBase64Url(new Uint8Array(row.room)) !== toBase64Url(id)) throw new HomeError("unauthorized");
    return { handle: new Uint8Array(row.handle), hash };
  }

  private touch(id: Uint8Array, r: RoomRow, now: number): void {
    const day = Math.floor(now / DAY);
    if (r.used_day !== day) run(this.sql, "UPDATE rooms SET used_day = ? WHERE id = ?", day, id);
  }

  private take(map: Map<string, Bucket>, key: string, now: number, burst: number, perSecond: number): void {
    const b = map.get(key) ?? { tokens: burst, at: now };
    const t = takeToken(b.tokens, b.at, now, burst, perSecond);
    map.set(key, { tokens: t.tokens, at: now });
    if (!t.allowed) throw new HomeError("rate_limited", { retryAfterSeconds: t.waitSeconds });
  }

  /** Makes the queue. The same registration capability again succeeds and changes nothing; another one is refused. */
  create(id: Uint8Array, cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const h = await capHash(cap);
      const r = this.room(id);
      if (r !== undefined) {
        if (r.reg_hash !== h) throw new HomeError("unauthorized");
        return new Uint8Array(0);
      }
      if (all(this.sql, "SELECT 1 FROM rooms").length >= LIMITS.maxRooms) throw new HomeError("quota", { detail: quotaDetail(4, this.hard) });
      const now = nowSeconds();
      run(this.sql, "INSERT INTO rooms (id, reg_hash, next_seq, bytes, items, used_day) VALUES (?, ?, 1, 0, 0, ?)", id, h, Math.floor(now / DAY));
      await this.schedule();
      return new Uint8Array(0);
    });
  }

  /** Removes the queue, its devices and everything it holds. Idempotent. */
  remove(id: Uint8Array, cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const h = await capHash(cap);
      const r = this.room(id);
      if (r === undefined) return new Uint8Array(0);
      if (r.reg_hash !== h) throw new HomeError("unauthorized");
      this.drop(id);
      return new Uint8Array(0);
    });
  }

  private drop(id: Uint8Array): void {
    this.ctx.storage.transactionSync(() => {
      run(this.sql, "DELETE FROM items WHERE room = ?", id);
      run(this.sql, "DELETE FROM devices WHERE room = ?", id);
      run(this.sql, "DELETE FROM rooms WHERE id = ?", id);
    });
    this.close(toBase64Url(id));
  }

  /** A new registration capability, for when a device that held the old one may no longer manage the group's devices. */
  rotate(id: Uint8Array, cap: Uint8Array, next: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const [h, n] = [await capHash(cap), await capHash(next)];
      const r = this.room(id);
      if (r === undefined || (r.reg_hash !== h && r.reg_hash !== n)) throw new HomeError("unauthorized"); // the new one again: an exact retry
      run(this.sql, "UPDATE rooms SET reg_hash = ? WHERE id = ?", n, id);
      return new Uint8Array(0);
    });
  }

  /** Registers devices. A handle that is registered again gets the new capabilities and loses the old ones. Past the Home's budget: `quota`. */
  register(id: Uint8Array, cap: Uint8Array, devices: readonly RoomDeviceCaps[]): Promise<Reply> {
    return reply(async () => {
      const hashed = await Promise.all(devices.map(async (d) => ({ handle: d.handle, read: await capHash(d.read), write: await capHash(d.write) })));
      await this.registrar(id, cap);
      // Nothing is awaited from here on, so the count and the inserts see one state.
      const known = new Set(all<{ handle: ArrayBuffer }>(this.sql, "SELECT handle FROM devices WHERE room = ?", id).map((r) => toBase64Url(new Uint8Array(r.handle))));
      const added = new Set(hashed.map((d) => toBase64Url(d.handle)).filter((h) => !known.has(h))).size;
      const total = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM devices")?.n ?? 0;
      if (total + added > LIMITS.maxRoomDevices) throw new HomeError("quota", { detail: quotaDetail(1, this.hard) });
      const replaced = hashed.map((d) => toBase64Url(d.handle)).filter((h) => known.has(h));
      try {
        this.ctx.storage.transactionSync(() => {
          for (const d of hashed) run(this.sql, "INSERT INTO devices (room, handle, read_hash, write_hash) VALUES (?, ?, ?, ?) ON CONFLICT(room, handle) DO UPDATE SET read_hash = excluded.read_hash, write_hash = excluded.write_hash", id, d.handle, d.read, d.write);
        });
      } catch {
        throw new HomeError("invalid_request", { hint: "a capability is used by another device" });
      }
      for (const h of replaced) this.close(toBase64Url(id), h);
      return new Uint8Array(0);
    });
  }

  /** Removes devices by handle. A handle that is not there is not an error. */
  revoke(id: Uint8Array, cap: Uint8Array, handles: readonly Uint8Array[]): Promise<Reply> {
    return reply(async () => {
      await this.registrar(id, cap);
      this.ctx.storage.transactionSync(() => {
        for (const h of handles) run(this.sql, "DELETE FROM devices WHERE room = ? AND handle = ?", id, h);
      });
      for (const h of handles) this.close(toBase64Url(id), toBase64Url(h));
      return new Uint8Array(0);
    });
  }

  /**
   * Appends one item. The same bytes again, while they are held, answer the sequence they got (a retry). Past the queue's bounds the
   * answer is `quota` and the sender falls back to delivering to each device itself.
   */
  append(id: Uint8Array, cap: Uint8Array, bytes: Uint8Array): Promise<Reply> {
    return reply(async () => {
      if (bytes.length === 0) throw new HomeError("invalid_request");
      if (bytes.length > ROOM_ITEM_MAX_BYTES) throw new HomeError("payload_too_large");
      const hash = toBase64Url(await sha256(bytes));
      const { hash: who } = await this.device(id, cap, "write");
      const r = this.room(id);
      if (r === undefined) throw new HomeError("unauthorized");
      const prior = one<{ seq: number }>(this.sql, "SELECT seq FROM items WHERE room = ? AND hash = ?", id, hash);
      if (prior !== undefined) return encodeRoomReceipt(prior.seq);
      const now = nowSeconds();
      this.take(this.writes, who, now, LIMITS.depositBurst, LIMITS.depositRefillPerSecond);
      if (r.items >= LIMITS.maxRoomItems || r.bytes + bytes.length > LIMITS.maxRoomBytes) throw new HomeError("quota", { detail: quotaDetail(2, this.hard) });
      const seq = r.next_seq;
      this.ctx.storage.transactionSync(() => {
        run(this.sql, "INSERT INTO items (room, seq, hash, bytes, expires_at) VALUES (?, ?, ?, ?, ?)", id, seq, hash, bytes, now + LIMITS.defaultRetentionSeconds);
        run(this.sql, "UPDATE rooms SET next_seq = ?, bytes = bytes + ?, items = items + 1 WHERE id = ?", seq + 1, bytes.length, id);
      });
      this.touch(id, r, now);
      this.broadcast(toBase64Url(id), seq, bytes);
      return encodeRoomReceipt(seq);
    });
  }

  /** The items after `after`, oldest first, one page. */
  read(id: Uint8Array, cap: Uint8Array, after: number): Promise<Reply> {
    return reply(async () => {
      const { hash: who } = await this.device(id, cap, "read");
      const r = this.room(id);
      if (r === undefined) throw new HomeError("unauthorized");
      const now = nowSeconds();
      this.take(this.reads, who, now, LIMITS.roomReadBurst, 1 / LIMITS.roomReadRefillSeconds);
      const head = r.next_seq - 1;
      const floor = one<{ m: number | null }>(this.sql, "SELECT MIN(seq) AS m FROM items WHERE room = ? AND expires_at > ?", id, now)?.m ?? head + 1;
      const items: { seq: number; bytes: Uint8Array }[] = [];
      let size = 0;
      let more = false;
      for (const row of this.sql.exec("SELECT seq, bytes FROM items WHERE room = ? AND seq > ? AND expires_at > ? ORDER BY seq", id, after, now) as Iterable<{ seq: number; bytes: ArrayBuffer }>) {
        const b = new Uint8Array(row.bytes);
        if (items.length >= ROOM_PAGE_MAX_ITEMS || (items.length > 0 && size + b.length > ROOM_PAGE_MAX_BYTES)) { more = true; break; }
        items.push({ seq: row.seq, bytes: b });
        size += b.length;
      }
      this.touch(id, r, now);
      return encodeRoomPage({ items, more, head, floor });
    });
  }

  // ------------------------------------------------------------------------------------------------------------- the socket

  override fetch(request: Request): Response {
    const room = new URL(request.url).pathname.slice(1); // set by the front door, never by the client
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    // Unauthenticated sockets are bounded so that opening them costs nobody else their place.
    const waiting = this.ctx.getWebSockets(room).filter((ws) => !this.attached(ws).authed);
    for (const ws of waiting.slice(0, Math.max(0, waiting.length - LIMITS.maxRoomWaitingSockets + 1))) { try { ws.close(WAKE_CLOSE.authTimeout, "too many waiting"); } catch { /* gone */ } }
    this.ctx.acceptWebSocket(server, [room]);
    server.serializeAttachment({ room, authed: false, at: Date.now() } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": ROOM_SUBPROTOCOL, "Cache-Control": "no-store" } });
  }

  private attached(ws: WebSocket): Attachment {
    const a = ws.deserializeAttachment() as Partial<Attachment> | null;
    return { room: a?.room ?? "", authed: a?.authed === true, at: a?.at ?? 0, ...(a?.handle === undefined ? {} : { handle: a.handle }) };
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = this.attached(ws);
    // Only `ping` (answered by the runtime) is text. After authentication the client sends nothing else.
    if (typeof message === "string" || a.authed) { ws.close(WAKE_CLOSE.badFrame, "unexpected"); return; }
    if (Date.now() > a.at + WAKE_AUTH_SECONDS * 1000) { ws.close(WAKE_CLOSE.authTimeout, "too late"); return; }
    let id: Uint8Array;
    let handle: Uint8Array;
    try {
      const cap = decodeRoomSocketAuth(new Uint8Array(message));
      id = fromBase64Url(a.room);
      ({ handle } = await this.device(id, cap, "read"));
    } catch (e) {
      if (e instanceof CborError) { ws.close(WAKE_CLOSE.badFrame, "bad frame"); return; }
      if (e instanceof HomeError) { ws.close(WAKE_CLOSE.unauthorized, "unauthorized"); return; }
      throw e;
    }
    const mine = toBase64Url(handle);
    // One socket per device: a newer one replaces the older.
    for (const other of this.ctx.getWebSockets(a.room)) if (other !== ws && this.attached(other).handle === mine) { try { other.close(WAKE_CLOSE.superseded, "superseded"); } catch { /* gone */ } }
    ws.serializeAttachment({ room: a.room, authed: true, at: a.at, handle: mine } satisfies Attachment);
    ws.send(encodeRoomSocketEvent({ kind: "ready", head: (this.room(id)?.next_seq ?? 1) - 1 }));
  }

  override webSocketClose(ws: WebSocket, code: number): void {
    try { ws.close(code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1000, "bye"); } catch { /* already closed */ }
  }

  private broadcast(room: string, seq: number, bytes: Uint8Array): void {
    const sockets = this.ctx.getWebSockets(room);
    if (sockets.length === 0) return;
    const frame = concat(encodeRoomSocketEvent({ kind: "item", seq, bytes }));
    for (const ws of sockets) if (this.attached(ws).authed) { try { ws.send(frame); } catch { /* gone; it reads when it reconnects */ } }
  }

  private close(room: string, handle?: string): void {
    for (const ws of this.ctx.getWebSockets(room)) {
      if (handle !== undefined && this.attached(ws).handle !== handle) continue;
      try { ws.close(WAKE_CLOSE.unauthorized, "revoked"); } catch { /* gone */ }
    }
  }

  // ------------------------------------------------------------------------------------------------------------- upkeep

  private async schedule(): Promise<void> {
    if (one(this.sql, "SELECT 1 AS x FROM rooms LIMIT 1") === undefined) return;
    const next = one<{ m: number | null }>(this.sql, "SELECT MIN(expires_at) AS m FROM items")?.m;
    // Expired items are swept at most once a day; a queue nobody used for 400 days goes then too.
    await this.store.setAlarm(Math.max(nowSeconds() + DAY, next ?? 0) * 1000);
  }

  override async alarm(): Promise<void> {
    const now = nowSeconds();
    const gone = all<{ room: ArrayBuffer; bytes: number; n: number }>(this.sql, "SELECT room, SUM(LENGTH(bytes)) AS bytes, COUNT(*) AS n FROM items WHERE expires_at <= ? GROUP BY room", now);
    this.ctx.storage.transactionSync(() => {
      for (const g of gone) run(this.sql, "UPDATE rooms SET bytes = bytes - ?, items = items - ? WHERE id = ?", g.bytes, g.n, new Uint8Array(g.room));
      run(this.sql, "DELETE FROM items WHERE expires_at <= ?", now);
    });
    for (const r of all<{ id: ArrayBuffer }>(this.sql, "SELECT id FROM rooms WHERE used_day < ?", Math.floor(now / DAY) - LIMITS.roomIdleDays)) this.drop(new Uint8Array(r.id));
    await this.schedule();
  }
}
