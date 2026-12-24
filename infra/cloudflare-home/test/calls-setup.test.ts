// SPDX-License-Identifier: AGPL-3.0-or-later
// What the app's setup puts on a Beacon for calls (ADR-0381) is what this Home reads: with exactly those settings beside the release's own it
// offers group-call forwarding and TURN leases, and without them neither. The account is a stand-in; no Cloudflare account, app or key is used.
import { afterAll, describe, expect, it } from "vitest";
import { admissionHash } from "@om/home-wire";
import { prepareCalls } from "../../../apps/web/src/core/cloudflareCalls";
import template from "../release/template/wrangler.json" with { type: "json" };
import { startHome, type Home } from "./harness";
import { rand } from "./kit";

const homes: Home[] = [];
afterAll(async () => { await Promise.all(homes.map((h) => h.dispose())); });

describe("setup's settings for calls", () => {
  it("turn both parts on", async () => {
    const made = await prepareCalls((method) => Promise.resolve({ status: 200, body: { success: true, result: method === "GET" ? [] : { uid: "c".repeat(32), secret: "5".repeat(64) } } }), { scopes: ["x"], apiBase: "https://realtime.test/v1", stun: "stun:stun.realtime.test:3478" }, "a".repeat(32), "om-relay", false);
    if (!made.ok) throw new Error("not made");
    const base = { ...template.vars, OM_ADMISSION: await admissionHash(rand(32)) };
    const offers = async (extra: Record<string, string>) => {
      const home = await startHome({ vars: { ...base, ...extra } });
      homes.push(home);
      return (await home.fetch("/.well-known/om-provider-capabilities")).json() as Promise<{ features: string[]; media?: unknown }>;
    };
    const off = await offers({});
    expect(off.features.filter((f) => f.startsWith("om.media."))).toEqual([]);
    const on = await offers(Object.fromEntries(made.bindings.map((b) => [b.name, b.text])));
    expect(on.features).toEqual(expect.arrayContaining(["om.media.sfu.v1", "om.media.turn.v1"]));
    expect(on.media).toEqual({ stun_urls: ["stun:stun.realtime.test:3478"] });
  }, 120_000);
});
