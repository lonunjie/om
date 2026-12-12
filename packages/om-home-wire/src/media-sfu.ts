// SPDX-License-Identifier: MPL-2.0
// Optional own-Home group-call forwarding, om.media.sfu.v1 (ADR-0305): the private canonical CBOR bodies of
// spec/cddl/media-sfu.cddl, frozen with verification/vectors/media-sfu-vectors.json. Seats are indexes 0..63 (0 = the
// host); the Home names every published track as {index, serial}. Decoders refuse anything the CDDL or the semantic
// rules below refuse (`CborError`); encoders produce the only accepted encoding.
import { API_MAJOR } from "./version";
import { CborError, decode, encode, map, type CborValue } from "./cbor";
import { Obj } from "./fields";

export const MEDIA_SFU_FEATURE = "om.media.sfu.v1";
export const MEDIA_SFU_PATHS = {
  rooms: "/v1/media/sfu/rooms",
  revoke: "/v1/media/sfu/rooms/revoke",
  add: "/v1/media/sfu/rooms/add",
  renew: "/v1/media/sfu/rooms/renew",
  delete: "/v1/media/sfu/rooms/delete",
  session: "/v1/media/sfu/session",
  tracks: "/v1/media/sfu/tracks",
  pull: "/v1/media/sfu/pull",
  renegotiate: "/v1/media/sfu/renegotiate",
  close: "/v1/media/sfu/close",
} as const;
/** Participant requests name their room here (base64url of the 16-byte room id) beside the seat capability as a bearer header. */
export const MEDIA_SFU_ROOM_HEADER = "om-sfu-room";
export const MEDIA_SFU_MAX_SEATS = 64;
export const MEDIA_SFU_MAX_ROOM_SECONDS = 12 * 3600;
export const MEDIA_SFU_MAX_SDP_BYTES = 16384;

export type MediaKind = 1 | 2; // 1 audio, 2 video
export type MediaLayer = 1 | 2; // video only: 1 the 360p layer, 2 the 720p layer
export interface TrackId { readonly index: number; readonly serial: number }
export interface SfuRoomRequest { readonly id: Uint8Array; readonly seats: number }
export interface SfuRoom { readonly roomId: Uint8Array; readonly capabilities: readonly Uint8Array[]; readonly expiresAt: number }
export interface SfuRevoke { readonly roomId: Uint8Array; readonly indexes: readonly number[] }
export interface SfuAdd { readonly roomId: Uint8Array; readonly count: number }
export interface SfuAdded { readonly firstIndex: number; readonly capabilities: readonly Uint8Array[] }
export interface SfuPublish { readonly mid: string; readonly kind: MediaKind }
export interface SfuSession { readonly offer: string; readonly publish: readonly SfuPublish[] }
export interface SfuPublished { readonly mid: string; readonly track: TrackId }
export interface SfuSessionReply { readonly answer: string; readonly published: readonly SfuPublished[] }
export interface SfuTrack { readonly track: TrackId; readonly kind: MediaKind }
export interface SfuPullItem { readonly track: TrackId; readonly layer?: MediaLayer }
export interface SfuPulled { readonly track: TrackId; readonly mid: string }
export interface SfuPullReply { readonly pulled: readonly SfuPulled[]; readonly offer?: string }

const utf8 = new TextEncoder();
const bad = (why: string): never => { throw new CborError(why); };
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

function open(bytes: Uint8Array): Obj {
  const body = new Obj(decode(bytes));
  if (body.uint(0) !== API_MAJOR) bad("unsupported media version");
  return body;
}

function list(v: CborValue | undefined, min: number, max: number, what: string): readonly CborValue[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) bad(`${what}: expected ${String(min)}..${String(max)} items`);
  return v as readonly CborValue[];
}

function uintIn(v: CborValue | undefined, min: number, max: number, what: string): number {
  if (typeof v !== "number" || v < min || v > max) bad(`${what}: expected ${String(min)}..${String(max)}`);
  return v as number;
}

function sdp(v: string): string {
  const n = utf8.encode(v).length;
  if (n < 1 || n > MEDIA_SFU_MAX_SDP_BYTES) bad("sdp: bad size");
  return v;
}

function mid(v: CborValue | undefined): string {
  if (typeof v !== "string" || !/^[!-~]{1,16}$/.test(v)) bad("mid: expected 1..16 visible ASCII characters");
  return v as string;
}

const kind = (v: CborValue | undefined): MediaKind => uintIn(v, 1, 2, "kind") as MediaKind;
const capability = (v: CborValue | undefined): Uint8Array =>
  v instanceof Uint8Array && v.length === 32 ? v : bad("capability: expected 32 bytes");

function trackId(v: CborValue | undefined): TrackId {
  const t = new Obj(v ?? null);
  const index = uintIn(t.uint(0), 0, 63, "index");
  const serial = uintIn(t.uint(1), 0, 0xffff, "serial");
  t.done();
  return { index, serial };
}
const trackKey = (t: TrackId): number => t.index * 0x10000 + t.serial;
const trackCbor = (t: TrackId): CborValue => map([[0, t.index], [1, t.serial]]);

