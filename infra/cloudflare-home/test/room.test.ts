// SPDX-License-Identifier: AGPL-3.0-or-later
// om.room.fanout.v1 (ADR-0332, ADR-0420, home-api.md section 10) against the real Worker bundle, through the provider client: one
// copy written, every device reads it or is pushed it; devices are registered and revoked by the registration capability; the bounds.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMISSION_HEADER, ROOM_ITEM_MAX_BYTES, ROOM_PAGE_MAX_BYTES, admissionHash, decodeDepositRequest, parseDeposit, roomBellPath, roomPath, toBase64Url, type RoomDeviceCaps, type RoomItem } from "@om/home-wire";
import { createHttpProvider, createMemorySecretStore, createRoomClient, openRoomSocket, parseProviderUrl, type RoomClient, type RoomResult } from "@om/provider-http";
import { providerFetch, startHome, type Home } from "./harness";
import { rand } from "./kit";

const owner = rand(32);
const adm = { [ADMISSION_HEADER]: toBase64Url(owner) };
const vars = async (extra: Record<string, string> = {}) => ({ OM_ADMISSION: await admissionHash(owner), ...extra });
const clientOf = (h: Home, admission?: Uint8Array): RoomClient => createRoomClient({ config: { baseUrl: h.url.replace(/\/+$/, "") }, fetch: providerFetch(h), ...(admission ? { admission } : {}) });
const value = <T>(r: RoomResult<T>): T => { if (!r.ok) throw new Error(JSON.stringify(r.failure)); return r.value; };
const nameOf = (r: RoomResult<unknown>): string => (r.ok ? "ok" : r.failure.kind === "home" ? r.failure.name : r.failure.kind);
const device = (): RoomDeviceCaps => ({ handle: rand(16), read: rand(32), write: rand(32) });

/** A socket on the group queue, collecting what it is sent. */
function listen(h: Home, room: Uint8Array, read: Uint8Array) {
  const items: RoomItem[] = [];
  let head: number | undefined;
  let closed: number | undefined;
  const socket = openRoomSocket({ base: h.url.replace(/\/+$/, ""), webSocket: (url, protocols) => new WebSocket(url, protocols), room, read, on: { ready: (n) => { head = n; }, item: (i) => { items.push(i); }, closed: (c) => { closed = c; } } });
  const until = async (test: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !test(); i++) await new Promise((r) => setTimeout(r, 25)); if (!test()) throw new Error("timed out"); };
  return { socket, items, head: () => head, closed: () => closed, until };
}

