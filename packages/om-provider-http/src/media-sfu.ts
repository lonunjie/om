// SPDX-License-Identifier: MPL-2.0
// A participant's side of a forwarded group call, om.media.sfu.v1 (ADR-0305 rule 2): publish, list, pull, renegotiate and
// close through the host's Home with this device's seat capability. The capability travels only as the bearer header and
// the room id only in the `om-sfu-room` header; neither is ever in a URL. Core hands over a grant only from a host who is an
// accepted contact (ADR-0305 "Whose forwarder"); this client also refuses a Home whose address names this computer or a
// private network, so a grant can never make the browser probe the local network (call review C-2, second guard).
import {
  MEDIA_SFU_PATHS, MEDIA_SFU_ROOM_HEADER, decodeSfuAdded, decodeSfuExpiry, decodeSfuOk, decodeSfuPullReply, decodeSfuRoom,
  decodeSfuSessionReply, decodeSfuTracks, encodeSfuAdd, encodeSfuClose, encodeSfuPull, encodeSfuRenegotiate, encodeSfuRevoke,
  encodeSfuRoomRef, encodeSfuRoomRequest, encodeSfuSession, toBase64Url,
  type SfuPullItem, type SfuPullReply, type SfuPublish, type SfuSessionReply, type SfuTrack,
} from "@om/home-wire";
import { exchange, type HttpOptions } from "./http";

/** Why a step failed: `quota` when the host's media allowance is spent (ADR-0305 rule 8), `gone` when the seat or room ended. */
export type SfuFailure = "quota" | "gone" | "failed";

export class SfuError extends Error {
  readonly reason: SfuFailure;
  constructor(reason: SfuFailure) {
    super(`Forwarding ${reason}`);
    this.name = "SfuError";
    this.reason = reason;
  }
}

export interface SfuParticipantClient {
  session(offer: string, publish: readonly SfuPublish[]): Promise<SfuSessionReply>;
  tracks(): Promise<SfuTrack[]>;
  pull(items: readonly SfuPullItem[]): Promise<SfuPullReply>;
  renegotiate(answer: string): Promise<void>;
  close(mids: readonly string[]): Promise<void>;
}

const MAX_REPLY_BYTES = 32_768;

/**
 * True when an origin names this computer or a private, shared or link-local network: `localhost`, `.local`, `.internal`,
 * `.home.arpa`, or an IP literal in such a range. Names that only resolve to such an address are not caught here; Core's
 * contact rule is the first guard.
 */
export function isPrivateOrigin(origin: string): boolean {
  let host: string;
  try { host = new URL(origin).hostname.toLowerCase(); } catch { return true; }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host === "localhost" || /\.(localhost|local|internal|home\.arpa|lan)$/.test(host)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.startsWith("[")) {
    const v6 = host.slice(1, -1);
    return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("::ffff:");
  }
  return false;
}

/** A client for one seat, or `undefined` when the Home's address is not an https origin on the public internet. */
export function createSfuParticipantClient(home: string, roomId: Uint8Array, capability: Uint8Array, http: HttpOptions): SfuParticipantClient | undefined {
  let base: URL;
  try { base = new URL(home); } catch { return undefined; }
  if (base.protocol !== "https:" || base.origin !== home || isPrivateOrigin(home)) return undefined;
  // The client keeps its own copy; the caller clears the one Core handed over.
  const bearer = capability.slice();
  const room = toBase64Url(roomId);
  const http2: HttpOptions = { fetch: http.fetch, timeoutMs: http.timeoutMs }; // never the admission secret
  const call = async <T>(method: "GET" | "POST" | "PUT", path: string, body: Uint8Array | undefined, decode: (bytes: Uint8Array) => T): Promise<T> => {
    const r = await exchange(http2, `${home}${path}`, {
      method, bearer, maxReplyBytes: MAX_REPLY_BYTES, headers: { [MEDIA_SFU_ROOM_HEADER]: room },
      ...(body === undefined ? {} : { body }),
    });
    if (r.kind === "home") {
      const name = r.error.name;
      throw new SfuError(name === "quota" ? "quota" : name === "unauthorized" || name === "not_found" ? "gone" : "failed");
    }
    if (r.kind !== "ok") throw new SfuError("failed");
    try { return decode(r.body); } catch { throw new SfuError("failed"); }
  };
  return {
    session: (offer, publish) => call("POST", MEDIA_SFU_PATHS.session, encodeSfuSession({ offer, publish }), decodeSfuSessionReply),
    tracks: () => call("GET", MEDIA_SFU_PATHS.tracks, undefined, decodeSfuTracks),
    pull: (items) => call("POST", MEDIA_SFU_PATHS.pull, encodeSfuPull(items), decodeSfuPullReply),
    renegotiate: (answer) => call("PUT", MEDIA_SFU_PATHS.renegotiate, encodeSfuRenegotiate(answer), decodeSfuOk),
    close: (mids) => call("PUT", MEDIA_SFU_PATHS.close, encodeSfuClose(mids), decodeSfuOk),
  };
}

