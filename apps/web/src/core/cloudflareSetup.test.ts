import { afterEach, describe, expect, it, vi } from "vitest";
import type { HomeProbeResult } from "@om/ui";
import type { TrustRoot } from "../update/signature";
import * as engine from "./cloudflareInstall";
import { createCloudflareSetup, routeSignInReturn, type CloudflareSetupInput } from "./cloudflareSetup";

afterEach(() => { vi.restoreAllMocks(); });

const ENV: engine.CloudflareInstallEnv = {
  VITE_OM_CF_OAUTH_CLIENT_ID: "om-client",
  VITE_OM_CF_OAUTH_AUTHORIZE_URL: "https://auth.example/oauth2/auth",
  VITE_OM_CF_OAUTH_TOKEN_URL: "https://auth.example/oauth2/token",
  VITE_OM_CF_OAUTH_REVOKE_URL: "https://auth.example/oauth2/revoke",
  VITE_OM_CF_API_URL: "https://api.example/client/v4",
  VITE_OM_CF_OAUTH_SCOPES: "workers-scripts.admin account-settings.read",
  VITE_OM_RELAY_RELEASE_URL: "https://app.example/relay-release/",
};
const readProfile = (): engine.CloudflareInstallProfile => { const p = engine.readInstallProfile(ENV, "https://app.example/"); if (p === undefined) throw new Error("no profile"); return p; };
const profile = readProfile();
const HEX = "ab".repeat(32);
const BASE = "https://om-relay.mine.workers.dev";
const release: engine.VerifiedRelease = { version: "0.4.0", worker: new Uint8Array([1]), config: { compatibility_date: "2026-01-01" } };
const memStore = (): engine.PendingStore => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } }; };
const locked: HomeProbeResult = { kind: "ok", baseUrl: BASE, providerId: "om", health: "healthy", admission: true };

const EXISTING: engine.DeployResult = { kind: "existing", account: { id: "a".repeat(32), name: "Home" }, scripts: ["om-relay"] };

