// SPDX-License-Identifier: AGPL-3.0-or-later
// om.media.sfu.v1 (ADR-0305) against a local stand-in for the Cloudflare Realtime HTTPS API. No Cloudflare account, app or key
// is involved: the stand-in checks the Home's requests the way the documented API would and records what it was asked.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MEDIA_SFU_PATHS, MEDIA_SFU_ROOM_HEADER, admissionHash, decodeHomeError, decodeSfuAdded, decodeSfuPullReply, decodeSfuRoom,
  decodeSfuSessionReply, decodeSfuTracks, encodeSfuAdd, encodeSfuClose, encodeSfuPull, encodeSfuRenegotiate, encodeSfuRevoke,
  encodeSfuRoomRef, encodeSfuRoomRequest, encodeSfuSession, toBase64Url, type SfuPullItem,
} from "@om/home-wire";
import { startHome, type Home } from "./harness";
import { asBody, rand } from "./kit";
import { APP, StandIn, TOKEN } from "./realtime-standin";

const BASE = "https://realtime.test/v1";

const owner = rand(32);
const vars = async (extra: Record<string, string> = {}) => ({
  OM_ADMISSION: await admissionHash(owner), OM_PROFILE: "personal",
  OM_REALTIME_API_BASE: BASE, OM_REALTIME_APP_ID: APP, OM_REALTIME_APP_TOKEN: TOKEN, ...extra,
});

const ownerPost = (home: Home, path: string, body: Uint8Array, admit = true) => home.fetch(path, {
  method: "POST", body: asBody(body), headers: { "content-type": "application/cbor", ...(admit ? { "om-admission": toBase64Url(owner) } : {}) },
});
const seatCall = (home: Home, roomId: Uint8Array, cap: Uint8Array, path: string, method: string, body?: Uint8Array) => home.fetch(path, {
  method, ...(body ? { body: asBody(body) } : {}),
  headers: { "content-type": "application/cbor", authorization: `Bearer ${toBase64Url(cap)}`, [MEDIA_SFU_ROOM_HEADER]: toBase64Url(roomId) },
});
const bytes = async (r: Response): Promise<Uint8Array> => new Uint8Array(await r.arrayBuffer());
const errorName = async (r: Response): Promise<string> => decodeHomeError(await bytes(r)).name;
const now = (): number => Math.floor(Date.now() / 1000);