function unique<T>(items: readonly T[], key: (x: T) => string | number, what: string): void {
  if (new Set(items.map(key)).size !== items.length) bad(`${what}: repeated`);
}

function expiry(at: number, nowSeconds: number): number {
  if (!Number.isSafeInteger(at) || at <= nowSeconds || at > nowSeconds + MEDIA_SFU_MAX_ROOM_SECONDS) bad("expires_at out of range");
  return at;
}

function capList(v: CborValue | undefined, min: number, max: number): Uint8Array[] {
  const caps = list(v, min, max, "capabilities").map(capability);
  unique(caps, hex, "capability");
  return caps;
}

const enc = (pairs: readonly (readonly [number, CborValue | undefined])[]): Uint8Array => encode(map([[0, API_MAJOR], ...pairs]));
const check = (decoder: (b: Uint8Array) => unknown, bytes: Uint8Array): Uint8Array => { decoder(bytes); return bytes; };

// ---- owner ----

export function decodeSfuRoomRequest(bytes: Uint8Array): SfuRoomRequest {
  const b = open(bytes);
  const r = { id: b.bytes(1, 16, 16), seats: uintIn(b.raw(2), 2, MEDIA_SFU_MAX_SEATS, "seats") };
  b.done();
  return r;
}
export const encodeSfuRoomRequest = (r: SfuRoomRequest): Uint8Array => check(decodeSfuRoomRequest, enc([[1, r.id], [2, r.seats]]));

export function decodeSfuRoom(bytes: Uint8Array, nowSeconds: number): SfuRoom {
  const b = open(bytes);
  const r = { roomId: b.bytes(1, 16, 16), capabilities: capList(b.raw(2), 2, MEDIA_SFU_MAX_SEATS), expiresAt: expiry(b.uint(3), nowSeconds) };
  b.done();
  return r;
}
export const encodeSfuRoom = (r: SfuRoom, nowSeconds: number): Uint8Array =>
  check((x) => decodeSfuRoom(x, nowSeconds), enc([[1, r.roomId], [2, [...r.capabilities]], [3, r.expiresAt]]));

export function decodeSfuRevoke(bytes: Uint8Array): SfuRevoke {
  const b = open(bytes);
  const roomId = b.bytes(1, 16, 16);
  const indexes = list(b.raw(2), 1, MEDIA_SFU_MAX_SEATS, "indexes").map((x) => uintIn(x, 0, 63, "index"));
  b.done();
  for (let i = 1; i < indexes.length; i++) if ((indexes[i] ?? 0) <= (indexes[i - 1] ?? 0)) bad("indexes: not ascending");
  return { roomId, indexes };
}
export const encodeSfuRevoke = (r: SfuRevoke): Uint8Array => check(decodeSfuRevoke, enc([[1, r.roomId], [2, [...r.indexes]]]));

export function decodeSfuAdd(bytes: Uint8Array): SfuAdd {
  const b = open(bytes);
  const r = { roomId: b.bytes(1, 16, 16), count: uintIn(b.raw(2), 1, MEDIA_SFU_MAX_SEATS - 2, "count") };
  b.done();
  return r;
}
export const encodeSfuAdd = (r: SfuAdd): Uint8Array => check(decodeSfuAdd, enc([[1, r.roomId], [2, r.count]]));

export function decodeSfuAdded(bytes: Uint8Array): SfuAdded {
  const b = open(bytes);
  const firstIndex = uintIn(b.raw(1), 0, 63, "first index");
  const capabilities = capList(b.raw(2), 1, MEDIA_SFU_MAX_SEATS - 2);
  b.done();
  // Index 0 is the host's and is never added; the room never passes 64 seats.
  if (firstIndex < 1 || firstIndex + capabilities.length > MEDIA_SFU_MAX_SEATS) bad("added seats out of range");
  return { firstIndex, capabilities };
}
export const encodeSfuAdded = (r: SfuAdded): Uint8Array => check(decodeSfuAdded, enc([[1, r.firstIndex], [2, [...r.capabilities]]]));

export function decodeSfuRoomRef(bytes: Uint8Array): Uint8Array {
  const b = open(bytes);
  const roomId = b.bytes(1, 16, 16);
  b.done();
  return roomId;
}
export const encodeSfuRoomRef = (roomId: Uint8Array): Uint8Array => check(decodeSfuRoomRef, enc([[1, roomId]]));

export function decodeSfuExpiry(bytes: Uint8Array, nowSeconds: number): number {
  const b = open(bytes);
  const at = expiry(b.uint(1), nowSeconds);
  b.done();
  return at;
}
export const encodeSfuExpiry = (at: number, nowSeconds: number): Uint8Array => check((x) => decodeSfuExpiry(x, nowSeconds), enc([[1, at]]));

// ---- participant ----