/** The host's own forwarding room at its own Home (ADR-0305 rule 1): created, grown, revoked, renewed and deleted with owner admission. */
export interface SfuOwnerRoom { readonly roomId: Uint8Array; readonly capabilities: readonly Uint8Array[]; readonly expiresAt: number }

export interface SfuOwnerClient {
  /** The Home's https origin, as a grant names it. */
  readonly home: string;
  create(seats: number): Promise<SfuOwnerRoom>;
  add(roomId: Uint8Array, count: number): Promise<{ readonly firstIndex: number; readonly capabilities: readonly Uint8Array[] }>;
  revoke(roomId: Uint8Array, indexes: readonly number[]): Promise<void>;
  renew(roomId: Uint8Array): Promise<number>;
  remove(roomId: Uint8Array): Promise<void>;
}

/**
 * The owner's side of om.media.sfu.v1, or `undefined` without this Home's admission secret or on a Home this device's peers
 * could not use (not an https origin on the public internet). The admission secret goes only on the rooms paths.
 */
export function createSfuOwnerClient(home: string, http: HttpOptions): SfuOwnerClient | undefined {
  let base: URL;
  try { base = new URL(home); } catch { return undefined; }
  if (http.admission === undefined || base.protocol !== "https:" || base.origin !== home || isPrivateOrigin(home)) return undefined;
  const now = (): number => Math.floor(Date.now() / 1000);
  const call = async <T>(path: string, body: Uint8Array, decode: (bytes: Uint8Array) => T): Promise<T> => {
    const r = await exchange(http, `${home}${path}`, { method: "POST", body, maxReplyBytes: MAX_REPLY_BYTES });
    if (r.kind === "home") {
      const name = r.error.name;
      throw new SfuError(name === "quota" ? "quota" : name === "unauthorized" || name === "not_found" ? "gone" : "failed");
    }
    if (r.kind !== "ok") throw new SfuError("failed");
    try { return decode(r.body); } catch { throw new SfuError("failed"); }
  };
  return {
    home,
    // A fresh request id per room: the Home derives the room id from it, so a room is never made twice.
    create: (seats) => call(MEDIA_SFU_PATHS.rooms, encodeSfuRoomRequest({ id: crypto.getRandomValues(new Uint8Array(16)), seats }), (b) => decodeSfuRoom(b, now())),
    add: (roomId, count) => call(MEDIA_SFU_PATHS.add, encodeSfuAdd({ roomId, count }), decodeSfuAdded),
    revoke: (roomId, indexes) => call(MEDIA_SFU_PATHS.revoke, encodeSfuRevoke({ roomId, indexes: [...indexes].sort((a, b) => a - b) }), decodeSfuOk),
    renew: (roomId) => call(MEDIA_SFU_PATHS.renew, encodeSfuRoomRef(roomId), (b) => decodeSfuExpiry(b, now())),
    remove: (roomId) => call(MEDIA_SFU_PATHS.delete, encodeSfuRoomRef(roomId), decodeSfuOk),
  };
}
