// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { adoptAdmission, createMemorySecretStore, parseProviderUrl, pendingAdmissionHash, readAdmission } from "@om/provider-http";
import { clearGuest, readGuest, writeGuest } from "../join/guest";
import { readInstallProfile, type PendingStore } from "./cloudflareInstall";
import { createLeaving, within, type LeavingInput, type Unfinished } from "./leaving";

const BASE = "https://om-relay.mine.workers.dev";
const BACKUP = "https://om-relay.other.workers.dev";
const A = "a1".repeat(32), B = "b2".repeat(32), OLD = "c3".repeat(32);
const NONE: Unfinished = { untold: false, channels: 0, mailboxes: 0, devices: { ended: 0, failed: 0, unread: false, unsure: 0 } };
const FINE = { othersHere: 0, friendUntold: false, copyHere: false, whose: "mine" } as const;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A guest's row; `days`: how far away the end of the 30-day grant is. */
const guest = (state: string, days: number) => ({ guest_id: "9".repeat(32), state, redeemed_at: 1, expires_at: Math.floor(Date.now() / 1000) + days * 86_400 });

async function rig(o: { backup?: boolean; readonly calls?: boolean } = {}) {
  const secrets = createMemorySecretStore();
  for (const b of [BASE, ...(o.backup === true ? [BACKUP] : [])]) { await pendingAdmissionHash(secrets); await adoptAdmission(secrets, b); }
  const net = { up: true, main: 200, sent: [] as string[], refuse: "", scripts: ["om-relay"], guests: [guest("live", 20), guest("expired", -40), guest("removed", -31)] as unknown[] | undefined };
  const fetchFn = ((url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    net.sent.push(`${init.method ?? "GET"} ${u.host}${u.pathname}${u.search}`);
    if (!net.up) return Promise.reject(new Error("offline"));
    if (u.host === "auth.example") return Promise.resolve(u.pathname === "/token" ? json({ access_token: "t" }) : json({}));
    if (u.host === "api.example") {
      if (init.method === "DELETE") { net.scripts = []; return Promise.resolve(json({ success: true })); }
      if (u.pathname === "/v4/accounts") return Promise.resolve(json({ success: true, result: [{ id: "a".repeat(32), name: "Mine" }] }));
      return Promise.resolve(json({ success: true, result: u.pathname.endsWith("subdomain") ? { subdomain: "mine" } : net.scripts.map((id) => ({ id })) }));
    }
    if (net.main !== 200) return Promise.resolve(json({}, net.main));
    if (init.method === "DELETE") return Promise.resolve(new Response(null, { status: net.refuse !== "" && url.endsWith(net.refuse) ? 503 : 204 }));
    if (u.pathname === "/v1/devices") return Promise.resolve(json({ devices: [{ admission_hash: A, state: "live" }, { admission_hash: B, state: "live" }, { admission_hash: OLD, state: "removed" }] }));
    if (net.guests === undefined) return Promise.resolve(json({}, 404));
    return Promise.resolve(json(net.guests));
  }) as unknown as typeof fetch;
  const m = new Map<string, string>();
  const store: PendingStore = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } };
  const home = (u: string) => { const c = parseProviderUrl(u); if (c === undefined) throw new Error("url"); return { config: c, leaving: false }; };
  const page = { url: "https://app.example/" };
  const profile = readInstallProfile({ VITE_OM_CF_OAUTH_CLIENT_ID: "x", VITE_OM_CF_OAUTH_AUTHORIZE_URL: "https://auth.example/a", VITE_OM_CF_OAUTH_TOKEN_URL: "https://auth.example/token", VITE_OM_CF_OAUTH_REVOKE_URL: "https://auth.example/r", VITE_OM_CF_API_URL: "https://api.example/v4", VITE_OM_CF_OAUTH_SCOPES: "s", VITE_OM_RELAY_RELEASE_URL: "https://app.example/r", ...(o.calls === true ? { VITE_OM_CF_OAUTH_CALLS_SCOPES: "c", VITE_OM_CF_CALLS_API_URL: "https://rtc.example/v1" } : {}) }, page.url);
  if (profile === undefined) throw new Error("profile");
  const input: LeavingInput = {
    env: { indexedDB: new IDBFactory(), fetch: fetchFn }, set: { source: "chosen", homes: [home(BASE), ...(o.backup === true ? [home(BACKUP)] : [])] }, secrets, store, reconnect: () => undefined, wait: () => Promise.resolve(),
    signIn: { profile, store, fetch: fetchFn, trustRoot: { roots: { keys: {}, threshold: 1 }, allowUnsignedDev: false }, pageUrl: () => page.url, clearReturn: () => { page.url = "https://app.example/"; }, go: (to) => { page.url = `https://app.example/?code=c&state=${new URL(to).searchParams.get("state") ?? ""}`; } },
  };
  return { net, m, secrets, leaving: () => createLeaving(input) };
}

afterEach(() => { clearGuest(); });

it("never waits for ever on something that does not answer", async () => {
  expect(await within(1, new Promise<string>(() => undefined), "late")).toBe("late");
  expect(await within(1000, Promise.resolve("in time"), "late")).toBe("in time");
  expect(await within(1000, Promise.reject(new Error("no")), "late")).toBe("late");
});