describe("group queue (om.room.fanout.v1)", () => {
  let home: Home;
  let admin: RoomClient;
  let member: RoomClient;
  beforeAll(async () => { home = await startHome({ vars: await vars() }); admin = clientOf(home, owner); member = clientOf(home); }, 120_000);
  afterAll(async () => { await home.dispose(); });

  it("is offered only with owner admission, and only the owner makes a queue", async () => {
    expect(await member.supported()).toBe("yes");
    const doc = (await (await home.fetch("/.well-known/om-provider-capabilities")).json()) as { limits: Record<string, unknown> };
    expect(doc.limits).toMatchObject({ max_rooms: 10, max_room_devices: 2000, room_retention_seconds: 7 * 86_400 });
    const room = rand(32);
    const reg = rand(32);
    expect(nameOf(await member.create(room, reg))).toBe("unauthorized");
    value(await admin.create(room, reg));
    value(await admin.create(room, reg)); // the same again
    expect(nameOf(await admin.create(room, rand(32)))).toBe("unauthorized");
    for (const off of [await vars({ OM_ROOMS: "0" }), {}]) {
      const h = await startHome({ vars: off });
      try {
        expect(await clientOf(h).supported()).toBe("no");
        expect(nameOf(await clientOf(h, owner).create(rand(32), rand(32)))).toBe("not_found");
      } finally { await h.dispose(); }
    }
  }, 120_000);

  it("one write is read by every device, once, in order, and a retry of it stores nothing", async () => {
    const room = rand(32);
    const reg = rand(32);
    value(await admin.create(room, reg));
    const [a, b, c] = [device(), device(), device()];
    value(await member.register(room, reg, [a, b, c]));
    const one = rand(300);
    const two = rand(5_000);
    expect(value(await member.append(room, a.write, one))).toBe(1);
    expect(value(await member.append(room, b.write, two))).toBe(2);
    expect(value(await member.append(room, a.write, one))).toBe(1);
    for (const d of [a, b, c]) {
      const page = value(await member.read(room, d.read, 0));
      expect(page).toMatchObject({ head: 2, floor: 1, more: false });
      expect(page.items.map((i) => i.seq)).toEqual([1, 2]);
      expect(page.items[1]?.bytes).toEqual(two);
    }
    expect(value(await member.read(room, c.read, 2)).items).toEqual([]);
    // A capability of one kind is not the other, and another queue's device is nobody here.
    expect(nameOf(await member.append(room, a.read, rand(10)))).toBe("unauthorized");
    expect(nameOf(await member.read(room, a.write, 0))).toBe("unauthorized");
    expect(nameOf(await member.read(rand(32), a.read, 0))).toBe("unauthorized");
    expect(nameOf(await member.register(room, a.read, [device()]))).toBe("unauthorized");
    expect(nameOf(await member.append(room, a.write, new Uint8Array(ROOM_ITEM_MAX_BYTES + 1)))).toBe("invalid_request"); // refused by the client
  });

  it("pages a long catch-up and holds a device to its read allowance", async () => {
    const room = rand(32);
    const reg = rand(32);
    value(await admin.create(room, reg));
    const d = device();
    value(await member.register(room, reg, [d]));
    const big = Array.from({ length: 10 }, () => rand(120_000));
    for (const item of big) value(await member.append(room, d.write, item));
    const first = value(await member.read(room, d.read, 0));
    expect(first.more).toBe(true);
    expect(first.items.reduce((n, i) => n + i.bytes.length, 0)).toBeLessThanOrEqual(ROOM_PAGE_MAX_BYTES);
    const rest = value(await member.read(room, d.read, first.items.at(-1)?.seq ?? 0));
    expect([...first.items, ...rest.items].map((i) => i.seq)).toEqual(big.map((_, i) => i + 1));
    let refused = "";
    for (let i = 0; i < 12 && refused === ""; i++) { const r = await member.read(room, d.read, 10); if (!r.ok) refused = nameOf(r); }
    expect(refused).toBe("rate_limited");
  });

  it("pushes each new item over a device's socket, and a revoked device is cut off", async () => {
    const room = rand(32);
    const reg = rand(32);
    value(await admin.create(room, reg));
    const [a, b] = [device(), device()];
    value(await member.register(room, reg, [a, b]));
    value(await member.append(room, a.write, rand(100)));
    const sa = listen(home, room, a.read);
    const sb = listen(home, room, b.read);
    await sa.until(() => sa.head() === 1);
    await sb.until(() => sb.head() === 1);
    const sent = rand(2_000);
    value(await member.append(room, a.write, sent));
    await sb.until(() => sb.items.length === 1);
    expect(sb.items[0]).toEqual({ seq: 2, bytes: sent });
    value(await member.revoke(room, reg, [b.handle]));
    value(await member.revoke(room, reg, [b.handle])); // again: nothing to do
    await sb.until(() => sb.closed() === 4401);
    expect(nameOf(await member.read(room, b.read, 0))).toBe("unauthorized");
    expect(nameOf(await member.append(room, b.write, rand(10)))).toBe("unauthorized");
    const refused = listen(home, room, b.read);
    await refused.until(() => refused.closed() === 4401);
    // Registering the same handle again replaces its capabilities.
    const b2 = { ...device(), handle: a.handle };
    value(await member.register(room, reg, [b2]));
    expect(nameOf(await member.read(room, a.read, 0))).toBe("unauthorized");
    expect(value(await member.read(room, b2.read, 0)).items).toHaveLength(2);
    sa.socket.close();
  });

  it("rotates the registration capability and removes the whole queue", async () => {
    const room = rand(32);
    const reg = rand(32);
    const next = rand(32);
    value(await admin.create(room, reg));
    const d = device();
    value(await member.register(room, reg, [d]));
    value(await member.rotate(room, reg, next));
    value(await member.rotate(room, reg, next)); // an exact retry
    expect(nameOf(await member.register(room, reg, [device()]))).toBe("unauthorized");
    expect(nameOf(await member.remove(room, reg))).toBe("unauthorized");
    value(await member.remove(room, next));
    value(await member.remove(room, next));
    expect(nameOf(await member.read(room, d.read, 0))).toBe("unauthorized");
  });

  it("holds the Home's device budget across queues", async () => {
    const h = await startHome({ vars: await vars() });
    try {
      const a = clientOf(h, owner);
      const rooms: [Uint8Array, Uint8Array] = [rand(32), rand(32)];
      const reg = rand(32);
      for (const room of rooms) value(await a.create(room, reg));
      // 2,000 devices in all: 31 full calls of 64 in one queue and 16 more, then the next device anywhere is refused.
      for (let i = 0; i < 31; i++) value(await a.register(rooms[0], reg, Array.from({ length: 64 }, device)));
      value(await a.register(rooms[1], reg, Array.from({ length: 16 }, device)));
      const r = await a.register(rooms[1], reg, [device()]);
      expect(r).toMatchObject({ ok: false, failure: { name: "quota", quotaClass: 1 } });
      for (let i = 0; i < 8; i++) value(await a.create(rand(32), reg));
      expect(await a.create(rand(32), reg)).toMatchObject({ ok: false, failure: { name: "quota" } });
    } finally { await h.dispose(); }
  }, 120_000);

  it("a path or cursor in another form is refused", async () => {
    const room = rand(32);
    const reg = rand(32);
    value(await admin.create(room, reg));
    const headers = { authorization: `Bearer ${toBase64Url(reg)}`, ...adm };
    expect((await home.fetch(`${roomPath(room)}x`, { method: "PUT", headers })).status).toBeGreaterThanOrEqual(400);
    const d = device();
    value(await member.register(room, reg, [d]));
    expect((await home.fetch(`${roomPath(room)}/items/after/01`, { headers: { authorization: `Bearer ${toBase64Url(d.read)}` } })).status).toBe(404);
  });
});

