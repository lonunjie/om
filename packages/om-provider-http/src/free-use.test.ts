// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { HomeError, USAGE_PATH, encodeHomeError, parseUsageState } from "@om/home-wire";
import { freeUsePercent, readFreeUse } from "./free-use";

const doc = (worker: number, durable: number, state = "healthy") => ({
  state, billable_overage: "never", budget_remaining: 0, window_starts_at: 0, resets_at: 86_400, profile: "default",
  metrics: [{ name: "worker_requests", used: worker, ceiling: 100_000 }, { name: "durable_object_requests", used: durable, ceiling: 100_000 }],
});
const secret = new Uint8Array(32).fill(7);

function http(reply: () => Response, seen: Request[] = []) {
  return { timeoutMs: 1000, admission: secret, fetch: (i: RequestInfo | URL, init?: RequestInit) => { const r = new Request(i, init); seen.push(r); return Promise.resolve(reply()); } };
}

describe("readFreeUse", () => {
  it("reads the owner's figure with the setup secret in a header, never in the URL", async () => {
    const seen: Request[] = [];
    const r = await readFreeUse("https://b.example", http(() => new Response(JSON.stringify(doc(12_000, 30_000))), seen));
    expect(r.kind).toBe("ok");
    expect(seen[0]?.url).toBe(`https://b.example${USAGE_PATH}`);
    expect(seen[0]?.headers.get("om-admission")).not.toBeNull();
    expect(seen[0]?.headers.get("authorization")).toBeNull();
  });

  it("is unavailable without a setup secret or where the Beacon does not count, and failed otherwise", async () => {
    expect((await readFreeUse("https://b.example", { timeoutMs: 1000, fetch: () => Promise.reject(new Error("never")) })).kind).toBe("unavailable");
    const homeError = (name: "not_found" | "unauthorized", status: number) => () => new Response(encodeHomeError(new HomeError(name)) as BodyInit, { status, headers: { "content-type": "application/cbor" } });
    expect((await readFreeUse("https://b.example", http(homeError("not_found", 404)))).kind).toBe("unavailable");
    expect((await readFreeUse("https://b.example", http(homeError("unauthorized", 401)))).kind).toBe("failed");
    expect((await readFreeUse("https://b.example", http(() => new Response("{}")))).kind).toBe("failed");
    expect((await readFreeUse("https://b.example", http(() => new Response("not json")))).kind).toBe("failed");
  });
});

describe("freeUsePercent", () => {
  it("counts rows written, leaves stored data out, and skips a later metric it does not know", () => {
    const u = parseUsageState({ ...doc(1000, 0), more_metrics: [{ name: "rows_written", used: 45_000, ceiling: 100_000 }, { name: "stored_bytes", used: 4, ceiling: 5 }, { name: "something_later", used: 1, ceiling: 1 }] });
    expect(u.metrics.map((m) => m.name)).toEqual(["worker_requests", "durable_object_requests", "rows_written", "stored_bytes"]);
    expect(freeUsePercent(u)).toBe(45);
  });

  it("takes the worse metric, rounds down and stops at 100", () => {
    expect(freeUsePercent(parseUsageState(doc(12_000, 30_000)))).toBe(30);
    expect(freeUsePercent(parseUsageState(doc(79_999, 0)))).toBe(79);
    expect(freeUsePercent(parseUsageState(doc(130_000, 0, "hard")))).toBe(100);
    expect(freeUsePercent(parseUsageState(doc(0, 0)))).toBe(0);
  });
});