describe("group-call forwarding (om.media.sfu.v1)", () => {
  const standIn = new StandIn(BASE);
  let home: Home;
  let off: Home;
  let small: Home;

  beforeAll(async () => {
    home = await startHome({ vars: await vars(), realtime: standIn.fetch });
    off = await startHome({ vars: { OM_ADMISSION: await admissionHash(owner), OM_PROFILE: "personal" } });
    small = await startHome({ vars: await vars({ OM_MEDIA_BUDGET_GB: "0.01" }), realtime: new StandIn(BASE).fetch });
  }, 120_000);
  afterAll(async () => { await Promise.all([home, off, small].filter(Boolean).map((h) => h.dispose())); });

  const makeRoom = async (h: Home, seats: number) => {
    const r = await ownerPost(h, MEDIA_SFU_PATHS.rooms, encodeSfuRoomRequest({ id: rand(16), seats }));
    expect(r.status).toBe(200);
    return decodeSfuRoom(await bytes(r), now());
  };

  it("is advertised only when a forwarder is configured, and is otherwise not found", async () => {
    const offCaps = await (await off.fetch("/.well-known/om-provider-capabilities")).json() as { features: string[] };
    expect(offCaps.features).not.toContain("om.media.sfu.v1");
    expect((await ownerPost(off, MEDIA_SFU_PATHS.rooms, encodeSfuRoomRequest({ id: rand(16), seats: 2 }))).status).toBe(404);
    const onCaps = await (await home.fetch("/.well-known/om-provider-capabilities")).json() as { features: string[] };
    expect(onCaps.features).toContain("om.media.sfu.v1");
  });

  it("lets only the owner make a room, shows its capabilities once and names seats by index", async () => {
    const id = rand(16);
    expect((await ownerPost(home, MEDIA_SFU_PATHS.rooms, encodeSfuRoomRequest({ id, seats: 3 }), false)).status).toBe(401);
    const first = await ownerPost(home, MEDIA_SFU_PATHS.rooms, encodeSfuRoomRequest({ id, seats: 3 }));
    const room = decodeSfuRoom(await bytes(first), now());
    expect(room.capabilities).toHaveLength(3);
    expect(room.expiresAt).toBeGreaterThan(now() + 11 * 3600);
    const again = await ownerPost(home, MEDIA_SFU_PATHS.rooms, encodeSfuRoomRequest({ id, seats: 3 }));
    expect(await errorName(again)).toBe("spent_token");
  });

  it("publishes, lists, pulls by layer, renegotiates, closes, revokes and deletes", async () => {
    const room = await makeRoom(home, 3);
    const [host, guest, third] = room.capabilities as [Uint8Array, Uint8Array, Uint8Array];
    const call = (cap: Uint8Array, path: string, method: string, body?: Uint8Array) => seatCall(home, room.roomId, cap, path, method, body);

    expect((await seatCall(home, room.roomId, rand(32), MEDIA_SFU_PATHS.tracks, "GET")).status).toBe(401);
    expect((await home.fetch(MEDIA_SFU_PATHS.tracks, { headers: { authorization: `Bearer ${toBase64Url(host)}` } })).status).toBe(401);

    const pub = decodeSfuSessionReply(await bytes(await call(host, MEDIA_SFU_PATHS.session, "POST",
      encodeSfuSession({ offer: "offer-host", publish: [{ mid: "0", kind: 1 }, { mid: "1", kind: 2 }] }))));
    expect(pub.answer).toBe("answer-tracks");
    expect(pub.published.map((p) => p.track.index)).toEqual([0, 0]);
    // The forwarder sees only the Home's own names, index and serial.
    expect([...(standIn.sessions.get("s0")?.local.values() ?? [])]).toEqual(["0-0", "0-1"]);

    const listen = decodeSfuSessionReply(await bytes(await call(guest, MEDIA_SFU_PATHS.session, "POST", encodeSfuSession({ offer: "offer-guest", publish: [] }))));
    expect(listen.published).toEqual([]);
    const tracks = decodeSfuTracks(await bytes(await call(guest, MEDIA_SFU_PATHS.tracks, "GET")));
    expect(tracks).toEqual([{ track: { index: 0, serial: 0 }, kind: 1 }, { track: { index: 0, serial: 1 }, kind: 2 }]);

    const audio = pub.published[0]?.track ?? { index: 0, serial: 0 }, video = pub.published[1]?.track ?? { index: 0, serial: 1 };
    const pull = (cap: Uint8Array, items: SfuPullItem[]) => call(cap, MEDIA_SFU_PATHS.pull, "POST", encodeSfuPull(items));
    expect(await errorName(await pull(guest, [{ track: audio, layer: 1 }]))).toBe("invalid_request"); // audio has no layer
    expect(await errorName(await pull(guest, [{ track: video }]))).toBe("invalid_request"); // video names one
    expect(await errorName(await pull(host, [{ track: audio }]))).toBe("invalid_request"); // not one's own track
    expect(await errorName(await pull(guest, [{ track: { index: 2, serial: 9 } }]))).toBe("not_found");

    const pulled = decodeSfuPullReply(await bytes(await pull(guest, [{ track: audio }, { track: video, layer: 1 }])));
    expect(pulled.offer).toBe("offer-pull");
    const guestSession = standIn.sessions.get("s1");
    const videoMid = pulled.pulled[1]?.mid ?? "";
    expect(guestSession?.pulled.get(videoMid)).toEqual({ session: "s0", name: "0-1", rid: "l" });
    expect((await call(guest, MEDIA_SFU_PATHS.renegotiate, "PUT", encodeSfuRenegotiate("answer-guest"))).status).toBe(200);

    // Pulling the same track again only changes its layer.
    const again = decodeSfuPullReply(await bytes(await pull(guest, [{ track: video, layer: 2 }])));
    expect(again.pulled[0]?.mid).toBe(videoMid);
    expect(again.offer).toBeUndefined();
    expect(guestSession?.pulled.get(videoMid)?.rid).toBe("h");

    // The host closes its video: the guest's pull of it closes too.
    expect((await call(host, MEDIA_SFU_PATHS.close, "PUT", encodeSfuClose(["1"]))).status).toBe(200);
    expect(guestSession?.pulled.has(videoMid)).toBe(false);
    expect(decodeSfuTracks(await bytes(await call(third, MEDIA_SFU_PATHS.tracks, "GET")))).toEqual([{ track: audio, kind: 1 }]);

    // Seats can be added; a revoked seat's capability stops working and its pulls close.
    const added = decodeSfuAdded(await bytes(await ownerPost(home, MEDIA_SFU_PATHS.add, encodeSfuAdd({ roomId: room.roomId, count: 2 }))));
    expect(added.firstIndex).toBe(3);
    expect(added.capabilities).toHaveLength(2);
    expect((await ownerPost(home, MEDIA_SFU_PATHS.revoke, encodeSfuRevoke({ roomId: room.roomId, indexes: [1] }))).status).toBe(200);
    expect(guestSession?.pulled.size).toBe(0);
    expect((await call(guest, MEDIA_SFU_PATHS.tracks, "GET")).status).toBe(401);

    // Deleting the room ends every seat.
    expect((await ownerPost(home, MEDIA_SFU_PATHS.delete, encodeSfuRoomRef(room.roomId))).status).toBe(200);
    expect(standIn.sessions.get("s0")?.local.size).toBe(0);
    expect((await call(host, MEDIA_SFU_PATHS.tracks, "GET")).status).toBe(401);
  });

  it("charges each pull at its layer's ceiling and refuses pulls past the month's budget", async () => {
    // Budget 0.01 GB = 10,000,000 bytes: audio 300,000 + one 360p video 5,250,000 fit; a second 360p video does not.
    const room = await makeRoom(small, 3);
    const [host, a, b] = room.capabilities as [Uint8Array, Uint8Array, Uint8Array];
    const call = (cap: Uint8Array, path: string, method: string, body?: Uint8Array) => seatCall(small, room.roomId, cap, path, method, body);
    const pub = decodeSfuSessionReply(await bytes(await call(host, MEDIA_SFU_PATHS.session, "POST",
      encodeSfuSession({ offer: "o", publish: [{ mid: "0", kind: 1 }, { mid: "1", kind: 2 }] }))));
    const [audio, video] = pub.published.map((p) => p.track) as [{ index: number; serial: number }, { index: number; serial: number }];
    for (const cap of [a, b]) await call(cap, MEDIA_SFU_PATHS.session, "POST", encodeSfuSession({ offer: "o", publish: [] }));
    expect((await call(a, MEDIA_SFU_PATHS.pull, "POST", encodeSfuPull([{ track: audio }, { track: video, layer: 1 }]))).status).toBe(200);
    const refused = await call(b, MEDIA_SFU_PATHS.pull, "POST", encodeSfuPull([{ track: video, layer: 1 }]));
    expect(refused.status).toBe(429);
    expect(await errorName(refused)).toBe("quota");
    // Asking again for a layer already paid for is not a new charge; a switch to 720p pays the rest of the minute at the
    // dearer ceiling now (call review C-4), which this budget no longer covers.
    expect((await call(a, MEDIA_SFU_PATHS.pull, "POST", encodeSfuPull([{ track: video, layer: 1 }]))).status).toBe(200);
    const dearer = await call(a, MEDIA_SFU_PATHS.pull, "POST", encodeSfuPull([{ track: video, layer: 2 }]));
    expect(dearer.status).toBe(429);
    expect(await errorName(dearer)).toBe("quota");
  });
});
