// SPDX-License-Identifier: MPL-2.0
// The group queue (feature om.room.fanout.v1, ADR-0332, ADR-0420, home-api.md section 10): one queue per group on the Home the
// group's admin chose, written once by a sender and read by every device of the group. The Home treats item bytes as opaque: they are
// sealed under a key of the group that it never holds. Devices are named to it only by random capabilities and a random handle.
import { toBase64Url, fromBase64Url } from "./bytes";
import { CborError, decode, encode, map, type CborValue } from "./cbor";
import { Obj } from "./fields";

export const ROOM_FEATURE = "om.room.fanout.v1";
export const ROOMS_PATH = "/v1/rooms";
export const ROOM_ID_BYTES = 32;
export const ROOM_CAP_BYTES = 32;
export const ROOM_HANDLE_BYTES = 16;
/** Largest item: the largest sealed bucket of a frame (131,072 bytes and its tag) with room for the wrapping. */
export const ROOM_ITEM_MAX_BYTES = 133_000;
export const ROOM_ITEM_TYPE = "application/octet-stream";
/** Most devices one register or revoke call names. */
export const ROOM_REGISTER_MAX = 64;
export const ROOM_PAGE_MAX_ITEMS = 256;
/** A device's doorbell route: its own Home's address and a deposit capability there (ADR-0332 rule 6). */
export const ROOM_BELL_URI_MAX = 256;
export const ROOM_BELL_CAP_MIN = 32;
export const ROOM_BELL_CAP_MAX = 64;
/** A read page holds items up to this many bytes (and always at least one). */
export const ROOM_PAGE_MAX_BYTES = 1024 * 1024;
export const ROOM_PAGE_REPLY_MAX = ROOM_PAGE_MAX_BYTES + ROOM_ITEM_MAX_BYTES + 16 * ROOM_PAGE_MAX_ITEMS;
export const ROOM_SUBPROTOCOL = "om-room.v1";

export interface RoomDeviceCaps { readonly handle: Uint8Array; readonly read: Uint8Array; readonly write: Uint8Array }
export interface RoomItem { readonly seq: number; readonly bytes: Uint8Array }
/** `head` is the newest sequence the queue ever gave; `floor` the oldest it still holds (head + 1 when it holds nothing). */
export interface RoomPage { readonly items: readonly RoomItem[]; readonly more: boolean; readonly head: number; readonly floor: number }

const exact = (b: Uint8Array, n: number): Uint8Array => {
  if (b.length !== n) throw new CborError(`expected ${String(n)} bytes`);
  return b;
};
const segment = (id: Uint8Array): string => toBase64Url(exact(id, ROOM_ID_BYTES));

export const roomPath = (id: Uint8Array): string => `${ROOMS_PATH}/${segment(id)}`;
export const roomDevicesPath = (id: Uint8Array): string => `${roomPath(id)}/devices`;
export const roomRevokePath = (id: Uint8Array): string => `${roomPath(id)}/devices/revoke`;
export const roomRotatePath = (id: Uint8Array): string => `${roomPath(id)}/registration`;
export const roomItemsPath = (id: Uint8Array): string => `${roomPath(id)}/items`;
export const roomReadPath = (id: Uint8Array, after: number): string => {
  if (!Number.isSafeInteger(after) || after < 0) throw new CborError("bad cursor");
  return `${roomItemsPath(id)}/after/${String(after)}`;
};
export const roomWakePath = (id: Uint8Array): string => `${roomPath(id)}/wake`;
export const roomBellPath = (id: Uint8Array): string => `${roomPath(id)}/doorbell`;

export type RoomOperation = "room" | "devices" | "revoke" | "registration" | "items" | "read" | "wake" | "doorbell";

/** `undefined` for anything that is not a group queue path in its one canonical form. `after` is the cursor of a read. */
export function parseRoomPath(path: string): { readonly id: Uint8Array; readonly op: RoomOperation; readonly after?: number } | undefined {
  const m = /^\/v1\/rooms\/([A-Za-z0-9_-]{43})(\/devices|\/devices\/revoke|\/registration|\/items|\/items\/after\/(0|[1-9]\d{0,14})|\/wake|\/doorbell)?$/.exec(path);
  if (!m || m[1] === undefined) return undefined;
  const id = fromBase64Url(m[1]);
  if (id.length !== ROOM_ID_BYTES || toBase64Url(id) !== m[1]) return undefined;
  if (m[3] !== undefined) return { id, op: "read", after: Number(m[3]) };
  const op: RoomOperation = m[2] === undefined ? "room" : m[2] === "/devices/revoke" ? "revoke" : (m[2].slice(1) as RoomOperation);
  return { id, op };
}

const head = (v: Uint8Array): Obj => {
  const o = new Obj(decode(v));
  if (o.uint(0) !== 1) throw new CborError("unsupported version");
  return o;
};

export function encodeRoomRegister(devices: readonly RoomDeviceCaps[]): Uint8Array<ArrayBuffer> {
  if (devices.length < 1 || devices.length > ROOM_REGISTER_MAX) throw new CborError("1..64 devices");
  return encode(map([[0, 1], [2, devices.map((d) => map([[0, exact(d.handle, ROOM_HANDLE_BYTES)], [1, exact(d.read, ROOM_CAP_BYTES)], [2, exact(d.write, ROOM_CAP_BYTES)]]))]]));
}

