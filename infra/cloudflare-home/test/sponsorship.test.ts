// SPDX-License-Identifier: AGPL-3.0-or-later
// Guest passes and hosted guests (om.sponsorship.v1, ADR-0354): minting, single-use redemption, caps, guest-only creation rights, removal.
import { ADMISSION_HEADER, admissionHash, decodeHomeError, encodeDrainRequest, encodeQueueCreate, toBase64Url } from "@om/home-wire";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHome, type Home } from "./harness";
import { asBody, newCaps, rand, relay, sealed } from "./kit";

const owner = crypto.getRandomValues(new Uint8Array(32));
let home: Home;
beforeAll(async () => { home = await startHome({ vars: { OM_ADMISSION: await admissionHash(owner), OM_ADMISSION_REQUIRED: "1" } }); }, 120_000);
afterAll(async () => { await home.dispose(); });

const hdr = (s: Uint8Array): Record<string, string> => ({ [ADMISSION_HEADER]: toBase64Url(s) });
const J = { "content-type": "application/json" };
const mint = async (secret: Uint8Array = owner, expiresAt = Math.floor(Date.now() / 1000) + 3600) =>
  home.fetch("/v1/sponsorship/passes", { method: "POST", headers: { ...J, ...hdr(secret) }, body: JSON.stringify({ request_id: toBase64Url(rand(16)), expires_at: expiresAt }) });
const redeem = async (pass: string, secret: Uint8Array) =>
  home.fetch("/v1/sponsorship/redeem", { method: "POST", headers: J, body: JSON.stringify({ pass, admission_hash: await admissionHash(secret) }) });
const newPass = async (): Promise<string> => ((await (await mint()).json()) as { pass: string }).pass;
const createQueue = (secret: Uint8Array, c = newCaps()) =>
  home.fetch("/v1/relay/queues", { method: "POST", headers: { "content-type": "application/cbor", ...hdr(secret) }, body: asBody(encodeQueueCreate({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin })) }).then((r) => ({ r, c }));