export function decodeSfuSession(bytes: Uint8Array): SfuSession {
  const b = open(bytes);
  const offer = sdp(b.text(1, 1, MEDIA_SFU_MAX_SDP_BYTES));
  const publish = list(b.raw(2), 0, 8, "publish").map((x) => {
    const p = new Obj(x);
    const r = { mid: mid(p.raw(0)), kind: kind(p.raw(1)) };
    p.done();
    return r;
  });
  b.done();
  unique(publish, (p) => p.mid, "mid");
  return { offer, publish };
}
export const encodeSfuSession = (r: SfuSession): Uint8Array =>
  check(decodeSfuSession, enc([[1, r.offer], [2, r.publish.map((p) => map([[0, p.mid], [1, p.kind]]))]]));

export function decodeSfuSessionReply(bytes: Uint8Array): SfuSessionReply {
  const b = open(bytes);
  const answer = sdp(b.text(1, 1, MEDIA_SFU_MAX_SDP_BYTES));
  const published = list(b.raw(2), 0, 8, "published").map((x) => {
    const p = new Obj(x);
    const r = { mid: mid(p.raw(0)), track: trackId(p.raw(1)) };
    p.done();
    return r;
  });
  b.done();
  unique(published, (p) => p.mid, "mid");
  unique(published, (p) => trackKey(p.track), "track");
  // A session publishes only as its own seat.
  if (published.some((p) => p.track.index !== published[0]?.track.index)) bad("published tracks of more than one index");
  return { answer, published };
}
export const encodeSfuSessionReply = (r: SfuSessionReply): Uint8Array =>
  check(decodeSfuSessionReply, enc([[1, r.answer], [2, r.published.map((p) => map([[0, p.mid], [1, trackCbor(p.track)]]))]]));

export function decodeSfuTracks(bytes: Uint8Array): SfuTrack[] {
  const b = open(bytes);
  const tracks = list(b.raw(1), 0, 512, "tracks").map((x) => {
    const t = new Obj(x);
    const r = { track: trackId(t.raw(0)), kind: kind(t.raw(1)) };
    t.done();
    return r;
  });
  b.done();
  unique(tracks, (t) => trackKey(t.track), "track");
  return tracks;
}
export const encodeSfuTracks = (tracks: readonly SfuTrack[]): Uint8Array =>
  check(decodeSfuTracks, enc([[1, tracks.map((t) => map([[0, trackCbor(t.track)], [1, t.kind]]))]]));

export function decodeSfuPull(bytes: Uint8Array): SfuPullItem[] {
  const b = open(bytes);
  const items = list(b.raw(1), 1, 16, "pull").map((x): SfuPullItem => {
    const p = new Obj(x);
    const track = trackId(p.raw(0));
    const layer = p.has(1) ? uintIn(p.raw(1), 1, 2, "layer") as MediaLayer : undefined;
    p.done();
    return layer === undefined ? { track } : { track, layer };
  });
  b.done();
  unique(items, (p) => trackKey(p.track), "track");
  return items;
}
export const encodeSfuPull = (items: readonly SfuPullItem[]): Uint8Array =>
  check(decodeSfuPull, enc([[1, items.map((p) => map([[0, trackCbor(p.track)], [1, p.layer]]))]]));

/** The Home's check of a pull against the room's tracks: video names a layer, audio does not. */
export function pullMatchesKind(item: SfuPullItem, kindOfTrack: MediaKind): boolean {
  return kindOfTrack === 2 ? item.layer !== undefined : item.layer === undefined;
}

export function decodeSfuPullReply(bytes: Uint8Array): SfuPullReply {
  const b = open(bytes);
  const pulled = list(b.raw(1), 1, 16, "pulled").map((x) => {
    const p = new Obj(x);
    const r = { track: trackId(p.raw(0)), mid: mid(p.raw(1)) };
    p.done();
    return r;
  });
  const offer = b.has(2) ? sdp(b.text(2, 1, MEDIA_SFU_MAX_SDP_BYTES)) : undefined;
  b.done();
  unique(pulled, (p) => p.mid, "mid");
  unique(pulled, (p) => trackKey(p.track), "track");
  return offer === undefined ? { pulled } : { pulled, offer };
}
export const encodeSfuPullReply = (r: SfuPullReply): Uint8Array =>
  check(decodeSfuPullReply, enc([[1, r.pulled.map((p) => map([[0, trackCbor(p.track)], [1, p.mid]]))], [2, r.offer]]));

export function decodeSfuRenegotiate(bytes: Uint8Array): string {
  const b = open(bytes);
  const answer = sdp(b.text(1, 1, MEDIA_SFU_MAX_SDP_BYTES));
  b.done();
  return answer;
}
export const encodeSfuRenegotiate = (answer: string): Uint8Array => check(decodeSfuRenegotiate, enc([[1, answer]]));

export function decodeSfuClose(bytes: Uint8Array): string[] {
  const b = open(bytes);
  const mids = list(b.raw(1), 1, 16, "mids").map(mid);
  b.done();
  unique(mids, (m) => m, "mid");
  return mids;
}
export const encodeSfuClose = (mids: readonly string[]): Uint8Array => check(decodeSfuClose, enc([[1, [...mids]]]));

export function decodeSfuOk(bytes: Uint8Array): void {
  open(bytes).done();
}
export const encodeSfuOk = (): Uint8Array => check(decodeSfuOk, enc([]));
