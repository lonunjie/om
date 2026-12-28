// SPDX-License-Identifier: MPL-2.0
// The host side of a group queue (ADR-0332, ADR-0420 slice 3). Core says what each queued group owes (`group_queue_work`) and seals
// and opens every item; this only carries opaque bytes and capabilities to the Beacon the group names, and reports back:
//
//   * replace the registration capability, revoke and register, in that order; then write each queued item once;
//   * read what is new: pushed over one socket per group while the app is on screen, otherwise a rare read;
//   * a queue that refuses writes, or has not answered for 10 minutes, hands its items back to go to each device (above 512 devices
//     not on mobile data: they wait), and says so with a `delivery_down` event (ADR-0332 rule 5).
//
// It decides nothing about a group. Every Core call it makes is durable before it resolves.
import type { GroupEvent, GroupStep, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { fromHex, toHex } from "./types";

export interface QueueWork {
  readonly conversationId: string;
  /** The Beacon the group names, and the queue there (hex). */
  readonly url: string;
  readonly queue: string;
  readonly cap?: string | null;
  readonly rotate?: { readonly cap: string; readonly newCap: string } | null;
  readonly revoke: readonly string[];
  /** This device's `[handle, read, write]`, while the Beacon has not confirmed them. */
  readonly register?: readonly [string, string, string] | null;
  readonly writeCap?: string | null;
  readonly writes: readonly { readonly id: number; readonly item: string }[];
  readonly readCap?: string | null;
  readonly after: number;
  readonly devices: number;
  /** This device's doorbell route to give the Beacon (ADR-0332 rule 6); an empty `relayUri` takes it back. `mark` is reported back. */
  readonly bell?: { readonly relayUri: string; readonly cap: string; readonly mark: string } | null;
}

export interface QueueDone {
  rotated: boolean;
  revoked: string[];
  registered: boolean;
  lost: boolean;
  bell?: string;
}

/** The Core calls the worker needs (see `GroupCore`). */
export interface QueueCore {
  queueWork(ctx: ProfileExecutionContext): readonly QueueWork[];
  queueDone(ctx: ProfileExecutionContext, conversationId: string, done: QueueDone): Promise<void>;
  queueReceive(ctx: ProfileExecutionContext, conversationId: string, seq: number, item: string): Promise<GroupStep>;
  queueFallback(ctx: ProfileExecutionContext, ids: readonly number[]): Promise<void>;
  outboxDone(ctx: ProfileExecutionContext, ids: readonly number[]): Promise<void>;
}

export interface QueueFailure { readonly kind: "home" | "network" | "gateway"; readonly name?: string; readonly retryAfterSeconds?: number }
export type QueueResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: QueueFailure };
export interface QueueItem { readonly seq: number; readonly bytes: Uint8Array }

/** What a group queue client does; `createRoomClient` of `@om/provider-http` is one. */
export interface QueueClient {
  supported(): Promise<"yes" | "no" | "unreachable">;
  create(queue: Uint8Array, cap: Uint8Array): Promise<QueueResult<undefined>>;
  remove(queue: Uint8Array, cap: Uint8Array): Promise<QueueResult<undefined>>;
  rotate(queue: Uint8Array, cap: Uint8Array, next: Uint8Array): Promise<QueueResult<undefined>>;
  register(queue: Uint8Array, cap: Uint8Array, devices: readonly { handle: Uint8Array; read: Uint8Array; write: Uint8Array }[]): Promise<QueueResult<undefined>>;
  revoke(queue: Uint8Array, cap: Uint8Array, handles: readonly Uint8Array[]): Promise<QueueResult<undefined>>;
  append(queue: Uint8Array, write: Uint8Array, item: Uint8Array): Promise<QueueResult<number>>;
  read(queue: Uint8Array, read: Uint8Array, after: number): Promise<QueueResult<{ readonly items: readonly QueueItem[]; readonly more: boolean; readonly head: number }>>;
  ring(queue: Uint8Array, read: Uint8Array, relayUri: string, deposit: Uint8Array): Promise<QueueResult<undefined>>;
  unring(queue: Uint8Array, read: Uint8Array): Promise<QueueResult<undefined>>;
}

