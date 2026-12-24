// SPDX-License-Identifier: AGPL-3.0-or-later
// Device admissions (om.devices.v1, ADR-0377, home-api.md 3.7): one person's devices share a Home, each with an admission of its own.
import { ADMISSION_HEADER, PUSH_PATHS, admissionHash, decodeHomeError, encodeDrainRequest, encodeQueueCreate, toBase64Url } from "@om/home-wire";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHome, type Home } from "./harness";
import { asBody, newCaps, rand, relay, sealed } from "./kit";

const main = crypto.getRandomValues(new Uint8Array(32));
const vars = async (): Promise<Record<string, string>> => ({ OM_ADMISSION: await admissionHash(main), OM_ADMISSION_REQUIRED: "1" });
let home: Home;
beforeAll(async () => { home = await startHome({ vars: await vars() }); }, 120_000);
afterAll(async () => { await home.dispose(); });

const hdr = (s: Uint8Array): Record<string, string> => ({ [ADMISSION_HEADER]: toBase64Url(s) });
const J = { "content-type": "application/json" };
const C = { "content-type": "application/cbor" };
const admit = (hash: string, secret = main, h = home) => h.fetch("/v1/devices", { method: "POST", headers: { ...J, ...hdr(secret) }, body: JSON.stringify({ admission_hash: hash }) });
const remove = (hash: string, secret = main) => home.fetch(`/v1/devices/${hash}`, { method: "DELETE", headers: hdr(secret) });
const list = async () => ((await (await home.fetch("/v1/devices", { headers: hdr(main) })).json()) as { devices: { admission_hash: string; state: string }[] }).devices;
const createQueue = async (secret: Uint8Array, h = home) => {
  const c = newCaps();
  const r = await h.fetch("/v1/relay/queues", { method: "POST", headers: { ...C, ...hdr(secret) }, body: asBody(encodeQueueCreate({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin })) });
  return { status: r.status, c };
};
const drain = (cap: Uint8Array) => home.fetch("/v1/relay/drain", { method: "POST", headers: C, body: asBody(encodeDrainRequest({ requestId: rand(16), cap })) });
const mintPass = (secret: Uint8Array) => home.fetch("/v1/sponsorship/passes", { method: "POST", headers: { ...J, ...hdr(secret) }, body: JSON.stringify({ request_id: "x", expires_at: Math.floor(Date.now() / 1000) + 3600 }) });
const errorOf = async (r: Response): Promise<string> => decodeHomeError(new Uint8Array(await r.arrayBuffer())).name;
const newDevice = async (): Promise<{ secret: Uint8Array<ArrayBuffer>; hash: string }> => { const secret = crypto.getRandomValues(new Uint8Array(32)); return { secret, hash: await admissionHash(secret) }; };