describe("doorbells for closed apps (ADR-0332 rule 6)", () => {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  /** Long enough for the ring that a write schedules. */
  const rung = () => sleep(3500);

  /** A device's own mailbox on this Home, as its route for a group names it. */
  async function mailbox(h: Home) {
    const config = parseProviderUrl(h.url, { allowLoopbackHttp: true });
    if (!config) throw new Error("url");
    const provider = createHttpProvider({ config, secrets: createMemorySecretStore(), allowLoopbackHttp: true, admission: owner, fetch: providerFetch(h) });
    const [route] = await provider.allocateRoutes(1);
    if (!route) throw new Error("no route");
    await provider.drain(route.mailbox, 0); // makes the queue
    const items = async (): Promise<number> => (await provider.drain(route.mailbox, 0)).items.length;
    return { relayUri: route.relayUri, cap: Uint8Array.from(Buffer.from(route.capability, "hex")), items };
  }

  it("rings a device that asked, once an hour, only for what it has not seen, and not one that is listening", async () => {
    const home = await startHome({ vars: await vars() });
    try {
      const [admin, member] = [clientOf(home, owner), clientOf(home)];
      const [room, reg] = [rand(32), rand(32)];
      value(await admin.create(room, reg));
      const [writer, closed, listening, gone] = [device(), device(), device(), device()];
      value(await member.register(room, reg, [writer, closed, listening, gone]));
      const boxes = { writer: await mailbox(home), closed: await mailbox(home), listening: await mailbox(home), gone: await mailbox(home) };
      expect(nameOf(await member.ring(room, rand(32), boxes.closed.relayUri, boxes.closed.cap))).toBe("unauthorized");
      expect(nameOf(await member.ring(room, closed.read, "http://elsewhere.example/", boxes.closed.cap))).toBe("invalid_request");
      expect(nameOf(await member.ring(room, closed.read, "https://name:secret@elsewhere.example/", boxes.closed.cap))).toBe("invalid_request");
      for (const [who, box] of [[writer, boxes.writer], [closed, boxes.closed], [listening, boxes.listening], [gone, boxes.gone]] as const) value(await member.ring(room, who.read, box.relayUri, box.cap));
      value(await member.unring(room, gone.read));
      const socket = listen(home, room, listening.read);
      await socket.until(() => socket.head() !== undefined);

      value(await member.append(room, writer.write, rand(100)));
      await rung();
      expect(await boxes.closed.items()).toBe(1);
      expect(await boxes.writer.items()).toBe(0); // it wrote it
      expect(await boxes.listening.items()).toBe(0); // it was pushed it
      expect(await boxes.gone.items()).toBe(0); // it took its route back

      value(await member.append(room, writer.write, rand(100)));
      await rung();
      expect(await boxes.closed.items()).toBe(1); // within the hour

      // Closing the socket does not make what arrived over it unread.
      socket.socket.close();
      await rung();
      expect(await boxes.listening.items()).toBe(0);
      // Revoked, a device is rung no more.
      value(await member.revoke(room, reg, [listening.handle]));
      value(await member.append(room, writer.write, rand(100)));
      await rung();
      expect(await boxes.listening.items()).toBe(0);
    } finally { await home.dispose(); }
  }, 120_000);

  it.skipIf(process.env["OM_PROVIDER_TEST_TARGET"] !== undefined)("sends another Beacon an ordinary deposit, and forgets a route that Beacon says is gone", async () => {
    const seen: { url: string; cap: Uint8Array; kind: string }[] = [];
    let status = 200;
    const home = await startHome({
      vars: await vars({ OM_ROOM_BELL_SECONDS: "0" }),
      outbound: async (request) => {
        const req = decodeDepositRequest(new Uint8Array(await request.arrayBuffer()));
        seen.push({ url: request.url, cap: req.cap, kind: parseDeposit(req.envelope).kind });
        return new Response(null, { status });
      },
    });
    try {
      const [admin, member] = [clientOf(home, owner), clientOf(home)];
      const [room, reg] = [rand(32), rand(32)];
      value(await admin.create(room, reg));
      const [writer, closed] = [device(), device()];
      value(await member.register(room, reg, [writer, closed]));
      const deposit = rand(48);
      value(await member.ring(room, closed.read, "https://other.example/", deposit));
      value(await member.append(room, writer.write, rand(100)));
      await rung();
      expect(seen).toEqual([{ url: "https://other.example/v1/relay/deposit", cap: deposit, kind: "sealed" }]);
      status = 410;
      value(await member.append(room, writer.write, rand(100)));
      await rung();
      expect(seen).toHaveLength(2);
      status = 200;
      value(await member.append(room, writer.write, rand(100)));
      await rung();
      expect(seen).toHaveLength(2);
      expect((await home.fetch(roomBellPath(room), { method: "DELETE" })).status).toBe(401);
    } finally { await home.dispose(); }
  }, 120_000);
});