export interface QueueSocketHandlers {
  ready(head: number): void;
  item(item: QueueItem): void;
  closed(code: number): void;
}

/** What the app gives the driver so that groups can use a queue. */
export interface QueueHost {
  /** The person's own Beacon, where this device can make a queue; null when it has none it may make one on. */
  ownBeacon(): Promise<string | null>;
  client(url: string): Promise<QueueClient>;
  socket?(url: string, queue: Uint8Array, read: Uint8Array, on: QueueSocketHandlers): { close(): void };
  /** Whether the app is on screen (sockets are only held then). */
  active?(): boolean;
  /** Whether this device is on a connection the person pays for by the byte. */
  metered?(): boolean;
  now?(): number;
}

const DOWN_AFTER_MS = 10 * 60_000;
const IDLE_READ_MS = 30 * 60_000;
const BACKOFF_MS = 5_000;
const BACKOFF_MAX_MS = 5 * 60_000;
/** Above this many devices a group does not fall back to one copy each on a metered connection (ADR-0332 rule 5). */
const METERED_DEVICES = 512;
const BATCH = 64;

interface Room {
  conversationId: string;
  profileId: ProfileId;
  /** No request before this time. */
  until: number;
  failures: number;
  failedSince?: number | undefined;
  down: boolean;
  waiting: boolean;
  /** The last write was refused or lost: only a write that goes through says the queue works again. */
  writeFailed: boolean;
  lastRead?: number;
  /** Items pushed and not yet applied. */
  pushed: QueueItem[];
  head: number;
  socket?: { key: string; close(): void } | undefined;
  socketAt: number;
  /** A doorbell call that failed is not made again before this. It says nothing about whether the queue works. */
  bellAt: number;
}

export interface QueueWorker {
  /** One look at every queued group of the profile. True if anything moved. */
  pass(ctx: ProfileExecutionContext): Promise<boolean>;
  dispose(): void;
}