describe("who uses the Beacon", () => {
  it("counts live guests and devices with the main secret; offline is unknown, and a refused secret is a shared Beacon", async () => {
    const r = await rig();
    expect(await r.leaving().look()).toEqual({ whose: "mine", guests: 1, devices: 2 });
    r.net.up = false;
    expect(await r.leaving().look()).toEqual({ whose: "mine", guests: null, devices: null });
    r.net.up = true; r.net.main = 401;
    expect(await r.leaving().look()).toEqual({ whose: "shared", guests: null, devices: null });
  });
});

describe("guests who may still have a mailbox there", () => {
  it("counts a removed or expired guest until the 30 days are over", async () => {
    const r = await rig();
    r.net.guests = [guest("expired", -29), guest("removed", 10), guest("removed", -5), guest("expired", -31)];
    expect(await r.leaving().look()).toEqual({ whose: "mine", guests: 3, devices: 2 });
  });
  it("does not take \"not found\" for nobody: a Beacon that stopped hosting guests answers so too", async () => {
    const r = await rig();
    r.net.guests = undefined;
    expect(await r.leaving().look()).toEqual({ whose: "mine", guests: null, devices: 2 });
  });
});

describe("ending the other devices", () => {
  it("ends every live admission, says which stayed, and leaves them alone when another profile here uses the Beacon", async () => {
    const r = await rig();
    expect(await r.leaving().endDevices(0)).toEqual({ ended: 2, failed: 0, unread: false, unsure: 0 });
    expect(r.net.sent.filter((s) => s.startsWith("DELETE"))).toEqual([A, B].map((h) => `DELETE om-relay.mine.workers.dev/v1/devices/${h}`));
    r.net.refuse = B;
    expect(await r.leaving().endDevices(0)).toEqual({ ended: 1, failed: 1, unread: false, unsure: 0 });
    r.net.sent.length = 0;
    expect(await r.leaving().endDevices(1)).toEqual({ ended: 0, failed: 0, unread: false, unsure: 2 });
    expect(r.net.sent.some((s) => s.startsWith("DELETE"))).toBe(false);
    r.net.up = false;
    expect((await r.leaving().endDevices(0)).unread).toBe(true);
  });
});

describe("a guest who deletes the profile", () => {
  it("gives the place back without claiming to have moved, and forgets the friend's Beacon", async () => {
    const r = await rig();
    writeGuest({ beacon: BASE, since: 1, name: "Maya" });
    expect(await r.leaving().look()).toEqual({ whose: "friend", guests: null, devices: null });
    expect(await r.leaving().leaveFriend(1)).toBe(true); // another profile here still uses it
    expect(readGuest()).not.toBeNull();
    expect(await r.leaving().leaveFriend(0)).toBe(true);
    expect(r.net.sent).toContain("DELETE om-relay.mine.workers.dev/v1/sponsorship/self");
    expect(readGuest()).toBeNull();
    expect(await readAdmission(r.secrets, BASE)).toBeUndefined();
  });
});

describe("the record of what is left", () => {
  it("is kept for the person's own Beacon, and otherwise only when something is left", async () => {
    const r = await rig({ backup: true });
    const l = r.leaving();
    l.record(NONE, { ...FINE, othersHere: 1 });
    l.record(NONE, { ...FINE, whose: "friend" });
    expect(l.read()).toBeUndefined();
    l.record({ ...NONE, channels: 1 }, { ...FINE, othersHere: 1 });
    expect(l.read()).toMatchObject({ channels: 1, othersHere: 1 });
    l.record(NONE, FINE);
    expect(l.read()).toMatchObject({ baseUrl: BASE, whose: "mine", backups: [BACKUP] });
    l.clear();
    expect(l.read()).toBeUndefined();
  });
});

describe("Remove my Beacon too", () => {
  it("says it asks for the calls permission only while the build does", async () => {
    expect((await rig()).leaving().removal?.(BASE)).not.toHaveProperty("asksForCalls");
    expect((await rig({ calls: true })).leaving().removal?.(BASE)?.asksForCalls).toBe(true);
  });
  it("survives the sign-in, removes it, and forgets its secret and what was noted about it only then", async () => {
    const r = await rig();
    r.m.set("om-cf-made-v1", "[]");
    r.leaving().record(NONE, FINE);
    const before = r.leaving().removal?.(BASE);
    expect(before?.isReturn()).toBe(false);
    expect(await before?.start()).toBe(true);
    // The page loads afresh.
    const after = r.leaving().removal?.(BASE);
    expect(after?.isReturn()).toBe(true);
    expect(await readAdmission(r.secrets, BASE)).toBeDefined();
    expect(await after?.finish(() => undefined)).toEqual({ kind: "removed", revokeFailed: false });
    expect(r.leaving().read()?.removed).toBe(true);
    expect(await readAdmission(r.secrets, BASE)).toBeUndefined();
    expect(r.m.has("om-cf-made-v1")).toBe(false);
  });
  it("keeps everything when the sign-in is for another account or the address is not one setup makes", async () => {
    const r = await rig({ backup: true });
    const l = r.leaving().removal?.(BACKUP);
    await l?.start();
    expect(await l?.finish(() => undefined)).toEqual({ kind: "failed", reason: "wrong_account", revokeFailed: false });
    expect(r.net.scripts).toEqual(["om-relay"]);
    expect(await readAdmission(r.secrets, BACKUP)).toBeDefined();
    expect(r.leaving().removal?.("https://home.example")).toBeUndefined();
  });
});