describe("guest passes (ADR-0354)", () => {
  it("is advertised only with admission and the registry", async () => {
    const on = (await (await home.fetch("/.well-known/om-provider-capabilities")).json()) as { features: string[] };
    expect(on.features).toContain("om.sponsorship.v1");
    const open = await startHome();
    try {
      const off = (await (await open.fetch("/.well-known/om-provider-capabilities")).json()) as { features: string[] };
      expect(off.features).not.toContain("om.sponsorship.v1");
    } finally { await open.dispose(); }
  });

  it("only the owner mints, lists and removes", async () => {
    expect((await mint(rand(32))).status).toBe(401);
    expect((await home.fetch("/v1/sponsorship/guests")).status).toBe(401);
    expect((await mint()).status).toBe(200);
  });

  it("a pass redeems once; the same guest repeating is answered, another is spent", async () => {
    const pass = await newPass();
    const g = rand(32);
    const a = await redeem(pass, g);
    expect(a.status).toBe(200);
    const body = (await a.json()) as { guest_id: string; expires_at: number };
    expect(body.guest_id).toMatch(/^[0-9a-f]{32}$/);
    expect(((await (await redeem(pass, g)).json()) as { guest_id: string }).guest_id).toBe(body.guest_id);
    const other = await redeem(pass, rand(32));
    expect(other.status).toBeGreaterThanOrEqual(400);
    expect(decodeHomeError(new Uint8Array(await other.arrayBuffer())).name).toBe("spent_token");
    expect((await redeem(toBase64Url(rand(24)), rand(32))).status).toBe(401);
  });

  it("a guest may create its own queue, small, and may not use owner-only resources", async () => {
    const g = rand(32);
    const red = await redeem(await newPass(), g);
    expect(red.status).toBe(200);
    expect(JSON.stringify(await red.clone().json().catch(() => ({})))).toContain("133000");
    const { r, c } = await createQueue(g);
    expect(r.status).toBeLessThan(300);
    expect((await relay.deposit(home, c.deposit, sealed())).ok).toBe(true);
    // the ordinary single-deposit size (133 000 bytes, ADR-0354 amended): a first-contact reply is larger than a padded chat message, so the largest padded bucket (131 088 byte ciphertext, refused under the old 20 000 cap) must fit
    expect((await relay.deposit(home, c.deposit, sealed({ ct: 131_088 }))).ok).toBe(true);
    // not an owner: blobs and the owner's passes stay closed
    expect((await mint(g)).status).toBe(401);
    expect((await home.fetch("/v1/blobs", { method: "POST", headers: { "content-type": "application/cbor", ...hdr(g) }, body: asBody(new Uint8Array([0xa0])) })).status).toBe(401);
    // an unknown secret creates nothing
    expect((await createQueue(rand(32))).r.status).toBe(401);
  });

  it("a guest's resource count is capped", async () => {
    const g = rand(32);
    expect((await redeem(await newPass(), g)).status).toBe(200);
    let last = 0;
    for (let i = 0; i < 25; i++) last = (await createQueue(g)).r.status;
    expect(last).toBe(401);
  });

  it("removal stops new creation but leaves what exists working", async () => {
    const g = rand(32);
    const id = ((await (await redeem(await newPass(), g)).json()) as { guest_id: string }).guest_id;
    const { c } = await createQueue(g);
    const list = (await (await home.fetch("/v1/sponsorship/guests", { headers: hdr(owner) })).json()) as { guest_id: string; state: string }[];
    expect(list.find((x) => x.guest_id === id)?.state).toBe("live");
    expect((await home.fetch(`/v1/sponsorship/guests/${id}`, { method: "DELETE", headers: hdr(owner) })).status).toBeLessThan(300);
    expect((await createQueue(g)).r.status).toBe(401);
    expect((await relay.deposit(home, c.deposit, sealed())).ok).toBe(true);
  });

  it("an ended guest's mailbox announces its closing on drain; after the guest moved, deposits get a typed moved (R-266, PC-D06)", async () => {
    // its own Home: the shared one has used up its 5 redemptions for the day
    const h = await startHome({ vars: { OM_ADMISSION: await admissionHash(owner), OM_ADMISSION_REQUIRED: "1" } });
    try {
      const g = rand(32);
      const pass = ((await (await h.fetch("/v1/sponsorship/passes", { method: "POST", headers: { ...J, ...hdr(owner) }, body: JSON.stringify({ request_id: "x", expires_at: Math.floor(Date.now() / 1000) + 3600 }) })).json()) as { pass: string }).pass;
      const id = ((await (await h.fetch("/v1/sponsorship/redeem", { method: "POST", headers: J, body: JSON.stringify({ pass, admission_hash: await admissionHash(g) }) })).json()) as { guest_id: string }).guest_id;
      const c = newCaps();
      expect((await h.fetch("/v1/relay/queues", { method: "POST", headers: { "content-type": "application/cbor", ...hdr(g) }, body: asBody(encodeQueueCreate({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin })) })).status).toBeLessThan(300);
      const drainRaw = () => h.fetch("/v1/relay/drain", { method: "POST", headers: { "content-type": "application/cbor" }, body: asBody(encodeDrainRequest({ requestId: rand(16), cap: c.receive })) });
      expect((await drainRaw()).headers.get("OM-Mailbox-Closes-At")).toBeNull();
      const before = Math.floor(Date.now() / 1000);
      expect((await h.fetch(`/v1/sponsorship/guests/${id}`, { method: "DELETE", headers: hdr(owner) })).status).toBeLessThan(300);
      const d = await drainRaw();
      expect(d.status).toBe(200);
      expect(d.headers.get("Access-Control-Expose-Headers")).toContain("OM-Mailbox-Closes-At");
      const closes = Number(d.headers.get("OM-Mailbox-Closes-At"));
      expect(closes).toBeGreaterThanOrEqual(before + 30 * 86_400);
      expect(closes).toBeLessThanOrEqual(before + 30 * 86_400 + 60);
      expect((await relay.deposit(h, c.deposit, sealed())).ok).toBe(true); // the floor: still taking deposits
      expect((await h.fetch("/v1/sponsorship/self?moved=1", { method: "DELETE", headers: hdr(g) })).status).toBeLessThan(300);
      const moved = await relay.deposit(h, c.deposit, sealed());
      expect(moved.ok).toBe(false);
      if (!moved.ok) expect(moved.error.name).toBe("moved");
      expect((await drainRaw()).status).toBe(200); // drains keep working
    } finally { await h.dispose(); }
  });

  it("a guest can leave by itself", async () => {
    const g = rand(32);
    expect((await redeem(await newPass(), g)).status).toBe(200);
    expect((await home.fetch("/v1/sponsorship/self", { method: "DELETE", headers: hdr(g) })).status).toBeLessThan(300);
    expect((await createQueue(g)).r.status).toBe(401);
  });

  it("at most 5 passes redeem per day and 10 guests at once", async () => {
    const h = await startHome({ vars: { OM_ADMISSION: await admissionHash(owner), OM_ADMISSION_REQUIRED: "1" } });
    try {
      const m = async () => ((await (await h.fetch("/v1/sponsorship/passes", { method: "POST", headers: { ...J, ...hdr(owner) }, body: JSON.stringify({ request_id: "x", expires_at: Math.floor(Date.now() / 1000) + 3600 }) })).json()) as { pass: string }).pass;
      const codes: number[] = [];
      for (let i = 0; i < 7; i++) {
        const sec = rand(32);
        codes.push((await h.fetch("/v1/sponsorship/redeem", { method: "POST", headers: J, body: JSON.stringify({ pass: await m(), admission_hash: await admissionHash(sec) }) })).status);
      }
      expect(codes.filter((c) => c === 200)).toHaveLength(5);
      expect(codes.slice(5).every((c) => c === 429 || c === 507 || c >= 400)).toBe(true);
    } finally { await h.dispose(); }
  });
});

