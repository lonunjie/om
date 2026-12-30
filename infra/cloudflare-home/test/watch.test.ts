// SPDX-License-Identifier: AGPL-3.0-or-later
// om.relay.watch.v1 and followers (ADR-0365 amendment 2026-12-30), against the real Worker bundle: one Home holds a channel, another
// watches its pages and wakes a local stand-in for a push service with an empty push.
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADMISSION_HEADER, FEATURES, WATCH_PATH, admissionHash, encodePublicationPage, followerPath, followersPath,
  publicationPagePath, publicationPath, sha256, toBase64Url, toHex, type Watch,
} from "@om/home-wire";
import { startHome, type Home } from "./harness";
import { asBody, rand } from "./kit";

const secret = rand(32);
const adm = { [ADMISSION_HEADER]: toBase64Url(secret) };
let channel: Home;
let mine: Home;
let svc: Server;
let origin = "";
const wakes: string[] = [];

beforeAll(async () => {
  svc = createServer((req, res) => { wakes.push(req.url ?? ""); req.resume(); req.on("end", () => { res.statusCode = 201; res.end(); }); });
  await new Promise<void>((r) => svc.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${String((svc.address() as { port: number }).port)}`;
  const vars = { OM_ADMISSION: await admissionHash(secret) };
  channel = await startHome({ vars });
  mine = await startHome({ vars: { ...vars, OM_PUSH_HOSTS: origin, OM_WATCH_LOOPBACK: "1", OM_WATCH_INTERVAL_SECONDS: "1", OM_PUSH_MIN_INTERVAL_SECONDS: "0" } });
}, 180_000);
afterAll(async () => { for (const h of [channel, mine]) await h.dispose(); await new Promise((r) => svc.close(r)); });

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const put = async (id: Uint8Array, cap: Uint8Array, log: Uint8Array, n: number, page: Uint8Array): Promise<void> => {
  const r = await channel.fetch(publicationPagePath(id, log, n), { method: "PUT", body: asBody(page), headers: { "content-type": "application/cbor-seq", authorization: `Bearer ${toBase64Url(cap)}`, ...adm } });
  expect(r.status).toBe(204);
};
const watch = (h: Home, endpoint: string, watches: readonly Watch[], headers: Record<string, string> = adm) =>
  h.fetch(WATCH_PATH, { method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ endpoint, watches }) });
const woken = (path: string): number => wakes.filter((w) => w === path).length;

describe("channel watch", () => {
  it("is advertised with push, takes only the owner's devices and only public-looking addresses", async () => {
    const doc = (await (await mine.fetch("/.well-known/om-provider-capabilities")).json()) as { features: string[] };
    expect(doc.features).toContain(FEATURES.relayWatch);
    const one: Watch = { base: channel.url, publication: toHex(rand(32)), log: "control", page: 0 };
    expect((await watch(mine, `${origin}/a`, [one], {})).status).toBe(401);
    expect((await watch(mine, "https://elsewhere.example/push", [one])).ok).toBe(false);
    for (const base of ["http://example.com", "https://10.0.0.1", "https://localhost", "https://box.local", "https://a.example:8443", "https://u@a.example"]) {
      expect((await watch(mine, `${origin}/a`, [{ ...one, base }])).ok, base).toBe(false);
    }
  });

  it("wakes the device once when a watched log grows, a new page included, and stops when told", { timeout: 60_000 }, async () => {
    const id = rand(32), cap = rand(32), log = rand(32);
    const entry = rand(40_000);
    const first = encodePublicationPage([rand(20)]);
    await put(id, cap, log, 0, first);
    const at = { base: channel.url, publication: toHex(id), log: toHex(log), page: 0, etag: toBase64Url(await sha256(first)) };
    expect((await watch(mine, `${origin}/b`, [at])).status).toBe(200);
    await settle(2500);
    expect(woken("/b")).toBe(0); // nothing changed

    const longer = encodePublicationPage([rand(20)]);
    const grown = new Uint8Array(first.length + longer.length);
    grown.set(first);
    grown.set(longer, first.length);
    await put(id, cap, log, 0, grown);
    await settle(2500);
    expect(woken("/b")).toBe(1); // once, not at every look

    const big = new Uint8Array(grown.length + encodePublicationPage([entry]).length);
    big.set(grown);
    big.set(encodePublicationPage([entry]), grown.length);
    await put(id, cap, log, 0, big);
    await settle(2500);
    expect(woken("/b")).toBe(2);
    await put(id, cap, log, 1, encodePublicationPage([entry]));
    await settle(2500);
    expect(woken("/b")).toBe(3);

    expect((await watch(mine, `${origin}/b`, [])).status).toBe(200);
    await put(id, cap, log, 2, encodePublicationPage([rand(20)]));
    await settle(2500);
    expect(woken("/b")).toBe(3);
  });

  it("wakes for a log that did not exist yet", { timeout: 30_000 }, async () => {
    const id = rand(32), cap = rand(32), log = rand(32);
    expect((await watch(mine, `${origin}/c`, [{ base: channel.url, publication: toHex(id), log: toHex(log), page: 0 }])).status).toBe(200);
    await settle(2000);
    expect(woken("/c")).toBe(0);
    await put(id, cap, log, 0, encodePublicationPage([rand(20)]));
    await settle(2500);
    expect(woken("/c")).toBe(1);
    await watch(mine, `${origin}/c`, []);
  });
});

describe("followers", () => {
  it("counts entries anyone keeps, shows sealed names to the owner alone and forgets them with the channel", async () => {
    const id = rand(32), cap = rand(32), a = rand(32), b = rand(32), sealed = rand(1400);
    const follow = (f: Uint8Array, body: Uint8Array) => channel.fetch(followerPath(id, f), { method: "PUT", body: asBody(body) });
    expect((await follow(a, new Uint8Array(0))).ok).toBe(false); // no such channel
    await put(id, cap, rand(32), 0, encodePublicationPage([rand(20)]));
    expect((await follow(a, sealed)).status).toBe(204);
    expect((await follow(b, new Uint8Array(0))).status).toBe(204);
    expect((await follow(b, new Uint8Array(0))).status).toBe(204); // renewed, not counted twice
    expect((await follow(rand(32), rand(3000))).ok).toBe(false);
    const list = (c: Uint8Array, headers: Record<string, string> = adm) => channel.fetch(followersPath(id), { headers: { authorization: `Bearer ${toBase64Url(c)}`, ...headers } });
    expect((await list(cap, {})).status).toBe(401);
    expect((await list(rand(32))).status).toBe(401);
    expect(await (await list(cap)).json()).toEqual({ count: 2, named: [[toBase64Url(a), toBase64Url(sealed)]] });
    expect((await channel.fetch(followerPath(id, a), { method: "DELETE" })).status).toBe(204);
    expect(await (await list(cap)).json()).toEqual({ count: 1, named: [] });
    expect((await channel.fetch(publicationPath(id), { method: "DELETE", headers: { authorization: `Bearer ${toBase64Url(cap)}`, ...adm } })).status).toBe(204);
    expect((await follow(a, sealed)).ok).toBe(false);
  });
});
