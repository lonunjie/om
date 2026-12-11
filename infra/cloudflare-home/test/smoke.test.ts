// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHome, type Home } from "./harness";

let home: Home;
beforeAll(async () => { home = await startHome(); }, 120_000);
afterAll(async () => { await home.dispose(); });

describe("smoke", () => {
  it("serves the capabilities document", async () => {
    const r = await home.fetch("/.well-known/om-provider-capabilities");
    expect(r.status).toBe(200);
    const doc = (await r.json()) as { provider_id: string };
    expect(doc.provider_id).toBe("om-test-home");
  });

  it("serves the discovery document naming itself as the directory (ADR-0290)", async () => {
    const r = await home.fetch("/.well-known/om");
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    const doc = (await r.json()) as { om_discovery: number; directory: string; names?: unknown };
    expect(doc.om_discovery).toBe(1);
    expect(new URL(doc.directory).pathname).toBe("/");
    expect(doc.names).toBeUndefined();
    expect((await home.fetch("/.well-known/om", { method: "POST" })).status).toBe(400);
  });
});
