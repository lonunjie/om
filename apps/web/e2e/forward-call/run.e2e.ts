// SPDX-License-Identifier: MPL-2.0
// The forwarded-call browser run (ADR-0305): the web client's group-call transport in five real Chromium pages, publishing and
// pulling through the reference Home's om.media.sfu.v1 paths with a local forwarder that really forwards RTP. Checked here:
// SFrame frames cross the forwarder and open only under their sender's key, chosen by the grant's roster; video arrives on the
// 360p layer; a device without one sender's key never opens that sender (silent listener); a sender's new key generation keeps
// its media opening; one device leaving (its seat revoked, a fresh grant to the rest) ends the call for nobody else (C-6).
// What Core does (sealing grants, choosing the host, the contact rule) is covered by its own tests; this page is handed the
// key changes Core would hand over. No Cloudflare account, app or key is involved.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { MEDIA_SFU_PATHS, admissionHash, decodeSfuRoom, encodeSfuRevoke, encodeSfuRoomRequest, toBase64Url } from "@om/home-wire";
import { startHome, type Home } from "../../../../infra/cloudflare-home/test/harness.ts";
import { APP, TOKEN } from "../../../../infra/cloudflare-home/test/realtime-standin.ts";
import { RealtimeSfu } from "../../../../infra/cloudflare-home/test/realtime-sfu.ts";

const BASE = "https://realtime.test/v1";
const HOME = "https://home.forward.test"; // an https origin the seat client accepts; routed to the local Home below
const N = 5; // past the direct cap of 4 devices, so the call needs a forwarder
const rand = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");

interface Device { id: string; seat: number; context: BrowserContext; page: Page; key: string; kid: number }
interface Track { id: string; kind: string; framesDecoded: number; packetsReceived: number; frameHeight: number }

const inboundTracks = (page: Page): Promise<Track[]> => page.evaluate(async () => {
  const w = window as unknown as { forwardCall: { connections: () => RTCPeerConnection[] } };
  const out: Track[] = [];
  for (const pc of w.forwardCall.connections()) {
    if (pc.connectionState === "closed") continue;
    (await pc.getStats()).forEach((s: { type: string; id: string; kind?: string; framesDecoded?: number; packetsReceived?: number; frameHeight?: number }) => {
      if (s.type === "inbound-rtp") out.push({ id: s.id, kind: s.kind ?? "", framesDecoded: s.framesDecoded ?? 0, packetsReceived: s.packetsReceived ?? 0, frameHeight: s.frameHeight ?? 0 });
    });
  }
  return out;
});

const facts = (page: Page) => page.evaluate(() => (window as unknown as { forwardCall: { facts: () => { peer: Record<string, string>; failed: string[]; forwarded: boolean; history: string[] } } }).forwardCall.facts());
const take = (page: Page, change: unknown) => page.evaluate((c) => (window as unknown as { forwardCall: { take: (c: unknown) => Promise<void> } }).forwardCall.take(c), change);
const sync = (page: Page, others: string[]) => page.evaluate((o) => (window as unknown as { forwardCall: { sync: (o: string[]) => Promise<void> } }).forwardCall.sync(o), others);

/** Video tracks whose decoded frames grew over `ms`. */
async function growing(page: Page, ms: number): Promise<{ grew: number; video: number; heights: number[] }> {
  const before = new Map((await inboundTracks(page)).map((t) => [t.id, t.framesDecoded]));
  await page.waitForTimeout(ms);
  const after = (await inboundTracks(page)).filter((t) => t.kind === "video");
  return { grew: after.filter((t) => t.framesDecoded > (before.get(t.id) ?? 0)).length, video: after.length, heights: after.map((t) => t.frameHeight) };
}

test.describe.configure({ mode: "serial" });