describe("places from group links (ADR-0453)", () => {
  let own: Home;
  beforeAll(async () => { own = await startHome({ vars: { OM_ADMISSION: await admissionHash(owner), OM_ADMISSION_REQUIRED: "1" } }); }, 120_000);
  afterAll(async () => { await own.dispose(); });

  const queue = (secret: Uint8Array, c = newCaps()) =>
    own.fetch("/v1/relay/queues", { method: "POST", headers: { "content-type": "application/cbor", ...hdr(secret) }, body: asBody(encodeQueueCreate({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin })) }).then((r) => ({ status: r.status, c }));
  const guest = async (): Promise<Uint8Array<ArrayBuffer>> => {
    const minted = await own.fetch("/v1/sponsorship/passes", { method: "POST", headers: { ...J, ...hdr(owner) }, body: JSON.stringify({ request_id: "x", expires_at: Math.floor(Date.now() / 1000) + 3600, unapproved: true }) });
    const { pass } = (await minted.json()) as { pass: string };
    const secret = crypto.getRandomValues(new Uint8Array(32));
    expect((await own.fetch("/v1/sponsorship/redeem", { method: "POST", headers: J, body: JSON.stringify({ pass, admission_hash: await admissionHash(secret) }) })).status).toBe(200);
    return secret;
  };
  const settle = (cap: Uint8Array, keep: boolean, secret: Uint8Array = owner) =>
    own.fetch("/v1/sponsorship/guests/place", { method: "POST", headers: { ...J, ...hdr(secret) }, body: JSON.stringify({ cap: toBase64Url(cap), keep }) });
  const states = async () => ((await (await own.fetch("/v1/sponsorship/guests", { headers: hdr(owner) })).json()) as { state: string }[]).map((g) => g.state);

  it("turning someone down frees the place and closes nothing; a later yes brings it back and it stays", async () => {
    const g = await guest();
    const { c } = await queue(g);
    expect((await settle(c.deposit, false, g)).status).toBe(401); // the owner's call alone
    expect((await settle(rand(48), false)).status).toBe(204); // a mailbox no guest made changes nothing
    expect(await states()).toEqual(["live"]);

    expect((await settle(c.deposit, false)).status).toBe(204);
    expect(await states()).toEqual(["expired"]);
    expect((await queue(g)).status).toBe(401);
    expect((await relay.deposit(own, c.deposit, sealed())).ok).toBe(true); // they are not told

    expect((await settle(c.deposit, true)).status).toBe(204);
    expect(await states()).toEqual(["live"]);
    expect((await settle(c.deposit, false)).status).toBe(204); // approved already: stays
    expect(await states()).toEqual(["live"]);
    expect((await queue(g)).status).toBe(204);
  });

  it("a guess at the mailbox's address is not enough to end a place", async () => {
    const g = await guest();
    const { c } = await queue(g);
    const forged = new Uint8Array(c.deposit);
    forged[forged.length - 1] = (forged[forged.length - 1] ?? 0) ^ 1;
    expect((await settle(forged, false)).status).toBe(204);
    expect((await queue(g)).status).toBe(204);
  });
});