export function decodeRoomRegister(b: Uint8Array): RoomDeviceCaps[] {
  const o = head(b);
  const list = o.mapList(2, ROOM_REGISTER_MAX);
  o.done();
  if (list.length === 0) throw new CborError("no devices");
  return list.map((d) => {
    const out = { handle: d.bytes(0, ROOM_HANDLE_BYTES, ROOM_HANDLE_BYTES), read: d.bytes(1, ROOM_CAP_BYTES, ROOM_CAP_BYTES), write: d.bytes(2, ROOM_CAP_BYTES, ROOM_CAP_BYTES) };
    d.done();
    return out;
  });
}

export function encodeRoomRevoke(handles: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  if (handles.length < 1 || handles.length > ROOM_REGISTER_MAX) throw new CborError("1..64 handles");
  return encode(map([[0, 1], [2, handles.map((h) => exact(h, ROOM_HANDLE_BYTES))]]));
}

export function decodeRoomRevoke(b: Uint8Array): Uint8Array[] {
  const o = head(b);
  const handles = o.byteList(2, 1, ROOM_REGISTER_MAX, ROOM_HANDLE_BYTES, ROOM_HANDLE_BYTES);
  o.done();
  return handles;
}

export const encodeRoomRotate = (next: Uint8Array): Uint8Array<ArrayBuffer> => encode(map([[0, 1], [2, exact(next, ROOM_CAP_BYTES)]]));

export function decodeRoomRotate(b: Uint8Array): Uint8Array {
  const o = head(b);
  const next = o.bytes(2, ROOM_CAP_BYTES, ROOM_CAP_BYTES);
  o.done();
  return next;
}

export interface RoomBell { readonly relayUri: string; readonly cap: Uint8Array }

const bellChecked = (b: RoomBell): RoomBell => {
  if (b.relayUri.length < 1 || b.relayUri.length > ROOM_BELL_URI_MAX || b.cap.length < ROOM_BELL_CAP_MIN || b.cap.length > ROOM_BELL_CAP_MAX) throw new CborError("bad doorbell route");
  return b;
};
export function encodeRoomBell(bell: RoomBell): Uint8Array<ArrayBuffer> {
  const b = bellChecked(bell);
  return encode(map([[0, 1], [2, b.relayUri], [3, b.cap]]));
}

export function decodeRoomBell(bytes: Uint8Array): RoomBell {
  const o = head(bytes);
  const out = { relayUri: o.text(2, 1, ROOM_BELL_URI_MAX), cap: o.bytes(3, ROOM_BELL_CAP_MIN, ROOM_BELL_CAP_MAX) };
  o.done();
  return bellChecked(out);
}

export const encodeRoomReceipt = (seq: number): Uint8Array<ArrayBuffer> => encode(map([[0, 1], [1, seq]]));

export function decodeRoomReceipt(b: Uint8Array): number {
  const o = head(b);
  const seq = o.uint(1);
  o.done();
  return seq;
}

export function encodeRoomPage(page: RoomPage): Uint8Array<ArrayBuffer> {
  return encode(map([[0, 1], [1, page.items.map((i) => [i.seq, i.bytes])], [2, page.more], [3, page.head], [4, page.floor]]));
}

export function decodeRoomPage(b: Uint8Array): RoomPage {
  const o = head(b);
  const raw = o.raw(1);
  if (!Array.isArray(raw) || raw.length > ROOM_PAGE_MAX_ITEMS) throw new CborError("bad items");
  const items = (raw as CborValue[]).map((x) => {
    if (!Array.isArray(x) || x.length !== 2 || typeof x[0] !== "number" || !(x[1] instanceof Uint8Array)) throw new CborError("bad item");
    return { seq: x[0], bytes: x[1] };
  });
  const out = { items, more: o.bool(2), head: o.uint(3), floor: o.uint(4) };
  o.done();
  return out;
}

/** The first frame of a queue socket: the device's read capability. */
export const encodeRoomSocketAuth = (read: Uint8Array): Uint8Array<ArrayBuffer> => encode(map([[0, 1], [1, exact(read, ROOM_CAP_BYTES)]]));

export function decodeRoomSocketAuth(b: Uint8Array): Uint8Array {
  const o = head(b);
  const read = o.bytes(1, ROOM_CAP_BYTES, ROOM_CAP_BYTES);
  o.done();
  return read;
}

/** What the Home sends on a queue socket: `ready` with the newest sequence once authenticated, then each new item. */
export type RoomSocketEvent = { readonly kind: "ready"; readonly head: number } | { readonly kind: "item"; readonly seq: number; readonly bytes: Uint8Array };

export function encodeRoomSocketEvent(e: RoomSocketEvent): Uint8Array<ArrayBuffer> {
  return e.kind === "ready" ? encode(map([[0, 1], [1, 1], [2, e.head]])) : encode(map([[0, 1], [1, 2], [2, e.seq], [3, e.bytes]]));
}

export function decodeRoomSocketEvent(b: Uint8Array): RoomSocketEvent {
  const o = head(b);
  const kind = o.uint(1);
  if (kind === 1) {
    const h = o.uint(2);
    o.done();
    return { kind: "ready", head: h };
  }
  if (kind !== 2) throw new CborError("unknown event");
  const out = { kind: "item" as const, seq: o.uint(2), bytes: o.bytes(3, 1, ROOM_ITEM_MAX_BYTES) };
  o.done();
  return out;
}
