// SPDX-License-Identifier: MPL-2.0
// om.media.sfu.v1 (ADR-0305): the codec gives every frozen vector its verdict and re-encodes every accepted body byte
// for byte. The vectors come from an independent Python generator (verification/prototypes/media-sfu-wire), and two
// CDDL tools agree with spec/cddl/media-sfu.cddl on them.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FEATURES, MEDIA_SFU_FEATURE, MEDIA_SFU_PATHS, pullMatchesKind,
  decodeSfuAdd, decodeSfuAdded, decodeSfuClose, decodeSfuExpiry, decodeSfuOk, decodeSfuPull, decodeSfuPullReply,
  decodeSfuRenegotiate, decodeSfuRevoke, decodeSfuRoom, decodeSfuRoomRef, decodeSfuRoomRequest, decodeSfuSession,
  decodeSfuSessionReply, decodeSfuTracks,
  encodeSfuAdd, encodeSfuAdded, encodeSfuClose, encodeSfuExpiry, encodeSfuOk, encodeSfuPull, encodeSfuPullReply,
  encodeSfuRenegotiate, encodeSfuRevoke, encodeSfuRoom, encodeSfuRoomRef, encodeSfuRoomRequest, encodeSfuSession,
  encodeSfuSessionReply, encodeSfuTracks,
} from "./index";

interface Vector { readonly id: string; readonly root: string; readonly hex: string; readonly codec: "accept" | "reject" }
const doc = JSON.parse(readFileSync(new URL("../../../verification/vectors/media-sfu-vectors.json", import.meta.url), "utf8")) as {
  readonly now: number; readonly vectors: readonly Vector[];
};
const now = doc.now;
const fromHex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

// Each root: decode, then encode the decoded value again.
const ROUNDTRIP: Record<string, (b: Uint8Array) => Uint8Array> = {
  "media-sfu-room-request": (b) => encodeSfuRoomRequest(decodeSfuRoomRequest(b)),
  "media-sfu-room": (b) => encodeSfuRoom(decodeSfuRoom(b, now), now),
  "media-sfu-revoke": (b) => encodeSfuRevoke(decodeSfuRevoke(b)),
  "media-sfu-add": (b) => encodeSfuAdd(decodeSfuAdd(b)),
  "media-sfu-added": (b) => encodeSfuAdded(decodeSfuAdded(b)),
  "media-sfu-room-ref": (b) => encodeSfuRoomRef(decodeSfuRoomRef(b)),
  "media-sfu-expiry": (b) => encodeSfuExpiry(decodeSfuExpiry(b, now), now),
  "media-sfu-session": (b) => encodeSfuSession(decodeSfuSession(b)),
  "media-sfu-session-reply": (b) => encodeSfuSessionReply(decodeSfuSessionReply(b)),
  "media-sfu-tracks": (b) => encodeSfuTracks(decodeSfuTracks(b)),
  "media-sfu-pull": (b) => encodeSfuPull(decodeSfuPull(b)),
  "media-sfu-pull-reply": (b) => encodeSfuPullReply(decodeSfuPullReply(b)),
  "media-sfu-renegotiate": (b) => encodeSfuRenegotiate(decodeSfuRenegotiate(b)),
  "media-sfu-close": (b) => encodeSfuClose(decodeSfuClose(b)),
  "media-sfu-ok": (b) => { decodeSfuOk(b); return encodeSfuOk(); },
};

describe("om.media.sfu.v1", () => {
  it("is an advertised optional feature with fixed paths", () => {
    expect(MEDIA_SFU_FEATURE).toBe("om.media.sfu.v1");
    expect(Object.values(FEATURES)).toContain(MEDIA_SFU_FEATURE);
    for (const p of Object.values(MEDIA_SFU_PATHS)) expect(p.startsWith("/v1/media/sfu/")).toBe(true);
  });

  it("covers every CDDL root with accepted and refused vectors", () => {
    expect(new Set(doc.vectors.map((v) => v.root))).toEqual(new Set(Object.keys(ROUNDTRIP)));
    for (const root of Object.keys(ROUNDTRIP)) expect(doc.vectors.some((v) => v.root === root && v.codec === "accept"), root).toBe(true);
  });

  for (const v of doc.vectors) {
    it(`${v.codec}s ${v.id}`, () => {
      const run = ROUNDTRIP[v.root];
      if (run === undefined) throw new Error(`no codec for ${v.root}`);
      const bytes = fromHex(v.hex);
      if (v.codec === "accept") expect(toHex(run(bytes))).toBe(v.hex);
      else expect(() => run(bytes)).toThrow();
    });
  }

  it("pulls video with a layer and audio without one", () => {
    const track = { index: 1, serial: 0 };
    expect(pullMatchesKind({ track, layer: 1 }, 2)).toBe(true);
    expect(pullMatchesKind({ track }, 2)).toBe(false);
    expect(pullMatchesKind({ track }, 1)).toBe(true);
    expect(pullMatchesKind({ track, layer: 2 }, 1)).toBe(false);
  });

  it("refuses to encode what it would not decode", () => {
    expect(() => encodeSfuRevoke({ roomId: new Uint8Array(16), indexes: [3, 1] })).toThrow();
    expect(() => encodeSfuRoom({ roomId: new Uint8Array(16), capabilities: [new Uint8Array(32), new Uint8Array(32)], expiresAt: now + 60 }, now)).toThrow();
  });
});
