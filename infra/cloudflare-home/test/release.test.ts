// SPDX-License-Identifier: AGPL-3.0-or-later
// GET /v1/relay/release (home-api.md 3.6, ADR-0358): the owner, and only the owner, learns which signed release the Beacon runs. Runs
// the real bundle, so it also shows that the bundled version is the package's, which is the one the signed manifest carries.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADMISSION_HEADER, FEATURES, RELEASE_PATH, admissionHash, toBase64Url } from "@om/home-wire";
import { readRelease } from "@om/provider-http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { providerFetch, scratch, startHome, type Home } from "./harness";
import { rand } from "./kit";

const root = new URL("../", import.meta.url).pathname;
const packageVersion = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;
const owner = rand(32);
const as = (secret: Uint8Array) => ({ headers: { [ADMISSION_HEADER]: toBase64Url(secret) } });
const running = (h: Home, admission: Uint8Array) => readRelease(h.url.replace(/\/$/, ""), { fetch: providerFetch(h), timeoutMs: 5000, admission });

describe("which release a Beacon runs", () => {
  let home: Home;
  beforeAll(async () => { home = await startHome({ vars: { OM_ADMISSION: await admissionHash(owner), OM_ADMISSION_REQUIRED: "1" } }); }, 120_000);
  afterAll(async () => { await home.dispose(); });

  it("tells the owner the version the signed manifest carries, uncached", async () => {
    const r = await home.fetch(RELEASE_PATH, as(owner));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ version: packageVersion });
    expect(await running(home, owner)).toEqual({ kind: "ok", version: packageVersion });
    const caps = await (await home.fetch("/.well-known/om-provider-capabilities")).text();
    expect((JSON.parse(caps) as { features: string[] }).features).toContain(FEATURES.relayRelease);
    expect(caps).not.toContain(packageVersion); // anyone may read this document, so it does not say which release
  });

  it("tells nobody else, a guest included, and the public document does not name it", async () => {
    const guest = rand(32);
    const J = { "content-type": "application/json" };
    const minted = await home.fetch("/v1/sponsorship/passes", { method: "POST", headers: { ...J, ...as(owner).headers }, body: JSON.stringify({ request_id: toBase64Url(rand(16)), expires_at: Math.floor(Date.now() / 1000) + 3600 }) });
    const { pass } = (await minted.json()) as { pass: string };
    expect((await home.fetch("/v1/sponsorship/redeem", { method: "POST", headers: J, body: JSON.stringify({ pass, admission_hash: await admissionHash(guest) }) })).status).toBe(200);
    expect((await home.fetch(RELEASE_PATH)).status).toBe(401);
    expect((await home.fetch(RELEASE_PATH, as(guest))).status).toBe(401);
    expect((await home.fetch(RELEASE_PATH, { method: "POST", ...as(owner) })).status).toBe(400);
    expect(await (await home.fetch("/.well-known/om-provider-capabilities")).text()).not.toContain(`"${packageVersion}"`);
  });

  it("a Home without owner admission does not offer it", async () => {
    const open = await startHome();
    try { expect((await open.fetch(RELEASE_PATH)).status).toBe(404); } finally { await open.dispose(); }
  }, 60_000);

  it("a Beacon from before this read is silent, and says its release once the new code is over the same storage", async () => {
    const vars = { OM_ADMISSION: await admissionHash(owner), OM_ADMISSION_REQUIRED: "1" };
    const state = scratch();
    let h = await startHome({ bundle: join(root, "test/__fixtures__/relay-0.1.1-worker.js"), vars, persist: state.dir });
    try {
      expect(await running(h, owner)).toEqual({ kind: "silent" });
      await h.dispose();
      h = await startHome({ vars, persist: state.dir });
      expect(await running(h, owner)).toEqual({ kind: "ok", version: packageVersion });
    } finally { await h.dispose(); state.remove(); }
  }, 120_000);
});