describe("device admissions (ADR-0377)", () => {
  it("is offered only with owner admission, also where guest hosting is off", async () => {
    const features = async (h: Home) => ((await (await h.fetch("/.well-known/om-provider-capabilities")).json()) as { features: string[] }).features;
    expect(await features(home)).toContain("om.devices.v1");
    const open = await startHome();
    const noGuests = await startHome({ vars: { ...(await vars()), OM_SPONSORSHIP: "0" } });
    try {
      expect(await features(open)).not.toContain("om.devices.v1");
      expect((await admit("a".repeat(64), main, open)).status).toBe(404);
      expect(await features(noGuests)).toContain("om.devices.v1");
      const d = await newDevice();
      expect((await admit(d.hash, main, noGuests)).status).toBe(204);
      expect((await createQueue(d.secret, noGuests)).status).toBe(204);
    } finally { await open.dispose(); await noGuests.dispose(); }
  }, 60_000);

  it("an admitted device makes its own queues, with the owner's limits; an unknown one makes none", async () => {
    const d = await newDevice();
    expect((await createQueue(d.secret)).status).toBe(401);
    expect((await admit(d.hash)).status).toBe(204);
    expect((await admit(d.hash)).status).toBe(204); // a repeat is answered alike
    expect((await list()).filter((x) => x.admission_hash === d.hash)).toHaveLength(1);
    for (let i = 0; i < 15; i++) expect((await createQueue(d.secret)).status).toBe(204); // past a guest's 12
    const { c } = await createQueue(d.secret);
    for (let i = 0; i < 70; i++) expect((await relay.deposit(home, c.deposit, sealed())).ok || i > 20).toBe(true); // paced, not a guest's 64-item cap
    expect((await drain(c.receive)).headers.get("OM-Mailbox-Closes-At")).toBeNull();
  });

  it("does the owner's everyday acts, and none of the acts kept for the main secret", async () => {
    const d = await newDevice();
    const other = await newDevice();
    await admit(d.hash);
    // everyday: past the admission check (a malformed body is what is refused)
    expect((await home.fetch("/v1/blobs", { method: "POST", headers: { ...C, ...hdr(d.secret) }, body: asBody(new Uint8Array([0xa0])) })).status).toBe(400);
    expect((await mintPass(d.secret)).status).toBe(200);
    expect((await home.fetch("/v1/relay/release", { headers: hdr(d.secret) })).status).toBe(200);
    const { c } = await createQueue(d.secret);
    const push = (secret: Uint8Array) => home.fetch(PUSH_PATHS.subscription, { method: "PUT", headers: { ...J, ...hdr(secret), authorization: `Bearer ${toBase64Url(c.receive)}` }, body: "{}" });
    expect((await push(d.secret)).status).toBe(400);
    expect((await push(other.secret)).status).toBe(401);
    // kept for the main secret
    expect((await admit(other.hash, d.secret)).status).toBe(401);
    expect((await home.fetch("/v1/devices", { headers: hdr(d.secret) })).status).toBe(401);
    expect((await remove(d.hash, d.secret)).status).toBe(401);
    expect((await home.fetch("/v1/sponsorship/guests", { headers: hdr(d.secret) })).status).toBe(401);
    expect((await home.fetch(`/v1/sponsorship/guests/${"a".repeat(32)}`, { method: "DELETE", headers: hdr(d.secret) })).status).toBe(401);
  });

  it("removing a device ends its admission, its unused passes and deposits to its queues; what waits can still be read", async () => {
    const d = await newDevice();
    const kept = await newDevice();
    await admit(d.hash);
    await admit(kept.hash);
    const gone = await createQueue(d.secret);
    const sibling = await createQueue(kept.secret);
    const own = await createQueue(main);
    const pass = ((await (await mintPass(d.secret)).json()) as { pass: string }).pass;
    expect((await relay.deposit(home, gone.c.deposit, sealed())).ok).toBe(true);

    expect((await remove(d.hash)).status).toBe(204);
    expect((await remove(d.hash)).status).toBe(204);
    expect((await createQueue(d.secret)).status).toBe(401);
    expect((await mintPass(d.secret)).status).toBe(401);
    expect((await home.fetch("/v1/sponsorship/redeem", { method: "POST", headers: J, body: JSON.stringify({ pass, admission_hash: await admissionHash(rand(32)) }) })).status).toBe(401);
    const refused = await relay.deposit(home, gone.c.deposit, sealed());
    expect(refused.ok ? "ok" : refused.error.name).toBe("moved");
    const d1 = await drain(gone.c.receive);
    expect(d1.status).toBe(200);
    expect(Number(d1.headers.get("OM-Mailbox-Closes-At"))).toBeGreaterThan(Date.now() / 1000 + 29 * 86_400);

    // nobody else is touched
    for (const q of [sibling, own]) expect((await relay.deposit(home, q.c.deposit, sealed())).ok).toBe(true);
    expect((await createQueue(kept.secret)).status).toBe(204);
    // an ended admission cannot be brought back by a late repeat
    const again = await admit(d.hash);
    expect(await errorOf(again)).toBe("revoked");
    expect((await list()).find((x) => x.admission_hash === d.hash)?.state).toBe("removed");
  });

  it("keeps hashes only, bounds the count, and refuses malformed requests", async () => {
    expect((await admit("A".repeat(64))).status).toBe(400);
    expect((await admit("a".repeat(63))).status).toBe(400);
    expect((await remove("zz")).status).toBe(404);
    const h = await startHome({ vars: await vars() });
    try {
      const codes: Response[] = [];
      for (let i = 0; i < 17; i++) codes.push(await admit(i.toString(16).padStart(64, "0"), main, h));
      expect(codes.slice(0, 16).every((r) => r.status === 204)).toBe(true);
      expect(await errorOf(codes[16] as Response)).toBe("quota");
    } finally { await h.dispose(); }
  }, 60_000);
});
