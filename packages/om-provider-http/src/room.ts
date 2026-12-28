// SPDX-License-Identifier: MPL-2.0
// Client of a group queue (feature om.room.fanout.v1, ADR-0332, ADR-0420, home-api.md section 10). Items are opaque: Core seals and
// opens them, and this client only carries them. Capabilities travel in the Authorization header or the CBOR body, never in a URL.
import {
  FEATURES, ROOM_CAP_BYTES, ROOM_ITEM_MAX_BYTES, ROOM_ITEM_TYPE, ROOM_PAGE_REPLY_MAX, ROOM_SUBPROTOCOL, WAKE_PING, WAKE_PONG,
  decode, decodeRoomPage, decodeRoomReceipt, decodeRoomSocketEvent, encodeRoomBell, encodeRoomRegister, encodeRoomRevoke, encodeRoomRotate, encodeRoomSocketAuth,
  roomBellPath, roomDevicesPath, roomItemsPath, roomPath, roomReadPath, roomRevokePath, roomRotatePath, roomWakePath,
  Obj, type HomeErrorName, type RoomDeviceCaps, type RoomItem, type RoomPage,
} from "@om/home-wire";
import type { ProviderConfig } from "./config";
import { exchange, type HttpOptions } from "./http";

export interface RoomClientOptions {
  readonly config: ProviderConfig;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /** The owner's admission secret for THIS Home; sent only to make a queue. */
  readonly admission?: Uint8Array;
}

/**
 * `home`: a typed Home answer (`unauthorized` for a capability that no longer works, `quota` when the queue or the Home is full or held,
 * `rate_limited`). `network` and `gateway`: the outcome is unknown; the same call may be made again (an item sent twice is stored once).
 */
export type RoomFailure =
  | { readonly kind: "home"; readonly name: HomeErrorName | "unknown"; readonly retryable: boolean; readonly retryAfterSeconds?: number; readonly quotaClass?: number }
  | { readonly kind: "network" }
  | { readonly kind: "gateway"; readonly status: number };
export type RoomResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: RoomFailure };

export interface RoomClient {
  readonly baseUrl: string;
  /** `no`: this Home, for example an older one, cannot hold a group queue. `unreachable`: it did not say. */
  supported(): Promise<"yes" | "no" | "unreachable">;
  create(room: Uint8Array, registration: Uint8Array): Promise<RoomResult<undefined>>;
  remove(room: Uint8Array, registration: Uint8Array): Promise<RoomResult<undefined>>;
  rotate(room: Uint8Array, registration: Uint8Array, next: Uint8Array): Promise<RoomResult<undefined>>;
  register(room: Uint8Array, registration: Uint8Array, devices: readonly RoomDeviceCaps[]): Promise<RoomResult<undefined>>;
  revoke(room: Uint8Array, registration: Uint8Array, handles: readonly Uint8Array[]): Promise<RoomResult<undefined>>;
  /** Writes one item and answers its sequence in the queue. */
  append(room: Uint8Array, write: Uint8Array, item: Uint8Array): Promise<RoomResult<number>>;
  read(room: Uint8Array, read: Uint8Array, after: number): Promise<RoomResult<RoomPage>>;
  /** Asks to be rung at this device's own Home while its app is closed (ADR-0332 rule 6). */
  ring(room: Uint8Array, read: Uint8Array, relayUri: string, deposit: Uint8Array): Promise<RoomResult<undefined>>;
  unring(room: Uint8Array, read: Uint8Array): Promise<RoomResult<undefined>>;
}

const MAX_CAPABILITIES_REPLY = 64 * 1024;
const MAX_ERROR_REPLY = 8 * 1024;
const INVALID: RoomFailure = { kind: "home", name: "invalid_request", retryable: false };