/** A rig with the sign-in page "visited": start() records the authorize address, and the return address carries its state. */
async function rig(origin: "first_run" | "settings", over: Partial<CloudflareSetupInput> = {}) {
  const store = memStore();
  let page = "https://app.example/";
  const calls: string[] = [];
  const fetchFn = vi.fn((url: string) => {
    const u = url;
    calls.push(u);
    if (u === profile.tokenUrl) return Promise.resolve(new Response(JSON.stringify({ access_token: "tok", token_type: "bearer", refresh_token: "dropped" }), { status: 200 }));
    if (u === profile.revokeUrl) return Promise.resolve(new Response("", { status: 200 }));
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as unknown as typeof fetch;
  const save = vi.fn((): Promise<"ok" | "failed"> => Promise.resolve("ok"));
  const probe = vi.fn((): Promise<HomeProbeResult> => Promise.resolve(locked));
  const clearReturn = vi.fn(() => { page = "https://app.example/"; });
  let opened = "";
  const services = createCloudflareSetup({
    profile, origin, store, fetch: fetchFn, trustRoot: {} as TrustRoot, pageUrl: () => page, go: (u) => { opened = u; }, clearReturn,
    prepare: () => Promise.resolve(HEX), probe, save, wait: () => Promise.resolve(), tries: 2, ...over,
  });
  expect(await services.start()).toBe(true);
  const state = new URL(opened).searchParams.get("state") ?? "";
  page = `https://app.example/?code=c0de&state=${state}`;
  return { services, store, calls, save, probe, clearReturn, opened, setPage: (p: string) => { page = p; } };
}

/** A first run whose sign-in met a Beacon that is there already, so a choice is for that one. */
async function meets() {
  const r = await rig("first_run", { checkExisting: () => "new_device" });
  expect((await r.services.finish(() => undefined)).kind).toBe("existing");
  return r;
}
async function signInAgain(r: Awaited<ReturnType<typeof rig>>): Promise<void> {
  await r.services.start();
  const { state } = JSON.parse(r.store.getItem("om-cf-signin-v1") ?? "{}") as { state: string };
  r.setPage(`https://app.example/?code=c1&state=${state}`);
}

describe("Sign in to Cloudflare setup (ADR-0349)", () => {
  it("finishes a return: signs in, verifies the release, deploys with this device's setup value, hands the permission back, and stores the address only after it answered", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    const deploy = vi.spyOn(engine, "deployRelay").mockResolvedValue({ kind: "deployed", baseUrl: BASE, scriptName: "om-relay" });
    const r = await rig("first_run");
    expect(r.opened.startsWith("https://auth.example/oauth2/auth?")).toBe(true);
    expect(r.services.isReturn()).toBe(true);
    const steps: string[] = [];
    const out = await r.services.finish((s) => { steps.push(s); });
    expect(out).toEqual({ kind: "connected", revokeFailed: false });
    expect(steps).toEqual(["signing_in", "release", "deploying", "checking", "saving"]);
    expect(deploy.mock.calls[0]?.[0].token).toBe("tok");
    expect(deploy.mock.calls[0]?.[2]).toBe(HEX);
    expect(r.calls.filter((u) => u === profile.revokeUrl)).toHaveLength(1);
    expect(r.save).toHaveBeenCalledWith(BASE);
    expect(r.clearReturn).toHaveBeenCalledOnce();
    expect(r.services.isReturn()).toBe(false); // the one-time code is out of the address and the pending sign-in is used up
  });

  it("asks for the calls scope only when the build has it, sets it up with the Beacon, and says when the account did not give it (ADR-0381)", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    const deploy = vi.spyOn(engine, "deployRelay").mockResolvedValue({ kind: "deployed", baseUrl: BASE, scriptName: "om-relay", callsOff: true });
    const plain = await rig("first_run");
    expect(new URL(plain.opened).searchParams.get("scope")).toBe("workers-scripts.admin account-settings.read");
    expect(plain.services.asksForCalls).toBeUndefined();
    const calls = { scopes: ["calls-scope"], apiBase: "https://rtc.example/v1" };
    const r = await rig("first_run", { profile: { ...profile, calls } });
    expect(new URL(r.opened).searchParams.get("scope")).toBe("workers-scripts.admin account-settings.read calls-scope");
    expect(r.services.asksForCalls).toBe(true);
    expect(await r.services.finish(() => undefined)).toEqual({ kind: "connected", revokeFailed: false, callsOff: true });
    expect(deploy.mock.calls[0]?.[3]).toMatchObject({ calls });
  });

  it("keeps the permission across a choice of account and hands it back after the deployment", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    const deploy = vi.spyOn(engine, "deployRelay")
      .mockResolvedValueOnce({ kind: "choose_account", accounts: [{ id: "a".repeat(32), name: "Home" }, { id: "b".repeat(32), name: "Work" }] })
      .mockResolvedValueOnce({ kind: "deployed", baseUrl: BASE, scriptName: "om-relay" });
    const r = await rig("first_run");
    expect((await r.services.finish(() => undefined)).kind).toBe("choose_account");
    expect(r.calls.filter((u) => u === profile.revokeUrl)).toHaveLength(0);
    expect(await r.services.finish(() => undefined, "b".repeat(32))).toEqual({ kind: "connected", revokeFailed: false });
    expect(deploy.mock.calls[1]?.[3]).toEqual(expect.objectContaining({ accountId: "b".repeat(32), stopIfPresent: false }));
    expect(r.calls.filter((u) => u === profile.revokeUrl)).toHaveLength(1);
  });

  it("says the browser could not reach the vendor when the first API call gets no answer, and never stores anything", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    vi.spyOn(engine, "deployRelay").mockResolvedValue({ kind: "failed", step: "accounts", status: 0 });
    const r = await rig("first_run");
    expect(await r.services.finish(() => undefined)).toEqual({ kind: "failed", reason: "blocked", revokeFailed: false });
    expect(r.save).not.toHaveBeenCalled();
  });

  it("refuses an unverified release before any deployment and hands the permission back", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: false, reason: "signature_bad" });
    const deploy = vi.spyOn(engine, "deployRelay");
    const r = await rig("first_run");
    expect((await r.services.finish(() => undefined))).toMatchObject({ kind: "failed", reason: "release" });
    expect(deploy).not.toHaveBeenCalled();
    expect(r.calls.filter((u) => u === profile.revokeUrl)).toHaveLength(1);
  });

  it("does not store a delivery service that does not ask for the setup value; a later check stores it once it does", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    vi.spyOn(engine, "deployRelay").mockResolvedValue({ kind: "deployed", baseUrl: BASE, scriptName: "om-relay" });
    const probe = vi.fn((): Promise<HomeProbeResult> => Promise.resolve({ ...locked, admission: false }));
    const r = await rig("first_run", { probe });
    expect(await r.services.finish(() => undefined)).toEqual({ kind: "not_answering", baseUrl: BASE, revokeFailed: false });
    expect(probe).toHaveBeenCalledTimes(2);
    expect(r.save).not.toHaveBeenCalled();
    probe.mockResolvedValue(locked);
    expect(await r.services.check(BASE, () => undefined)).toEqual({ kind: "connected", revokeFailed: false });
  });

  it("a sign-in declined on the vendor's page stores nothing", async () => {
    const r = await rig("first_run");
    r.setPage(`https://app.example/?error=access_denied&state=${new URL(r.opened).searchParams.get("state") ?? ""}`);
    expect(await r.services.finish(() => undefined)).toEqual({ kind: "failed", reason: "declined", revokeFailed: false, detail: "access_denied" });
  });

  it("a sign-in page that refuses OM's request without asking the person (scope not allowed for the client) says so, not that they declined", async () => {
    const r = await rig("first_run");
    r.setPage(`https://app.example/?error=invalid_scope&state=${new URL(r.opened).searchParams.get("state") ?? ""}`);
    expect(r.services.isReturn()).toBe(true);
    expect(await r.services.finish(() => undefined)).toEqual({ kind: "failed", reason: "refused", revokeFailed: false, detail: "invalid_scope" });
    expect(r.clearReturn).toHaveBeenCalledOnce();
  });

  it("updates to a newer version before leaving for the sign-in page, then starts the sign-in by itself once, never updating twice", async () => {
    const store = memStore();
    const go = vi.fn();
    let fresh = true;
    const freshen = vi.fn(() => Promise.resolve(fresh));
    const make = () => createCloudflareSetup({ profile, origin: "first_run", store, fetch, trustRoot: {} as TrustRoot, pageUrl: () => "https://app.example/", go, clearReturn: () => undefined, prepare: () => Promise.resolve(HEX), probe: () => Promise.resolve(locked), save: () => Promise.resolve("ok"), freshen });
    const before = make();
    expect(before.startPending?.()).toBe(false);
    expect(await before.start()).toBe(true);
    expect(go).not.toHaveBeenCalled(); // the page reloads into the newer version instead
    const after = make(); // the reloaded page
    expect(after.startPending?.()).toBe(true);
    expect(make().startPending?.()).toBe(true); // read only until the sign-in starts
    expect(createCloudflareSetup({ ...{ profile, store, fetch, trustRoot: {} as TrustRoot, pageUrl: () => "https://app.example/", go, clearReturn: () => undefined, prepare: () => Promise.resolve(HEX), probe: () => Promise.resolve(locked), save: () => Promise.resolve("ok") }, origin: "settings" }).startPending?.()).toBe(false); // another screen's press
    expect(await after.start()).toBe(true);
    expect(freshen).toHaveBeenCalledOnce(); // a release that keeps offering itself cannot loop
    expect(go).toHaveBeenCalledOnce();
    expect(String(go.mock.calls[0]?.[0])).toMatch(/^https:\/\/auth\.example\/oauth2\/auth\?/);
    expect(after.startPending?.()).toBe(false);
    // Nothing newer: straight to the sign-in page.
    fresh = false;
    expect(await make().start()).toBe(true);
    expect(go).toHaveBeenCalledTimes(2);
  });

  it("a check for a newer version that fails is the same as nothing newer", async () => {
    const go = vi.fn();
    const s = createCloudflareSetup({ profile, origin: "first_run", store: memStore(), fetch, trustRoot: {} as TrustRoot, pageUrl: () => "https://app.example/", go, clearReturn: () => undefined, prepare: () => Promise.resolve(HEX), probe: () => Promise.resolve(locked), save: () => Promise.resolve("ok"), freshen: () => Promise.reject(new Error("offline")) });
    expect(await s.start()).toBe(true);
    expect(go).toHaveBeenCalledOnce();
  });

  it("a return whose pending sign-in is gone (another window, already used) is still first run's return: it says why, never page one again", async () => {
    const at = (page: string) => createCloudflareSetup({ profile, origin: "first_run", store: memStore(), fetch, trustRoot: {} as TrustRoot, pageUrl: () => page, go: () => undefined, clearReturn: () => undefined, prepare: () => Promise.resolve(HEX), probe: () => Promise.resolve(locked), save: () => Promise.resolve("ok") });
    const refused = at("https://app.example/?error=invalid_scope&state=s");
    expect(refused.isReturn()).toBe(true);
    expect(await refused.finish(() => undefined)).toEqual({ kind: "failed", reason: "refused", revokeFailed: false, detail: "invalid_scope" });
    const code = at("https://app.example/?code=c&state=s");
    expect(code.isReturn()).toBe(true);
    expect(await code.finish(() => undefined)).toEqual({ kind: "failed", reason: "expired", revokeFailed: false });
  });

  it("a return started in Settings is not first run's, and is moved to Settings > Message delivery before the app reads it", async () => {
    const r = await rig("settings");
    expect(r.services.isReturn()).toBe(true);
    const firstRun = createCloudflareSetup({ profile, origin: "first_run", store: r.store, fetch, trustRoot: {} as TrustRoot, pageUrl: () => "https://app.example/?code=c&state=s", go: () => undefined, clearReturn: () => undefined, prepare: () => Promise.resolve(HEX), probe: () => Promise.resolve(locked), save: () => Promise.resolve("ok") });
    expect(firstRun.isReturn()).toBe(false);
    const replace = vi.fn();
    routeSignInReturn(r.store, { href: "https://app.example/?code=c&state=s", pathname: "/", search: "?code=c&state=s" }, replace);
    expect(replace).toHaveBeenCalledWith("/settings/beacon?code=c&state=s");
  });

  it("says the account already has a Beacon, hands the permission back and stores nothing; after a choice the next sign-in does not ask (ADR-0376)", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    const deploy = vi.spyOn(engine, "deployRelay").mockImplementation((_a, _r, _h, opts) => Promise.resolve(opts?.stopIfPresent === true ? EXISTING : { kind: "deployed", baseUrl: BASE, scriptName: "om-relay-2" }));
    const r = await rig("first_run", { checkExisting: () => "new_device" });
    expect(await r.services.finish(() => undefined)).toEqual({ kind: "existing", guest: false, revokeFailed: false });
    expect(r.calls.filter((u) => u === profile.revokeUrl)).toHaveLength(1);
    expect(r.save).not.toHaveBeenCalled();
    expect(r.services.chosen?.()).toBeUndefined();

    r.services.choose?.("separate");
    let opened = "";
    const again = createCloudflareSetup({
      profile, origin: "first_run", store: r.store, fetch: (() => Promise.resolve(new Response(JSON.stringify({ access_token: "tok" }), { status: 200 }))),
      trustRoot: {} as TrustRoot, pageUrl: () => `https://app.example/?code=c&state=${new URL(opened).searchParams.get("state") ?? ""}`, go: (u) => { opened = u; }, clearReturn: () => undefined,
      prepare: () => Promise.resolve(HEX), probe: () => Promise.resolve(locked), save: r.save, checkExisting: () => "new_device",
    });
    await again.start();
    expect((await again.finish(() => undefined)).kind).toBe("connected");
    expect(deploy.mock.calls[1]?.[3]).toEqual(expect.objectContaining({ stopIfPresent: false }));
    expect(again.chosen?.()).toBe("separate"); // first run then opens on making a new account
    again.forgetChoice?.();
    expect(again.chosen?.()).toBeUndefined();
  });

  it("recovery and starting over act on the Beacon that is there, and a second try after \"start over\" deletes nothing (ADR-0377)", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    const deploy = vi.spyOn(engine, "deployRelay").mockImplementation((_a, _r, _h, opts) => Promise.resolve(opts?.stopIfPresent === true ? EXISTING : { kind: "deployed", baseUrl: BASE, scriptName: "om-relay" }));
    const run = async (choice: "recover" | "start_over") => {
      const r = await meets();
      r.services.choose?.(choice);
      await signInAgain(r);
      await r.services.finish(() => undefined);
    };
    const confirmed = { accountId: "a".repeat(32), script: "om-relay" };
    await run("recover");
    expect(deploy.mock.calls.at(-1)?.[3]).toEqual(expect.objectContaining({ stopIfPresent: false, replace: expect.objectContaining({ mode: "new_secret", confirmed }) as unknown }));
    await run("start_over");
    expect(deploy.mock.calls.at(-1)?.[3]).toEqual(expect.objectContaining({ replace: expect.objectContaining({ mode: "start_over", confirmed }) as unknown }));

    const r = await meets();
    r.services.choose?.("start_over");
    await signInAgain(r);
    await r.services.finish(() => undefined);
    await signInAgain(r);
    await r.services.finish(() => undefined);
    expect(deploy.mock.calls.at(-1)?.[3]).toEqual(expect.objectContaining({ replace: expect.objectContaining({ mode: "new_secret", script: "om-relay" }) as unknown }));
  });

  it("asks again, naming both, when the second sign-in is for another account, and only a yes to that one goes on", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    const WORK = "b".repeat(32);
    const deploy = vi.spyOn(engine, "deployRelay").mockImplementation((_a, _r, _h, opts) => Promise.resolve(
      opts?.stopIfPresent === true ? EXISTING
        : opts?.replace?.confirmed?.accountId === WORK && opts.replace.confirmed.script === "om-relay" ? { kind: "deployed", baseUrl: BASE, scriptName: "om-relay" }
          : { kind: "confirm", account: { id: WORK, name: "Work" }, script: "om-relay" }));
    const ask = { kind: "confirm_other", action: "start_over", accountId: WORK, script: "om-relay", here: { account: "Work", script: "om-relay" }, before: { account: "Home", script: "om-relay" } };
    const r = await meets();
    r.services.choose?.("start_over");
    await signInAgain(r);
    const revoked = () => r.calls.filter((u) => u === profile.revokeUrl).length;
    expect(await r.services.finish(() => undefined)).toEqual(ask);
    expect(revoked()).toBe(1); // the permission is kept for the answer
    // No: the permission goes back, and the first choice still stands for its own account.
    expect(await r.services.decline?.()).toEqual({ kind: "failed", reason: "not_confirmed", revokeFailed: false });
    expect(revoked()).toBe(2);
    await signInAgain(r);
    expect(await r.services.finish(() => undefined)).toEqual(ask);
    expect((await r.services.finish(() => undefined, WORK, "om-relay", true)).kind).toBe("connected");
    expect(deploy.mock.calls.at(-1)?.[3]).toEqual(expect.objectContaining({ replace: expect.objectContaining({ mode: "start_over", confirmed: { accountId: WORK, script: "om-relay" } }) as unknown }));
  });

  it("says when the old Beacon is gone and the new one is not finished, and when a change may have happened", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    const deploy = vi.spyOn(engine, "deployRelay").mockImplementation((_a, _r, _h, opts) => { if (opts?.stopIfPresent === true) return Promise.resolve(EXISTING); opts?.replace?.deleting?.("om-relay"); return Promise.resolve({ kind: "failed", step: "upload", status: 403 }); });
    const over = await meets();
    over.services.choose?.("start_over");
    await signInAgain(over);
    expect(await over.services.finish(() => undefined)).toEqual({ kind: "failed", reason: "deleted_not_made", revokeFailed: false });
    deploy.mockResolvedValue({ kind: "failed", step: "upload", status: 0 });
    const lost = await rig("first_run");
    lost.services.choose?.("recover");
    expect(await lost.services.finish(() => undefined)).toEqual({ kind: "failed", reason: "maybe_changed", revokeFailed: false });
  });

  it("asks a guest, and not someone adding a backup", async () => {
    vi.spyOn(engine, "fetchVerifiedRelease").mockResolvedValue({ ok: true, release });
    const deploy = vi.spyOn(engine, "deployRelay").mockResolvedValue(EXISTING);
    const guest = await rig("settings", { checkExisting: () => "guest" });
    expect(await guest.services.finish(() => undefined)).toEqual({ kind: "existing", guest: true, revokeFailed: false });
    deploy.mockResolvedValue({ kind: "deployed", baseUrl: BASE, scriptName: "om-relay-2" });
    const backup = await rig("settings", { checkExisting: () => undefined });
    await backup.services.finish(() => undefined);
    expect(deploy.mock.calls[1]?.[3]).toEqual(expect.objectContaining({ stopIfPresent: false }));
  });
});
