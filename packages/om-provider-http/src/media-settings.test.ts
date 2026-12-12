// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { ADMISSION_HEADER, HomeError, MEDIA_SETTINGS_PATH, encodeHomeError, toBase64Url } from "@om/home-wire";
import { createMediaSettingsClient } from "./media-settings";

const BASE = "https://home.example";
const secret = new Uint8Array(32).fill(7);
const state = { past_allowance: "end", used_bytes: 5, budget_bytes: 900_000_000, resets_at: 1_800_000_000 };

const cbor = (name: "not_found" | "unauthorized"): Response =>
  new Response(encodeHomeError(new HomeError(name)) as Uint8Array<ArrayBuffer>, { status: name === "not_found" ? 404 : 401, headers: { "content-type": "application/cbor" } });

describe("createMediaSettingsClient", () => {
  it("reads and saves with the owner's admission secret, GET included", async () => {
    const seen: Request[] = [];
    const client = createMediaSettingsClient(BASE, {
      timeoutMs: 1000, admission: secret,
      fetch: async (i, init) => {
        const req = new Request(i, init);
        seen.push(req);
        const sent = req.method === "PUT" ? JSON.parse(await req.text()) as Record<string, unknown> : {};
        return new Response(JSON.stringify({ ...state, ...sent }));
      },
    });
    expect(await client.read()).toEqual({ kind: "ok", state: { pastAllowance: "end", monthlyLimitUsd: 0, usedBytes: 5, budgetBytes: 900_000_000, resetsAt: 1_800_000_000 } });
    expect(await client.save({ pastAllowance: "pay", monthlyLimitUsd: 3 })).toMatchObject({ kind: "ok", state: { pastAllowance: "pay", monthlyLimitUsd: 3 } });
    expect(seen.map((r) => [r.method, new URL(r.url).pathname, r.headers.get(ADMISSION_HEADER)])).toEqual([
      ["GET", MEDIA_SETTINGS_PATH, toBase64Url(secret)], ["PUT", MEDIA_SETTINGS_PATH, toBase64Url(secret)],
    ]);
    expect(seen[1]?.headers.get("content-type")).toBe("application/json");
  });

  it("never asks without a secret, hides a Home with no allowance, and fails on anything else", async () => {
    let calls = 0;
    const none = createMediaSettingsClient(BASE, { timeoutMs: 1000, fetch: () => { calls++; return Promise.resolve(new Response("{}")); } });
    expect(await none.read()).toEqual({ kind: "unavailable" });
    expect(calls).toBe(0);
    const answer = (r: () => Response) => createMediaSettingsClient(BASE, { timeoutMs: 1000, admission: secret, fetch: () => Promise.resolve(r()) });
    expect(await answer(() => cbor("not_found")).read()).toEqual({ kind: "unavailable" });
    expect(await answer(() => cbor("unauthorized")).read()).toEqual({ kind: "failed" });
    expect(await answer(() => new Response(JSON.stringify({ ...state, past_allowance: "maybe" }))).read()).toEqual({ kind: "failed" });
    expect(await answer(() => new Response("<html>", { status: 502 })).read()).toEqual({ kind: "failed" });
    expect(await createMediaSettingsClient(BASE, { timeoutMs: 1000, admission: secret, fetch: () => Promise.reject(new Error("offline")) }).read()).toEqual({ kind: "failed" });
  });
});