export function createRoomClient(opts: RoomClientOptions): RoomClient {
  const base = opts.config.baseUrl;
  const http: HttpOptions = { fetch: opts.fetch ?? ((...a) => fetch(...a)), timeoutMs: opts.timeoutMs ?? 20_000, ...(opts.admission === undefined ? {} : { admission: opts.admission }) };

  async function call(path: () => string, method: "GET" | "POST" | "PUT" | "DELETE", cap: Uint8Array, body?: () => Uint8Array, maxReplyBytes = MAX_ERROR_REPLY, headers?: Record<string, string>): Promise<RoomResult<Uint8Array>> {
    let url: string;
    let bytes: Uint8Array | undefined;
    try {
      if (cap.length !== ROOM_CAP_BYTES) return { ok: false, failure: INVALID };
      url = `${base}${path()}`;
      bytes = body?.();
    } catch { return { ok: false, failure: INVALID }; }
    const r = await exchange(http, url, { method, bearer: cap, maxReplyBytes, ...(bytes === undefined ? {} : { body: bytes }), ...(headers === undefined ? {} : { headers }) });
    if (r.kind === "ok") return { ok: true, value: r.body };
    if (r.kind === "network") return { ok: false, failure: { kind: "network" } };
    if (r.kind === "gateway") return { ok: false, failure: { kind: "gateway", status: r.status } };
    const e = r.error;
    let quotaClass: number | undefined;
    if (e.name === "quota" && e.detail !== undefined) try { quotaClass = new Obj(decode(e.detail)).uint(0); } catch { /* no readable detail */ }
    return { ok: false, failure: { kind: "home", name: e.name, retryable: e.retryable, ...(e.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: e.retryAfterSeconds }), ...(quotaClass === undefined ? {} : { quotaClass }) } };
  }

  const done = (r: RoomResult<Uint8Array>): RoomResult<undefined> => (r.ok ? { ok: true, value: undefined } : r);
  const read = <T>(r: RoomResult<Uint8Array>, parse: (b: Uint8Array) => T): RoomResult<T> => {
    if (!r.ok) return r;
    try { return { ok: true, value: parse(r.value) }; } catch { return { ok: false, failure: { kind: "gateway", status: 200 } }; }
  };

  return {
    baseUrl: base,
    async supported() {
      const r = await exchange(http, `${base}/.well-known/om-provider-capabilities`, { method: "GET", maxReplyBytes: MAX_CAPABILITIES_REPLY });
      if (r.kind !== "ok") return "unreachable";
      try {
        const features = (JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(r.body)) as { features?: unknown } | null)?.features;
        return Array.isArray(features) ? (features.includes(FEATURES.roomFanout) ? "yes" : "no") : "unreachable";
      } catch { return "unreachable"; }
    },
    create: async (room, cap) => done(await call(() => roomPath(room), "PUT", cap)),
    remove: async (room, cap) => done(await call(() => roomPath(room), "DELETE", cap)),
    rotate: async (room, cap, next) => done(await call(() => roomRotatePath(room), "POST", cap, () => encodeRoomRotate(next))),
    ring: async (room, cap, relayUri, deposit) => done(await call(() => roomBellPath(room), "PUT", cap, () => encodeRoomBell({ relayUri, cap: deposit }))),
    unring: async (room, cap) => done(await call(() => roomBellPath(room), "DELETE", cap)),
    register: async (room, cap, devices) => done(await call(() => roomDevicesPath(room), "POST", cap, () => encodeRoomRegister(devices))),
    revoke: async (room, cap, handles) => done(await call(() => roomRevokePath(room), "POST", cap, () => encodeRoomRevoke(handles))),
    async append(room, write, item) {
      if (item.length === 0 || item.length > ROOM_ITEM_MAX_BYTES) return { ok: false, failure: INVALID };
      return read(await call(() => roomItemsPath(room), "POST", write, () => item, MAX_ERROR_REPLY, { "content-type": ROOM_ITEM_TYPE }), decodeRoomReceipt);
    },
    read: async (room, cap, after) => read(await call(() => roomReadPath(room, after), "GET", cap, undefined, ROOM_PAGE_REPLY_MAX), decodeRoomPage),
  };
}

export type RoomSocketFactory = (url: string, protocols: string[]) => WebSocket;

export interface RoomSocketHandlers {
  /** Authenticated; `head` is the newest sequence the queue gave, so a caller behind it reads the rest. */
  ready(head: number): void;
  item(item: RoomItem): void;
  /** The socket ended; `code` is the close code (the wake channel's `WAKE_CLOSE` codes when the Home refused). Never called after `close()`. */
  closed(code: number): void;
}

export interface RoomSocket { close(): void }

/** One queue socket: authenticates with the read capability, pings, and hands each new item on. It does not reconnect by itself. */
export function openRoomSocket(opts: { readonly base: string; readonly webSocket: RoomSocketFactory; readonly room: Uint8Array; readonly read: Uint8Array; readonly on: RoomSocketHandlers; readonly pingMs?: number }): RoomSocket {
  const url = `${opts.base.replace(/^http/, "ws")}${roomWakePath(opts.room)}`;
  const auth = encodeRoomSocketAuth(opts.read);
  const ws = opts.webSocket(url, [ROOM_SUBPROTOCOL]);
  ws.binaryType = "arraybuffer";
  let done = false;
  let ping: ReturnType<typeof setInterval> | undefined;
  let heard = true;
  const end = (): void => {
    done = true;
    if (ping !== undefined) clearInterval(ping);
  };
  ws.onopen = () => {
    ws.send(auth);
    // A socket that stops answering pings is closed, so that the caller reconnects.
    ping = setInterval(() => {
      if (!heard) { try { ws.close(4000, "silent"); } catch { /* gone */ } return; }
      heard = false;
      try { ws.send(WAKE_PING); } catch { /* closing */ }
    }, opts.pingMs ?? 45_000);
  };
  ws.onmessage = (m: MessageEvent) => {
    heard = true;
    if (done || m.data === WAKE_PONG || typeof m.data === "string") return;
    try {
      const e = decodeRoomSocketEvent(new Uint8Array(m.data as ArrayBuffer));
      if (e.kind === "ready") opts.on.ready(e.head);
      else opts.on.item({ seq: e.seq, bytes: e.bytes });
    } catch { try { ws.close(4000, "bad frame"); } catch { /* gone */ } }
  };
  ws.onclose = (c: CloseEvent) => {
    if (done) return;
    end();
    opts.on.closed(c.code);
  };
  return {
    close: () => {
      end();
      try { ws.close(1000, "bye"); } catch { /* gone */ }
    },
  };
}
