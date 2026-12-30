// SPDX-License-Identifier: AGPL-3.0-or-later
// Review and tester links (om.review.links.v1, ADR-0461): off by default, owner-only links, tester admission, the limit, revoking.
import { ADMISSION_HEADER, admissionHash, decodeHomeError, encodeQueueCreate, toBase64Url } from "@om/home-wire";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHome, type Home } from "./harness";
import { asBody, newCaps, rand, relay, sealed } from "./kit";

const owner = crypto.getRandomValues(new Uint8Array(32));
let home: Home;
let vars: Record<string, string>;
beforeAll(async () => { vars = { OM_ADMISSION: await admissionHash(owner), OM_ADMISSION_REQUIRED: "1" }; home = await startHome({ vars: { ...vars, OM_REVIEW: "1" } }); }, 120_000);
afterAll(async () => { await home.dispose(); });

const hdr = (s: Uint8Array): Record<string, string> => ({ [ADMISSION_HEADER]: toBase64Url(s) });
const J = { "content-type": "application/json" };
const make = async (body: object = { label: "t" }, secret: Uint8Array = owner) =>
  home.fetch("/v1/review/links", { method: "POST", headers: { ...J, ...hdr(secret) }, body: JSON.stringify(body) });
const link = async (body?: object) => (await (await make(body)).json()) as { id: string; token: string };
const redeem = async (token: string, secret: Uint8Array) =>
  home.fetch("/v1/review/redeem", { method: "POST", headers: J, body: JSON.stringify({ token, admission_hash: await admissionHash(secret) }) });
const self = async (s: Uint8Array) => ((await (await home.fetch("/v1/review/self", { headers: hdr(s) })).json()) as { state: string }).state;
const createQueue = async (secret: Uint8Array, c = newCaps()) => ({
  c, r: await home.fetch("/v1/relay/queues", { method: "POST", headers: { "content-type": "application/cbor", ...hdr(secret) }, body: asBody(encodeQueueCreate({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin })) }),
});
const errorOf = async (r: Response): Promise<string> => decodeHomeError(new Uint8Array(await r.arrayBuffer())).name;

describe("review and tester links (ADR-0461)", () => {
  it("is off unless the Beacon sets OM_REVIEW=1", async () => {
    const plain = await startHome({ vars });
    try {
      const doc = (await (await plain.fetch("/.well-known/om-provider-capabilities")).json()) as { features: string[] };
      expect(doc.features).not.toContain("om.review.links.v1");
      expect((await plain.fetch("/review")).status).toBe(404);
      expect((await plain.fetch("/v1/review/links", { headers: hdr(owner) })).status).toBe(404);
      expect((await plain.fetch("/v1/review/redeem", { method: "POST", headers: J, body: "{}" })).status).toBe(404);
    } finally { await plain.dispose(); }
    const doc = (await (await home.fetch("/.well-known/om-provider-capabilities")).json()) as { features: string[] };
    expect(doc.features).toContain("om.review.links.v1");
    const page = await home.fetch("/review");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("only the owner makes, lists and revokes links, and the token is not listed", async () => {
    expect((await make({ label: "x" }, rand(32))).status).toBe(401);
    expect((await home.fetch("/v1/review/links")).status).toBe(401);
    const l = await link({ label: "store", expires_at: null });
    const listed = await (await home.fetch("/v1/review/links", { headers: hdr(owner) })).text();
    expect(listed).toContain("store");
    expect(listed).not.toContain(l.token);
  });

  it("a tester gets a small queue and no owner powers; the link works again for another pair", async () => {
    const l = await link();
    const a = rand(32), b = rand(32);
    const first = (await (await redeem(l.token, a)).json()) as { tester_id: string };
    expect(((await (await redeem(l.token, a)).json()) as { tester_id: string }).tester_id).toBe(first.tester_id);
    expect((await redeem(l.token, b)).status).toBe(200);
    const { c, r } = await createQueue(a);
    expect(r.status).toBeLessThan(300);
    expect((await relay.deposit(home, c.deposit, sealed())).ok).toBe(true);
    for (const path of ["/v1/review/links", "/v1/sponsorship/guests", "/v1/devices", "/v1/relay/usage", "/v1/relay/release"]) {
      expect((await home.fetch(path, { headers: hdr(a) })).status).toBe(401);
    }
    // file storage is open to a tester (a malformed body is refused for its shape, not its sender) and closed to a stranger
    const put = async (s: Uint8Array) => (await home.fetch("/v1/blobs", { method: "POST", headers: { "content-type": "application/cbor", ...hdr(s) }, body: asBody(new Uint8Array([0xa0])) })).status;
    expect(await put(a)).toBe(400);
    expect(await put(rand(32))).toBe(401);
    expect((await redeem(toBase64Url(rand(32)), rand(32))).status).toBe(401);
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await createQueue(b)).r.status;
    expect(last).toBe(401);
  });

  it("at the limit the oldest account ends instead of refusing", async () => {
    const l = await link({ label: "small", limit: 2 });
    const [a, b, c] = [rand(32), rand(32), rand(32)];
    for (const s of [a, b, c]) expect((await redeem(l.token, s)).status).toBe(200);
    expect([await self(a), await self(b), await self(c)]).toEqual(["ended", "live", "live"]);
    expect((await createQueue(a)).r.status).toBe(401);
  });

  it("revoking ends the accounts at once; mailboxes still close only after the floor (R-266)", async () => {
    const l = await link();
    const a = rand(32);
    expect((await redeem(l.token, a)).status).toBe(200);
    const { c } = await createQueue(a);
    expect((await home.fetch(`/v1/review/links/${l.id}`, { method: "DELETE", headers: hdr(owner) })).status).toBe(204);
    expect(await self(a)).toBe("ended");
    expect((await createQueue(a)).r.status).toBe(401);
    expect((await relay.deposit(home, c.deposit, sealed())).ok).toBe(true);
    expect(await errorOf(await redeem(l.token, rand(32)))).toBe("revoked");
  });

  it("an expired link is refused at once", async () => {
    expect((await make({ label: "past", expires_at: 1 })).status).toBeGreaterThanOrEqual(400);
  });
});