test("a five-device group call is forwarded through the host's Home, end to end encrypted", async ({ browser }: { browser: Browser }) => {
  const sfu = new RealtimeSfu(BASE);
  const owner = rand(32);
  const home: Home = await startHome({
    vars: { OM_ADMISSION: await admissionHash(owner), OM_PROFILE: "personal", OM_REALTIME_API_BASE: BASE, OM_REALTIME_APP_ID: APP, OM_REALTIME_APP_TOKEN: TOKEN },
    realtime: sfu.fetch,
  });
  const ownerPost = (path: string, body: Uint8Array) => home.fetch(path, { method: "POST", body: body as Uint8Array<ArrayBuffer>, headers: { "content-type": "application/cbor", "om-admission": toBase64Url(owner) } });
  const devices: Device[] = [];
  try {
    // The host's device makes the room with the owner's admission (ADR-0305 rule 1); seat 0 is the host itself.
    const made = await ownerPost(MEDIA_SFU_PATHS.rooms, encodeSfuRoomRequest({ id: rand(16), seats: N }));
    expect(made.status).toBe(200);
    const room = decodeSfuRoom(new Uint8Array(await made.arrayBuffer()), Math.floor(Date.now() / 1000));
    const ids = Array.from({ length: N }, () => hex(rand(16))).sort(); // the host is the lowest DeviceID (rule 5)
    for (const [seat, id] of ids.entries()) {
      const context = await browser.newContext();
      // The seat client talks to an https origin; the test routes it to the local Home without changing a byte.
      await context.route(`${HOME}/**`, async (route) => {
        const url = new URL(route.request().url());
        const response = await route.fetch({ url: `${home.url}${url.pathname}${url.search}` });
        await route.fulfill({ response });
      });
      const page = await context.newPage();
      page.on("pageerror", (e) => { console.log(`[seat ${String(seat)}] page error: ${e.message}`); });
      await page.goto("/");
      await page.evaluate((me) => (window as unknown as { forwardCall: { start: (me: string) => Promise<void> } }).forwardCall.start(me), id);
      devices.push({ id, seat, context, page, key: hex(rand(32)), kid: 1 });
    }
    const host = devices[0] as Device;
    const listener = devices[4] as Device; // has no key for seat 1: a silent listener for that sender
    const roster = devices.map((d) => ({ index: d.seat, device: d.id, join: 1 }));
    for (const d of devices) {
      await take(d.page, { kind: "send", kid: d.kid, base: d.key });
      for (const o of devices) if (o !== d && !(d === listener && o.seat === 1)) await take(d.page, { kind: "receive", sender: o.id, kid: o.kid, base: o.key });
      await sync(d.page, ids.filter((x) => x !== d.id));
    }
    // Every device takes its grant on its own, as in a call. One after the other they add up: the local forwarder needs up to 5 s to
    // gather its addresses for each, and a device past the direct cap ends the call after 20 s without a grant (FORWARD_WAIT_MS).
    await Promise.all(devices.map((d) => take(d.page, { kind: "forward", sender: host.id, home: HOME, roomId: hex(room.roomId), capability: hex(room.capabilities[d.seat] as Uint8Array), index: d.seat, roster })));

    // Every device sees every other as active: the forwarded connection is up, it is keyed, and a frame from that device opened.
    for (const d of devices) {
      for (const o of devices) {
        if (o === d || (d === listener && o.seat === 1)) continue;
        await expect.poll(async () => (await facts(d.page)).peer[o.id], { message: `seat ${String(d.seat)} sees seat ${String(o.seat)}` }).toBe("active");
      }
      expect((await facts(d.page)).forwarded).toBe(true);
    }
    // Video crosses the forwarder on the 360p layer: the fake camera is 640x480, so the "l" layer decodes at 240 lines.
    for (const d of devices) {
      const g = await growing(d.page, 3000);
      expect(g.video, `seat ${String(d.seat)} pulled one video per other seat`).toBe(N - 1);
      if (d !== listener) expect(g.grew, `seat ${String(d.seat)} decodes every pulled video`).toBe(N - 1);
      for (const h of g.heights.filter((x) => x > 0)) expect(h).toBeLessThanOrEqual(360);
      console.log(`[seat ${String(d.seat)}] video tracks ${String(g.video)}, growing ${String(g.grew)}, heights ${g.heights.join(",")}`);
    }
    // The silent listener received seat 1's packets through the forwarder but never opened one.
    expect((await facts(listener.page)).peer[devices[1]?.id ?? ""]).not.toBe("active");
    const silent = await growing(listener.page, 3000);
    expect(silent.grew).toBe(N - 2);

    // A new key generation from seat 2: everyone else takes it; past the 2-second overlap its frames keep opening.
    const two = devices[2] as Device;
    two.kid = 2;
    two.key = hex(rand(32));
    for (const d of devices) if (d !== two) await take(d.page, { kind: "receive", sender: two.id, kid: two.kid, base: two.key });
    await take(two.page, { kind: "send", kid: two.kid, base: two.key });
    await host.page.waitForTimeout(2500);
    const afterRekey = await growing(host.page, 3000);
    expect(afterRekey.grew, "the host still decodes every seat after seat 2's new key").toBe(N - 1);

    // Seat 4 leaves (C-6): its page closes, the host revokes its seat and sends the rest a fresh grant; nobody else's call ends.
    await listener.context.close();
    expect((await ownerPost(MEDIA_SFU_PATHS.revoke, encodeSfuRevoke({ roomId: room.roomId, indexes: [4] }))).status).toBe(200);
    const rest = devices.slice(0, 4);
    const roster2 = rest.map((d) => ({ index: d.seat, device: d.id, join: 1 }));
    for (const d of rest) {
      await take(d.page, { kind: "forget", sender: listener.id });
      await sync(d.page, rest.filter((o) => o !== d).map((o) => o.id));
      await take(d.page, { kind: "forward", sender: host.id, home: HOME, roomId: hex(room.roomId), capability: hex(room.capabilities[d.seat] as Uint8Array), index: d.seat, roster: roster2 });
    }
    await host.page.waitForTimeout(3000);
    for (const d of rest) {
      const f = await facts(d.page);
      expect(f.failed, `seat ${String(d.seat)} call still up`).toEqual([]);
      for (const o of rest) if (o !== d) expect(f.peer[o.id]).toBe("active");
      const g = await growing(d.page, 3000);
      expect(g.grew, `seat ${String(d.seat)} still decodes the other three`).toBeGreaterThanOrEqual(3);
    }
    console.log(`forwarder: ${String(sfu.counts.packets)} RTP packets forwarded, ${String(sfu.counts.pliSent)} key-frame requests, layers seen ${[...sfu.counts.ridsSeen].join(",")}`);
  } finally {
    for (const d of devices) await d.context.close().catch(() => undefined);
    sfu.close();
    await home.dispose();
  }
});
