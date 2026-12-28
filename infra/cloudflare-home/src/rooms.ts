// SPDX-License-Identifier: AGPL-3.0-or-later
// Optional feature om.room.fanout.v1 (ADR-0332, ADR-0420, home-api.md section 10): one queue per group, on the Home the group's admin
// chose. A sender writes one copy and every device of the group reads it, so a large group does not cost the sender one upload per
// device. One SQLite Durable Object for the whole Home, so that the device budget has one view. The Home treats an item as opaque: it
// is sealed under a key of the group that the Home never holds. It learns how many devices a group has, when they write and read, and
// nothing about who they are. It holds capabilities only as hashes and names a device only by a random handle its registrar chose.
import { DurableObject } from "cloudflare:workers";
import {
  HomeError, ROOM_ITEM_MAX_BYTES, ROOM_PAGE_MAX_BYTES, ROOM_PAGE_MAX_ITEMS, ROOM_SUBPROTOCOL, CborError, WAKE_AUTH_SECONDS, WAKE_CLOSE, WAKE_PING, WAKE_PONG,
  concat, decodeRoomSocketAuth, encodeDepositRequest, encodeDoorbell, fromBase64Url, encodeRoomPage, encodeRoomReceipt, encodeRoomSocketEvent, quotaDetail, sha256, toBase64Url, toHex, type RoomDeviceCaps,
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
CREATE TABLE IF NOT EXISTS bells (room BLOB NOT NULL, handle BLOB NOT NULL, uri TEXT NOT NULL, cap BLOB NOT NULL, local INTEGER NOT NULL, seen INTEGER NOT NULL, rung INTEGER NOT NULL, sent_at INTEGER NOT NULL, day INTEGER NOT NULL, day_count INTEGER NOT NULL, PRIMARY KEY (room, handle));
`;

const DAY = 86_400;
const BELL_TIMEOUT_MS = 8000;
/** The device's Home says the route no longer exists: stop using it. Anything else is tried again with a later write. */
const GONE: ReadonlySet<string> = new Set(["unauthorized", "revoked", "not_found", "expired"]);

interface BellRow { room: ArrayBuffer; handle: ArrayBuffer; uri: string; cap: ArrayBuffer; local: number; head: number; day: number; day_count: number }
/** Unread and not yet rung for. Nothing newer than what the device has, or than what it was already rung for, rings. */
const BELL_PENDING = "FROM bells b JOIN rooms r ON r.id = b.room WHERE r.next_seq - 1 > MAX(b.seen, b.rung)";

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

  /** The least time between two rings of one device; an operational value a deployment may change. */
  private get bellSeconds(): number {
    const n = Number(this.env.OM_ROOM_BELL_SECONDS);
    return this.env.OM_ROOM_BELL_SECONDS !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : LIMITS.roomBellSeconds;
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
      run(this.sql, "DELETE FROM bells WHERE room = ?", id);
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
        for (const h of handles) {
          run(this.sql, "DELETE FROM devices WHERE room = ? AND handle = ?", id, h);
          run(this.sql, "DELETE FROM bells WHERE room = ? AND handle = ?", id, h);
        }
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
      const { handle: writer, hash: who } = await this.device(id, cap, "write");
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
      if (one(this.sql, "SELECT 1 AS x FROM bells WHERE room = ? LIMIT 1", id) !== undefined) {
        this.saw(id, writer, seq); // its app is open: it wrote
        await this.alarmBy(now + LIMITS.roomBellDelaySeconds);
      }
      return encodeRoomReceipt(seq);
    });
  }

  /** The items after `after`, oldest first, one page. */
  read(id: Uint8Array, cap: Uint8Array, after: number): Promise<Reply> {
    return reply(async () => {
      const { handle, hash: who } = await this.device(id, cap, "read");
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
      if (!more) this.saw(id, handle, head);
      return encodeRoomPage({ items, more, head, floor });
    });
  }

  // ------------------------------------------------------------------------------------------------------------- doorbells

  /**
   * A device asks to be rung when its app is closed (ADR-0332 rule 6): it names its own Home and a deposit capability there.
   * `local` says that this Home is its own, which a Worker cannot reach by address. Only what is written from now on rings.
   */
  bell(id: Uint8Array, cap: Uint8Array, relayUri: string, deposit: Uint8Array, local: boolean): Promise<Reply> {
    return reply(async () => {
      const { handle } = await this.device(id, cap, "read");
      const head = (this.room(id)?.next_seq ?? 1) - 1;
      run(this.sql, "INSERT INTO bells (room, handle, uri, cap, local, seen, rung, sent_at, day, day_count) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0) ON CONFLICT(room, handle) DO UPDATE SET uri = excluded.uri, cap = excluded.cap, local = excluded.local", id, handle, relayUri, deposit, local ? 1 : 0, head);
      return new Uint8Array(0);
    });
  }

  unbell(id: Uint8Array, cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const { handle } = await this.device(id, cap, "read");
      run(this.sql, "DELETE FROM bells WHERE room = ? AND handle = ?", id, handle);
      return new Uint8Array(0);
    });
  }

  /** The device has everything up to `seq`. */
  private saw(id: Uint8Array, handle: Uint8Array, seq: number): void {
    run(this.sql, "UPDATE bells SET seen = ? WHERE room = ? AND handle = ? AND seen < ?", seq, id, handle, seq);
  }

  /** Rings the devices that are due, one batch a run, and returns when the next run is wanted (seconds), if any. */
  private async ring(): Promise<number | undefined> {
    const now = nowSeconds();
    const today = Math.floor(now / DAY);
    const due = all<BellRow>(this.sql, `SELECT b.room, b.handle, b.uri, b.cap, b.local, r.next_seq - 1 AS head, b.day, b.day_count ${BELL_PENDING} AND b.sent_at <= ? AND NOT (b.day = ? AND b.day_count >= ?) LIMIT ?`, now - this.bellSeconds, today, LIMITS.roomBellsPerDay, LIMITS.roomBellBatch + 1);
    const calls: Promise<void>[] = [];
    for (const b of due.slice(0, LIMITS.roomBellBatch)) {
      const [room, handle] = [new Uint8Array(b.room), new Uint8Array(b.handle)];
      const mine = toBase64Url(handle);
      if (this.ctx.getWebSockets(toBase64Url(room)).some((ws) => this.attached(ws).handle === mine)) { this.saw(room, handle, b.head); continue; }
      // Claimed before the network call, so that a run that interleaves does not ring it again.
      run(this.sql, "UPDATE bells SET rung = ?, sent_at = ?, day = ?, day_count = ? WHERE room = ? AND handle = ?", b.head, now, today, b.day === today ? b.day_count + 1 : 1, room, handle);
      calls.push(this.send(b).then((gone) => { if (gone) run(this.sql, "DELETE FROM bells WHERE room = ? AND handle = ?", room, handle); }));
    }
    await Promise.all(calls);
    if (due.length > LIMITS.roomBellBatch) return now + 1;
    // Those rung within the hour with something newer since: once their hour is over.
    const next = one<{ m: number | null }>(this.sql, `SELECT MIN(b.sent_at) AS m ${BELL_PENDING} AND b.sent_at > ?`, now - this.bellSeconds)?.m;
    return next === null || next === undefined ? undefined : next + this.bellSeconds;
  }

  /** One doorbell: an ordinary deposit at the device's own Home. True if that Home says the route is gone. A lost one costs time only. */
  private async send(b: BellRow): Promise<boolean> {
    const cap = new Uint8Array(b.cap);
    const random = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));
    const expiresAt = nowSeconds() + DAY;
    const req = { requestId: random(16), cap, envelope: encodeDoorbell(random, expiresAt), expiresAt };
    try {
      if (b.local === 1) {
        const r = await this.env.QUEUES.get(this.env.QUEUES.idFromName(`q:${toHex(cap.slice(0, 16))}`)).deposit(req);
        return !r.ok && GONE.has(r.error);
      }
      const res = await fetch(new URL("v1/relay/deposit", b.uri), { method: "POST", redirect: "manual", signal: AbortSignal.timeout(BELL_TIMEOUT_MS), headers: { "content-type": "application/cbor" }, body: encodeDepositRequest(req) });
      await res.body?.cancel();
      return res.status === 401 || res.status === 404 || res.status === 410;
    } catch { return false; }
  }

  private async alarmBy(at: number): Promise<void> {
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at * 1000) await this.store.setAlarm(at * 1000);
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
    const a = this.attached(ws);
    // What was pushed over this socket arrived.
    if (a.authed && a.handle !== undefined) {
      const id = fromBase64Url(a.room);
      this.saw(id, fromBase64Url(a.handle), (this.room(id)?.next_seq ?? 1) - 1);
    }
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

  private async schedule(ringAt?: number): Promise<void> {
    if (one(this.sql, "SELECT 1 AS x FROM rooms LIMIT 1") === undefined) return;
    const next = one<{ m: number | null }>(this.sql, "SELECT MIN(expires_at) AS m FROM items")?.m;
    // Expired items are swept at most once a day; a queue nobody used for 400 days goes then too.
    const sweep = Math.max(nowSeconds() + DAY, next ?? 0);
    await this.alarmBy(Math.min(sweep, ringAt ?? sweep)); // never later than what is already set: a ring may be waiting
  }

  override async alarm(): Promise<void> {
    const now = nowSeconds();
    const gone = all<{ room: ArrayBuffer; bytes: number; n: number }>(this.sql, "SELECT room, SUM(LENGTH(bytes)) AS bytes, COUNT(*) AS n FROM items WHERE expires_at <= ? GROUP BY room", now);
    this.ctx.storage.transactionSync(() => {
      for (const g of gone) run(this.sql, "UPDATE rooms SET bytes = bytes - ?, items = items - ? WHERE id = ?", g.bytes, g.n, new Uint8Array(g.room));
      run(this.sql, "DELETE FROM items WHERE expires_at <= ?", now);
    });
    for (const r of all<{ id: ArrayBuffer }>(this.sql, "SELECT id FROM rooms WHERE used_day < ?", Math.floor(now / DAY) - LIMITS.roomIdleDays)) this.drop(new Uint8Array(r.id));
    await this.schedule(await this.ring());
  }
}
