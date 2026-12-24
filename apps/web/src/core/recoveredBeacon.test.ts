// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createMemorySecretStore, pendingAdmissionHash, adoptAdmission } from "@om/provider-http";
import { createRecoveredBeacon } from "./recoveredBeacon";

const BASE = "https://om-relay.mine.workers.dev";
const OLD = "a1".repeat(32);
const NEWER = "b2".repeat(32);

async function rig() {
  const secrets = createMemorySecretStore();
  await pendingAdmissionHash(secrets);
  await adoptAdmission(secrets, BASE);
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
  const net = { up: true, devices: [] as { admission_hash: string; admitted_at: number }[], removed: [] as string[] };
  const fetchFn = ((url: string, init: RequestInit) => {
    if (!net.up) return Promise.reject(new Error("offline"));
    if (init.method === "GET") return Promise.resolve(new Response(JSON.stringify({ devices: net.devices }), { status: 200 }));
    net.removed.push(url.slice(url.lastIndexOf("/") + 1));
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as unknown as typeof fetch;
  return { net, m, beacon: createRecoveredBeacon({ secrets, fetch: fetchFn, store }) };
}

describe("after recovery the Beacon admits no earlier device (ADR-0377)", () => {
  it("ends every admission it lists, and then has nothing left to do", async () => {
    const { net, m, beacon } = await rig();
    net.devices = [{ admission_hash: OLD, admitted_at: 1 }];
    expect(await beacon.start(BASE)).toBe(true);
    expect(net.removed).toEqual([OLD]);
    expect(m.size).toBe(0);
  });

  it("finishes later when offline, leaving a device linked after the recovery alone", async () => {
    const { net, beacon } = await rig();
    net.up = false;
    expect(await beacon.start(BASE)).toBe(false);
    net.up = true;
    net.devices = [{ admission_hash: OLD, admitted_at: 1 }, { admission_hash: NEWER, admitted_at: Math.floor(Date.now() / 1000) + 60 }];
    expect(await beacon.finish()).toBe(true);
    expect(net.removed).toEqual([OLD]);
  });
});
