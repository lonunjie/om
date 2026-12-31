// SPDX-License-Identifier: AGPL-3.0-or-later
// Feature om.relay.push.guest.v1 (ADR-0354 amendment 2026-12-31) against the real Worker bundle: a hosted guest's message alerts, their
// limits, and their end with the guest's place. The push service is a local HTTP server that records what it is sent.
import { createServer, type Server } from "node:http";
import { ADMISSION_HEADER, FEATURES, PUSH_PATHS, WATCH_PATH, admissionHash, encodeQueueCreate, toBase64Url } from "@om/home-wire";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHome, type Home } from "./harness";
import { asBody, bearer, newCaps, rand, relay, sealed, type Caps } from "./kit";

const owner = rand(32);
const seen: { path: string; bytes: number }[] = [];
const homes: Home[] = [];
let svc: Server;
let origin = "";

/** A Home of its own per test: only five guests may join one in a day. */
const start = async (vars: Record<string, string> = {}): Promise<Home> => {
  const h = await startHome({ vars: { OM_ADMISSION: await admissionHash(owner), OM_PUSH_HOSTS: origin, OM_PUSH_MIN_INTERVAL_SECONDS: "0", ...vars } });
  homes.push(h);
  return h;
};
beforeAll(async () => {
  svc = createServer((req, res) => {
    const s = { path: req.url ?? "", bytes: 0 };
    seen.push(s);
    req.on("data", (d: Buffer) => { s.bytes += d.length; });
    req.on("end", () => { res.statusCode = 201; res.end(); });
  });
  await new Promise<void>((r) => svc.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${String((svc.address() as { port: number }).port)}`;
});
afterAll(async () => { for (const h of homes) await h.dispose(); await new Promise((r) => svc.close(r)); });

const J = { "content-type": "application/json" };
const hdr = (s: Uint8Array): Record<string, string> => ({ [ADMISSION_HEADER]: toBase64Url(s) });
async function join(h: Home, unapproved = false): Promise<{ secret: Uint8Array; id: string }> {
  const secret = rand(32);
  const minted = await h.fetch("/v1/sponsorship/passes", { method: "POST", headers: { ...J, ...hdr(owner) }, body: JSON.stringify({ request_id: "x", expires_at: Math.floor(Date.now() / 1000) + 3600, unapproved }) });
  const { pass } = await minted.json() as { pass: string };
  const r = await h.fetch("/v1/sponsorship/redeem", { method: "POST", headers: J, body: JSON.stringify({ pass, admission_hash: await admissionHash(secret) }) });
  expect(r.status).toBe(200);
  return { secret, id: (await r.json() as { guest_id: string }).guest_id };
}
async function queue(h: Home, secret: Uint8Array): Promise<Caps> {
  const c = newCaps();
  const r = await h.fetch("/v1/relay/queues", { method: "POST", headers: { "content-type": "application/cbor", ...hdr(secret) }, body: asBody(encodeQueueCreate({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin })) });
  expect(r.ok).toBe(true);
  return c;
}
let n = 0;
const endpoint = (): string => `${origin}/g/${String(n++)}`;
const reg = (h: Home, secret: Uint8Array, c: Caps, ep: string) => h.fetch(PUSH_PATHS.subscription, { method: "PUT", headers: { ...J, ...bearer(c.receive), ...hdr(secret) }, body: JSON.stringify({ endpoint: ep }) });
const unreg = (h: Home, c: Caps, ep: string) => h.fetch(PUSH_PATHS.subscription, { method: "DELETE", headers: { ...J, ...bearer(c.receive) }, body: JSON.stringify({ endpoint: ep }) });
const deposit = async (h: Home, c: Caps): Promise<void> => { expect((await relay.deposit(h, c.deposit, sealed())).ok).toBe(true); await new Promise((r) => setTimeout(r, 400)); };
const to = (ep: string) => seen.filter((s) => s.path === new URL(ep).pathname);
const features = async (h: Home) => (await (await h.fetch("/.well-known/om-provider-capabilities")).json() as { features: string[] }).features;

describe("a hosted guest's message alerts", () => {
  it("are offered only with both push and guest passes", async () => {
    expect(await features(await start())).toContain(FEATURES.relayPushGuest);
    expect(await features(await start({ OM_PUSH: "0" }))).not.toContain(FEATURES.relayPushGuest);
    const h = await start({ OM_SPONSORSHIP: "0" });
    expect(await features(h)).toContain(FEATURES.relayPush);
    expect(await features(h)).not.toContain(FEATURES.relayPushGuest);
  });

  it("wake the guest with an empty push, for its own mailbox and never for a channel", async () => {
    const h = await start();
    const g = await join(h);
    const c = await queue(h, g.secret);
    const ep = endpoint();
    await deposit(h, c);
    expect(to(ep)).toHaveLength(0); // nothing before the guest registers
    const r = await reg(h, g.secret, c, ep);
    expect(r.status).toBe(200);
    expect((await r.json() as { expires_at: number }).expires_at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 30 * 86_400);
    await deposit(h, c);
    expect(to(ep)).toEqual([{ path: new URL(ep).pathname, bytes: 0 }]);
    expect((await reg(h, rand(32), c, ep)).status).toBe(401);
    expect((await reg(h, g.secret, newCaps(), ep)).status).toBe(401);
    const watch = await h.fetch(WATCH_PATH, { method: "PUT", headers: { ...J, ...hdr(g.secret) }, body: JSON.stringify({ endpoint: ep, watches: [] }) });
    expect(watch.status).toBe(401);
    expect((await unreg(h, c, ep)).status).toBe(204);
    await deposit(h, c);
    expect(to(ep)).toHaveLength(1);
  });

  it("have a limit of their own, which leaves the owner's registrations alone", async () => {
    const h = await start();
    const g = await join(h);
    const boxes = [await queue(h, g.secret), await queue(h, g.secret), await queue(h, g.secret), await queue(h, g.secret)] as const;
    for (const c of boxes.slice(0, 3)) for (let i = 0; i < 4; i++) expect((await reg(h, g.secret, c, endpoint())).status).toBe(200);
    expect((await reg(h, g.secret, boxes[3], endpoint())).status).toBe(429);
    expect((await reg(h, owner, await queue(h, owner), endpoint())).status).toBe(200);
  });

  it("share one day's pushes, and registering again does not start the day over", async () => {
    const h = await start({ OM_PUSH_PER_DAY: "2" });
    const g = await join(h);
    const [a, b] = [await queue(h, g.secret), await queue(h, g.secret)];
    const ep = endpoint();
    for (const c of [a, b]) expect((await reg(h, g.secret, c, ep)).status).toBe(200);
    for (const c of [a, b, a]) await deposit(h, c);
    expect(to(ep)).toHaveLength(2);
    await unreg(h, a, ep);
    expect((await reg(h, g.secret, a, ep)).status).toBe(200);
    await deposit(h, a);
    expect(to(ep)).toHaveLength(2);
  });

  it("end when the guest is removed, leaves, finishes setup elsewhere or is turned down, though the mailbox stays open", async () => {
    const h = await start();
    const ends: ((g: { secret: Uint8Array; id: string }, c: Caps) => Promise<Response>)[] = [
      (g) => h.fetch(`/v1/sponsorship/guests/${g.id}`, { method: "DELETE", headers: hdr(owner) }),
      (g) => h.fetch("/v1/sponsorship/self", { method: "DELETE", headers: hdr(g.secret) }),
      (g) => h.fetch("/v1/sponsorship/self?moved=1", { method: "DELETE", headers: hdr(g.secret) }),
      (_g, c) => h.fetch("/v1/sponsorship/guests/place", { method: "POST", headers: { ...J, ...hdr(owner) }, body: JSON.stringify({ cap: toBase64Url(c.deposit), keep: false }) }),
    ];
    for (const [i, end] of ends.entries()) {
      const g = await join(h, i === 3);
      const c = await queue(h, g.secret);
      const ep = endpoint();
      expect((await reg(h, g.secret, c, ep)).status).toBe(200);
      expect((await end(g, c)).ok).toBe(true);
      if (i === 2) expect((await relay.deposit(h, c.deposit, sealed())).ok).toBe(false); // answers `moved`
      else await deposit(h, c);
      expect(to(ep), String(i)).toHaveLength(0);
      expect((await reg(h, g.secret, c, ep)).status, String(i)).toBe(401);
    }
  }, 60_000);
});