export function createQueueWorker(opts: {
  readonly core: QueueCore;
  readonly host: QueueHost;
  /** A durable step: finish it and tell the listeners. */
  readonly step: (ctx: ProfileExecutionContext, step: GroupStep) => Promise<void>;
  readonly emit: (profileId: ProfileId, events: readonly GroupEvent[]) => void;
  /** Something arrived on a socket: run a pass. */
  readonly kick: (ctx: ProfileExecutionContext) => void;
}): QueueWorker {
  const { core, host } = opts;
  const now = (): number => host.now?.() ?? Date.now();
  const rooms = new Map<string, Room>();
  let disposed = false;

  const drop = (key: string, room: Room): void => {
    room.socket?.close();
    room.socket = undefined;
    rooms.delete(key);
  };

  function fail(ctx: ProfileExecutionContext, room: Room, failure: QueueFailure): void {
    room.failedSince ??= now();
    room.failures += 1;
    const wait = failure.retryAfterSeconds !== undefined ? failure.retryAfterSeconds * 1000 : Math.min(BACKOFF_MS * 2 ** (room.failures - 1), BACKOFF_MAX_MS);
    room.until = now() + wait;
    // A Beacon that refuses writes says so at once; one that does not answer is given 10 minutes.
    if (failure.name === "quota" || now() - room.failedSince >= DOWN_AFTER_MS) say(ctx, room, true, room.waiting);
  }

  function ok(ctx: ProfileExecutionContext, room: Room): void {
    if (room.writeFailed) return;
    room.failures = 0;
    room.failedSince = undefined;
    room.until = 0;
    say(ctx, room, false, false);
  }

  function say(ctx: ProfileExecutionContext, room: Room, down: boolean, waiting: boolean): void {
    if (room.down === down && room.waiting === waiting) return;
    room.down = down;
    room.waiting = waiting;
    opts.emit(ctx.profileId, [{ kind: "delivery_down", conversationId: room.conversationId as never, down, waiting }]);
  }

  /** Replace, revoke and register, in that order; what was done is reported even when a later call fails. */
  async function upkeep(ctx: ProfileExecutionContext, room: Room, w: QueueWork, client: QueueClient, queue: Uint8Array): Promise<boolean> {
    const done: QueueDone = { rotated: false, revoked: [], registered: false, lost: false };
    let failure: QueueFailure | undefined;
    if (w.rotate) {
      const r = await client.rotate(queue, fromHex(w.rotate.cap), fromHex(w.rotate.newCap));
      if (r.ok) done.rotated = true; else failure = r.failure;
    }
    const cap = w.cap ? fromHex(w.cap) : undefined;
    for (let i = 0; failure === undefined && cap !== undefined && i < w.revoke.length; i += BATCH) {
      const handles = w.revoke.slice(i, i + BATCH);
      const r = await client.revoke(queue, cap, handles.map(fromHex));
      if (r.ok) done.revoked.push(...handles); else failure = r.failure;
    }
    if (failure === undefined && cap !== undefined && w.register) {
      const [handle, read, write] = w.register;
      const r = await client.register(queue, cap, [{ handle: fromHex(handle), read: fromHex(read), write: fromHex(write) }]);
      if (r.ok) done.registered = true; else failure = r.failure;
    }
    const did = done.rotated || done.revoked.length > 0 || done.registered;
    if (did) await core.queueDone(ctx, w.conversationId, done);
    if (failure !== undefined) fail(ctx, room, failure);
    else if (did) ok(ctx, room);
    return did;
  }

  /** Write what waits, once each and in order; an item the Beacon did not take stays. */
  async function write(ctx: ProfileExecutionContext, room: Room, w: QueueWork, client: QueueClient, queue: Uint8Array): Promise<boolean> {
    if (w.writes.length === 0 || !w.writeCap) return false;
    const cap = fromHex(w.writeCap);
    const sent: number[] = [];
    let moved = false;
    let failure: QueueFailure | undefined;
    for (const item of w.writes) {
      const r = await client.append(queue, cap, fromHex(item.item));
      if (!r.ok) { failure = r.failure; break; }
      sent.push(item.id);
      if (sent.length >= BATCH) { await core.outboxDone(ctx, sent.splice(0)); moved = true; }
    }
    if (sent.length > 0) { await core.outboxDone(ctx, sent); moved = true; }
    room.writeFailed = failure !== undefined;
    if (failure === undefined) ok(ctx, room);
    else {
      if (failure.name === "unauthorized") {
        // The pair no longer works: register again.
        await core.queueDone(ctx, w.conversationId, { rotated: false, revoked: [], registered: false, lost: true });
        moved = true;
      }
      fail(ctx, room, failure);
    }
    return moved;
  }

  /** Give the Beacon this device's doorbell route, or take it back. A Beacon that does not take it costs an alert, nothing else. */
  async function bell(ctx: ProfileExecutionContext, room: Room, w: QueueWork, client: QueueClient, queue: Uint8Array): Promise<boolean> {
    if (!w.bell || !w.readCap || now() < room.bellAt) return false;
    const read = fromHex(w.readCap);
    const r = w.bell.relayUri === "" ? await client.unring(queue, read) : await client.ring(queue, read, w.bell.relayUri, fromHex(w.bell.cap));
    if (!r.ok) { room.bellAt = now() + BACKOFF_MAX_MS; return false; }
    await core.queueDone(ctx, w.conversationId, { rotated: false, revoked: [], registered: false, lost: false, bell: w.bell.mark });
    return true;
  }

  async function receive(ctx: ProfileExecutionContext, conversationId: string, item: QueueItem): Promise<void> {
    await opts.step(ctx, await core.queueReceive(ctx, conversationId, item.seq, toHex(item.bytes)));
  }

  /** Hold a socket while the app is on screen, apply what it pushed, and read what it did not. */
  async function read(ctx: ProfileExecutionContext, room: Room, w: QueueWork, client: QueueClient, queue: Uint8Array): Promise<boolean> {
    if (!w.readCap) { room.socket?.close(); room.socket = undefined; return false; }
    const cap = fromHex(w.readCap);
    const key = `${w.url} ${w.queue} ${w.readCap}`;
    const wanted = host.socket !== undefined && (host.active?.() ?? true);
    if (room.socket && (!wanted || room.socket.key !== key)) { room.socket.close(); room.socket = undefined; }
    if (wanted && !room.socket && now() >= room.socketAt) {
      let open = true;
      const socket = host.socket?.(w.url, queue, cap, {
        ready: (head) => { room.head = Math.max(room.head, head); opts.kick(ctx); },
        item: (it) => { room.head = Math.max(room.head, it.seq); room.pushed.push(it); opts.kick(ctx); },
        closed: () => { if (open) { open = false; room.socket = undefined; room.socketAt = now() + BACKOFF_MAX_MS; } },
      });
      if (socket) {
        room.socket = { key, close: () => { open = false; socket.close(); } };
        room.lastRead ??= now(); // `ready` says whether there is something to read
      }
    }
    let after = w.after;
    let moved = false;
    for (const it of room.pushed.splice(0).sort((a, b) => a.seq - b.seq)) {
      if (it.seq !== after + 1) continue; // a gap is read below
      await receive(ctx, w.conversationId, it);
      after = it.seq;
      moved = true;
    }
    const due = room.head > after || (!room.socket && (room.lastRead === undefined || now() - room.lastRead >= IDLE_READ_MS));
    if (!due || now() < room.until) return moved;
    for (;;) {
      const r = await client.read(queue, cap, after);
      if (!r.ok) {
        if (r.failure.name === "unauthorized") {
          await core.queueDone(ctx, w.conversationId, { rotated: false, revoked: [], registered: false, lost: true });
          moved = true;
        }
        fail(ctx, room, r.failure);
        return moved;
      }
      for (const it of r.value.items) {
        await receive(ctx, w.conversationId, it);
        after = it.seq;
        moved = true;
      }
      // Nothing more to ask for, also where what came after has expired from the queue.
      if (!r.value.more || r.value.items.length === 0) { room.head = after; break; }
    }
    room.lastRead = now();
    ok(ctx, room);
    return moved;
  }

  async function one(ctx: ProfileExecutionContext, room: Room, w: QueueWork): Promise<boolean> {
    let moved = false;
    const queue = fromHex(w.queue);
    // A device that cannot write yet (not registered) counts against the queue like a write that failed.
    if (w.writes.length > 0 && !w.writeCap) room.failedSince ??= now();
    if (now() >= room.until) {
      const client = await host.client(w.url);
      moved = await upkeep(ctx, room, w, client, queue);
      if (now() >= room.until) moved = (await write(ctx, room, w, client, queue)) || moved;
      moved = (await read(ctx, room, w, client, queue)) || moved;
      if (now() >= room.until) moved = (await bell(ctx, room, w, client, queue)) || moved;
    } else if (room.pushed.length > 0) {
      moved = await read(ctx, room, w, await host.client(w.url), queue);
    }
    if (room.down || (room.failedSince !== undefined && now() - room.failedSince >= DOWN_AFTER_MS)) {
      const left = core.queueWork(ctx).find((x) => x.conversationId === w.conversationId)?.writes ?? [];
      if (left.length > 0) {
        const held = w.devices > METERED_DEVICES && (host.metered?.() ?? false);
        say(ctx, room, true, held);
        if (!held) {
          await core.queueFallback(ctx, left.map((x) => x.id));
          moved = true;
        }
      }
    }
    return moved;
  }

  return {
    async pass(ctx) {
      if (disposed) return false;
      const works = core.queueWork(ctx);
      const seen = new Set<string>();
      let moved = false;
      for (const w of works) {
        const key = `${ctx.profileId} ${w.conversationId}`;
        seen.add(key);
        let room = rooms.get(key);
        if (!room) {
          room = { conversationId: w.conversationId, profileId: ctx.profileId, until: 0, failures: 0, down: false, waiting: false, writeFailed: false, pushed: [], head: 0, socketAt: 0, bellAt: 0 };
          rooms.set(key, room);
        }
        try { moved = (await one(ctx, room, w)) || moved; } catch { fail(ctx, room, { kind: "network" }); }
      }
      for (const [key, room] of rooms) if (room.profileId === ctx.profileId && !seen.has(key)) drop(key, room);
      return moved;
    },
    dispose() {
      disposed = true;
      for (const [key, room] of rooms) drop(key, room);
    },
  };
}
