// "Update your Beacon" (ADR-0358) end to end over a stand-in for Cloudflare's API: a really signed release (throwaway root), the real
// pass-through function in front of the API (so every call the update makes is one it lets through), and a stand-in Beacon that runs
// whatever was uploaded last.
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { CloudflareSetupOutcome } from "@om/ui";
import type { RunningRelease } from "@om/provider-http";
import { NOW, delegate, mkOnline, mkRoot, pinOf, signWith } from "../../build/testkit";
import type { BundleManifest } from "../update/manifest";
import { beaconCallsCopy, beaconStorageCopy, beaconRepairCopy, beaconUpdateCopy, onboardingCopy } from "../copy/en";
import { createBeaconCalls, createBeaconRepair, createBeaconStorage, createBeaconUpdate } from "./beaconUpdate";
import { pendingOrigin, readInstallProfile, relayAddress, updateMetadata, type PendingStore, type RelayConfig } from "./cloudflareInstall";
import { routeSignInReturn } from "./cloudflareSetup";
// @ts-expect-error plain JavaScript that ships in the release folder
import { handleSetupCall as passThrough } from "../../../../deploy/cloudflare-pages/functions/cf-setup/[[path]].js";

const handleSetupCall = passThrough as (request: Request, upstream: typeof fetch) => Promise<Response>;
const APP = "https://app.example";
const BEACON = "https://om-relay-2.mine.workers.dev";
const MINE = "a".repeat(32);
const OTHER = "b".repeat(32);
const TOKEN = "tok_0123456789abcdefghij";
const readProfile = () => {
  const p = readInstallProfile({
    VITE_OM_CF_OAUTH_CLIENT_ID: "om-client", VITE_OM_CF_OAUTH_AUTHORIZE_URL: "https://auth.example/auth", VITE_OM_CF_OAUTH_TOKEN_URL: "https://auth.example/token",
    VITE_OM_CF_OAUTH_REVOKE_URL: "https://auth.example/revoke", VITE_OM_CF_API_URL: "/cf-setup/client/v4", VITE_OM_CF_OAUTH_SCOPES: "a b", VITE_OM_RELAY_RELEASE_URL: `${APP}/relay-release/`,
  }, `${APP}/`);
  if (p === undefined) throw new Error("no profile");
  return p;
};
const ROOT = mkRoot();
const ONLINE = mkOnline();
const DELEGATION = delegate({ roots: [ROOT], online: ONLINE });
const TRUST = { roots: pinOf([ROOT]), now: () => NOW };
const WORKER = new TextEncoder().encode("export default {};");
const CONFIG = {
  main: "relay/worker.js", no_bundle: true, compatibility_date: "2026-06-01", vars: { OM_ADMISSION_REQUIRED: "1" },
  durable_objects: { bindings: [{ name: "QUEUES", class_name: "MailboxQueue" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["MailboxQueue"] }, { tag: "v2", new_sqlite_classes: ["BlobSpool"] }, { tag: "v3", new_sqlite_classes: ["GuestRegistry"] }],
} satisfies RelayConfig & Record<string, unknown>;
const manifestOf = (version: string) => signWith({
  format: "om.relay-release/1", version, worker: "relay/worker.js", files: [{ path: "relay/worker.js", sha256: createHash("sha256").update(WORKER).digest("hex"), bytes: WORKER.byteLength }],
  config: { wrangler: CONFIG, package: {} }, createdFrom: { gitCommit: "abc" }, signature: null,
} as unknown as BundleManifest, DELEGATION, ONLINE);
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const memStore = (): PendingStore => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } }; };

interface World {
  running?: RunningRelease;
  tag?: string | undefined;
  newest?: string;
  manifest?: unknown;
  accounts?: { id: string; subdomain: string; status?: number }[];
  /** What the API answers the upload; `lost`: it is applied but no answer comes back. */
  upload?: "ok" | "refused" | "lost";
  /** The Beacon keeps answering with the old code after the upload. */
  slow?: boolean;
  /** Press "Repair" instead of "Update". */
  repair?: boolean;
  /** Press "Turn on help for calls"; `asks`: this build asks for it in every sign-in. */
  calls?: boolean;
  asks?: boolean;
  /** The account gives neither the app nor the key. */
  noCalls?: boolean;
  /** Press "Set up file storage"; `noStorage`: the account gives no bucket. */
  storage?: boolean;
  noStorage?: boolean;
  /** The Beacon was removed from the account. */
  gone?: boolean;
}
function rig(w: World = {}) {
  let running: RunningRelease = w.running ?? { kind: "silent" };
  const newest = w.newest ?? "0.5.0";
  const calls: string[] = [];
  const uploads: Record<string, unknown>[] = [];
  let revoked = 0;
  let helps: boolean | undefined = false;
  let keeps: boolean | undefined = false;
  const accounts = w.accounts ?? [{ id: OTHER, subdomain: "work" }, { id: MINE, subdomain: "mine" }];
  const cloudflare = (async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.cloudflare.com/client/v4", "");
    calls.push(`${init.method ?? "GET"} ${path}`);
    if (path === "/accounts?per_page=50") return json({ success: true, result: accounts.map((a) => ({ id: a.id, name: a.subdomain })) });
    const a = accounts.find((x) => path.startsWith(`/accounts/${x.id}/workers/`));
    if (a?.status !== undefined) return json({ success: false }, a.status);
    if (path.endsWith("/workers/subdomain")) return json({ success: true, result: { subdomain: a?.subdomain } });
    if (path.endsWith("/workers/scripts")) return json({ success: true, result: [{ id: "my-site" }, { id: "om-relay", migration_tag: "v1" }, ...(w.gone === true ? [] : [{ id: "om-relay-2", ...("tag" in w ? { migration_tag: w.tag } : { migration_tag: "v2" }) }])] });
    if (path.endsWith("/settings")) return json({ success: true, result: { bindings: [{ name: "OM_ADMISSION", type: "secret_text" }] } });
    if (path.endsWith("/r2/buckets")) return w.noStorage === true ? json({ success: false, errors: [{ code: 10042 }] }, 403) : json({ success: true, result: {} });
    if (path.includes("/realtime/")) return init.method === "GET" ? json({ success: true, result: [] }) : w.noCalls === true ? json({ success: false }, 403) : json({ success: true, result: { uid: "c".repeat(32), secret: "5".repeat(64) } }, 201);
    if (init.method === "PUT") {
      if (w.upload === "refused") return json({ success: false }, 400);
      const form = await new Response(init.body, { headers: init.headers ?? {} }).formData();
      uploads.push(JSON.parse(await (form.get("metadata") as File).text()) as Record<string, unknown>);
      expect(new Uint8Array(await (form.get("worker.js") as File).arrayBuffer())).toEqual(WORKER);
      if (w.slow !== true && JSON.stringify(uploads.at(-1)).includes("OM_REALTIME_APP_TOKEN")) helps = true;
      if (w.slow !== true && JSON.stringify(uploads.at(-1)).includes("OM_STORE")) keeps = true;
      if (w.slow !== true) running = { kind: "ok", version: newest };
      if (w.upload === "lost") throw new Error("connection lost");
      return json({ success: true, result: {} });
    }
    return json({ success: false }, 404);
  }) as unknown as typeof fetch;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (url === `${APP}/relay-release/relay-manifest.json`) return json(w.manifest ?? manifestOf(newest));
    if (url === `${APP}/relay-release/relay/worker.js`) return new Response(WORKER);
    if (url === "https://auth.example/token") return json({ access_token: TOKEN, token_type: "bearer" });
    if (url === "https://auth.example/revoke") { revoked++; return new Response(null, { status: 200 }); }
    return handleSetupCall(new Request(url, init), cloudflare);
  }) as unknown as typeof fetch;
  const store = memStore();
  let page = `${APP}/`;
  const base = readProfile();
  let scope = "";
  const update = (w.repair === true ? createBeaconRepair : w.calls === true ? createBeaconCalls : w.storage === true ? createBeaconStorage : createBeaconUpdate)({
    profile: { ...base, ...(w.calls === true || w.asks === true ? { calls: { scopes: ["calls-scope"], apiBase: "https://rtc.example/v1" } } : {}), ...(w.storage === true ? { storage: { scopes: ["r2-scope"] } } : {}) }, helpsCalls: () => Promise.resolve(helps), keepsFiles: () => Promise.resolve(keeps), store, fetch: fetchFn, trustRoot: TRUST, baseUrl: BEACON, pageUrl: () => page, clearReturn: () => { page = `${APP}/`; },
    go: (u) => { scope = new URL(u).searchParams.get("scope") ?? ""; page = `${APP}/?code=c0de&state=${new URL(u).searchParams.get("state") ?? ""}`; }, running: () => Promise.resolve(running), wait: () => Promise.resolve(), tries: 2,
  });
  if (update === undefined) throw new Error("not offered");
  const run = async (): Promise<CloudflareSetupOutcome> => { expect(await update.signIn.start()).toBe(true); expect(update.signIn.isReturn()).toBe(true); return update.signIn.finish(() => undefined); };
  return { update, run, calls, uploads, store, revoked: () => revoked, setRunning: (r: RunningRelease) => { running = r; }, setHelps: (h: boolean | undefined) => { helps = h; }, scope: () => scope, page: () => page };
}
const puts = (calls: readonly string[]): string[] => calls.filter((c) => !c.startsWith("GET "));

describe("when the card shows", () => {
  it("only for a newer signed release, and never when the Beacon cannot be asked", async () => {
    const offered = async (w: World) => rig(w).update.available();
    expect(await offered({ running: { kind: "silent" } })).toBe(true);
    expect(await offered({ running: { kind: "ok", version: "0.4.9" } })).toBe(true);
    expect(await offered({ running: { kind: "ok", version: "0.5.0" } })).toBe(false);
    expect(await offered({ running: { kind: "ok", version: "0.10.0" } })).toBe(false);
    expect(await offered({ running: { kind: "failed" } })).toBe(false);
    expect(await offered({ running: { kind: "silent" }, newest: "0.4.0" })).toBe(false); // that release could not confirm itself afterwards
    expect(await offered({ manifest: { ...manifestOf("0.5.0"), version: "0.9.0" } })).toBe(false);
  });

  it("only for an address the setup makes", () => {
    expect(relayAddress(BEACON)).toEqual({ scriptName: "om-relay-2", subdomain: "mine" });
    expect(relayAddress("https://om-relay-abcdefgh234567qr.mine.workers.dev")).toEqual({ scriptName: "om-relay-abcdefgh234567qr", subdomain: "mine" });
    for (const other of ["om-relay-abcdefgh234567q", "om-relay-abcdefgh234567qrs", "om-relay-abcdefgh234567q1", "om-relay-10"]) expect(relayAddress(`https://${other}.mine.workers.dev`), other).toBeUndefined();
    for (const other of ["https://home.example", "https://my-site.mine.workers.dev", "https://om-relay.mine.workers.dev.evil.example", "http://om-relay.mine.workers.dev", "https://om-relay.a.b.workers.dev", "https://om-relay.mine.workers.dev:8443", "nope"]) expect(relayAddress(other), other).toBeUndefined();
  });
});

describe("updating", () => {
  it("finds the Beacon's own account, replaces only its code, keeps the setup value unread, hands the permission back, and is done when the Beacon says so", async () => {
    const r = rig();
    expect(await r.run()).toEqual({ kind: "connected", revokeFailed: false });
    expect(puts(r.calls)).toEqual([`PUT /accounts/${MINE}/workers/scripts/om-relay-2`]);
    expect(r.uploads[0]).toEqual({
      main_module: "worker.js", compatibility_date: "2026-06-01", observability: { enabled: false },
      bindings: [{ type: "durable_object_namespace", name: "QUEUES", class_name: "MailboxQueue" }, { type: "plain_text", name: "OM_ADMISSION_REQUIRED", text: "1" }],
      keep_bindings: ["secret_text", "secret_key", "plain_text", "json", "r2_bucket"],
      migrations: { old_tag: "v2", new_tag: "v3", steps: [{ new_sqlite_classes: ["GuestRegistry"] }] },
    });
    expect(r.revoked()).toBe(1);
    expect(await r.update.available()).toBe(false);
  });

  it("an upload whose answer was lost is settled by asking the Beacon; a refused one changed nothing", async () => {
    expect(await rig({ upload: "lost" }).run()).toMatchObject({ kind: "connected" });
    const refused = rig({ upload: "refused" });
    expect(await refused.run()).toEqual({ kind: "failed", reason: "deploy", revokeFailed: false });
    expect(refused.revoked()).toBe(1);
  });

  it("changes nothing for another account's sign-in, and does not call an unreadable account the wrong one", async () => {
    const wrong = rig({ accounts: [{ id: OTHER, subdomain: "work" }] });
    expect(await wrong.run()).toEqual({ kind: "failed", reason: "wrong_account", revokeFailed: false });
    const down = rig({ accounts: [{ id: MINE, subdomain: "mine", status: 503 }] });
    expect(await down.run()).toEqual({ kind: "failed", reason: "deploy", revokeFailed: false });
    for (const r of [wrong, down]) { expect(puts(r.calls)).toEqual([]); expect(r.revoked()).toBe(1); }
  });

  it("changes nothing when the stored data is not this release's to take over, the release is not signed, or the Beacon refuses this device", async () => {
    for (const w of [{ tag: "v9" }, { tag: undefined }] satisfies World[]) {
      const r = rig(w);
      expect(await r.run()).toEqual({ kind: "failed", reason: "cannot_update", revokeFailed: false });
      expect(puts(r.calls)).toEqual([]);
    }
    const unsigned = rig({ manifest: { ...manifestOf("0.5.0"), version: "0.9.0" } });
    expect(await unsigned.run()).toMatchObject({ kind: "failed", reason: "release" });
    const refused = rig({ running: { kind: "failed" } });
    expect(await refused.run()).toMatchObject({ kind: "failed", reason: "cannot_update" });
    for (const r of [unsigned, refused]) { expect(r.calls).toEqual([]); expect(r.revoked()).toBe(1); }
  });

  it("never puts an older or equal release over the Beacon, even if the sign-in was already under way", async () => {
    const r = rig({ running: { kind: "ok", version: "0.6.0" } });
    expect(await r.run()).toEqual({ kind: "connected", revokeFailed: false });
    expect(r.calls).toEqual([]);
  });

  it("says it is not confirmed when the Beacon does not report the new release yet, and Check again settles it without a sign-in", async () => {
    const r = rig({ slow: true });
    expect(await r.run()).toEqual({ kind: "not_answering", baseUrl: BEACON, revokeFailed: false });
    r.setRunning({ kind: "ok", version: "0.5.0" });
    expect(await r.update.signIn.check(BEACON, () => undefined)).toEqual({ kind: "connected", revokeFailed: false });
    expect(r.revoked()).toBe(1);
  });
});

describe("repairing a Beacon that does not answer", () => {
  const down = { running: { kind: "unreachable" }, repair: true } as const;

  it("is offered only when the Beacon gives no answer twice and OM's own site can be read", async () => {
    const offered = async (w: World) => rig({ repair: true, ...w }).update.available();
    expect(await offered(down)).toBe(true);
    for (const running of [{ kind: "ok", version: "0.4.9" }, { kind: "silent" }, { kind: "failed" }] satisfies RunningRelease[]) expect(await offered({ running })).toBe(false);
    expect(await offered({ ...down, manifest: {} })).toBe(false);
    expect(await offered({ ...down, newest: "0.4.0" })).toBe(false);
    expect(await rig({ running: { kind: "unreachable" } }).update.available()).toBe(false); // the update card stays away
  });

  it("puts the newest signed release in place in the same way as an update, and is done when the Beacon answers", async () => {
    const r = rig(down);
    expect(await r.run()).toEqual({ kind: "connected", revokeFailed: false });
    expect(puts(r.calls)).toEqual([`PUT /accounts/${MINE}/workers/scripts/om-relay-2`]);
    expect(r.uploads[0]).toMatchObject({ keep_bindings: ["secret_text", "secret_key", "plain_text", "json", "r2_bucket"], migrations: { old_tag: "v2", new_tag: "v3" } });
    expect(JSON.stringify(r.uploads[0])).not.toContain("OM_ADMISSION\"");
    expect(r.revoked()).toBe(1);
    expect(await r.update.available()).toBe(false);
  });

  it("never goes below the newest release this device saw it run; the same one again is fine", async () => {
    const r = rig({ ...down, running: { kind: "ok", version: "0.6.0" } });
    await r.update.available();
    r.setRunning({ kind: "unreachable" });
    expect(await r.update.available()).toBe(false);
    expect(await r.run()).toMatchObject({ kind: "failed", reason: "cannot_update" });
    expect(r.calls).toEqual([]);
    const same = rig({ ...down, running: { kind: "ok", version: "0.5.0" } });
    await same.update.available();
    same.setRunning({ kind: "unreachable" });
    expect(await same.run()).toMatchObject({ kind: "connected" });
    expect(same.uploads).toHaveLength(1);
  });

  it("changes nothing when it came back by itself, refuses this device, is in another account, was removed, or holds newer data", async () => {
    const back = rig({ repair: true, running: { kind: "ok", version: "0.5.0" } });
    expect(await back.run()).toEqual({ kind: "connected", revokeFailed: false });
    const cases = [
      [{ repair: true, running: { kind: "failed" } }, "cannot_update"], [{ ...down, accounts: [{ id: OTHER, subdomain: "work" }] }, "wrong_account"],
      [{ ...down, gone: true }, "cannot_update"], [{ ...down, tag: "v9" }, "cannot_update"],
    ] satisfies [World, string][];
    for (const [w, reason] of cases) {
      const r = rig(w);
      expect(await r.run()).toEqual({ kind: "failed", reason, revokeFailed: false });
      expect(puts(r.calls)).toEqual([]);
      expect(r.revoked()).toBe(1);
    }
    expect(puts(back.calls)).toEqual([]);
  });

  it("a return from an Update sign-in never repairs", async () => {
    const r = rig({ running: { kind: "unreachable" } });
    expect(await r.run()).toMatchObject({ kind: "failed", reason: "cannot_update" });
    expect(r.calls).toEqual([]);
    const p = rig(down);
    await p.update.signIn.start();
    expect(pendingOrigin(p.store)).toBe("beacon_repair");
  });

  it("does not claim success while the Beacon stays silent", async () => {
    expect((await rig({ ...down, slow: true }).run()).kind).toBe("not_answering");
  });

  it("says what a repair does not fix, and never that a silent Beacon keeps working", () => {
    expect(beaconRepairCopy.body).toMatch(/free use ran out.*won't help/);
    expect(beaconRepairCopy.signIn.permission).toMatch(/While it repairs.*every Worker.*so the repair passes/);
    for (const text of [beaconRepairCopy.signIn.intro, beaconRepairCopy.signIn.notAnswering, ...Object.values(beaconRepairCopy.signIn.failed)]) expect(text).not.toMatch(/keeps working|Other ways/);
  });
});

describe("help for calls (ADR-0381)", () => {
  const same = { calls: true, running: { kind: "ok", version: "0.5.0" } } as const;

  it("is offered only on a Beacon that runs the newest release and says it has no such help", async () => {
    expect(await rig(same).update.available()).toBe(true);
    for (const helps of [true, undefined]) {
      const r = rig(same);
      r.setHelps(helps);
      expect(await r.update.available()).toBe(false);
    }
    for (const running of [{ kind: "ok", version: "0.4.9" }, { kind: "ok", version: "0.6.0" }, { kind: "silent" }, { kind: "failed" }, { kind: "unreachable" }] satisfies RunningRelease[]) expect(await rig({ calls: true, running }).update.available()).toBe(false);
  });

  it("puts the same release in place with the new secrets, and is done when the Beacon says it helps", async () => {
    const r = rig(same);
    expect(await r.run()).toEqual({ kind: "connected", revokeFailed: false });
    expect(r.scope()).toBe("a b calls-scope");
    expect(JSON.stringify(r.uploads[0])).toContain("OM_REALTIME_TURN_KEY_TOKEN");
    expect(r.revoked()).toBe(1);
    expect(await r.update.available()).toBe(false);
    expect((await rig({ ...same, slow: true }).run()).kind).toBe("not_answering");
  });

  it("changes nothing when the account refuses", async () => {
    const r = rig({ ...same, noCalls: true });
    expect(await r.run()).toEqual({ kind: "failed", reason: "calls_refused", revokeFailed: false });
    expect(r.uploads).toEqual([]);
    expect(r.revoked()).toBe(1);
  });

  it("comes with an ordinary update, which goes through without it; a repair does not ask for it", async () => {
    const r = rig({ asks: true });
    expect(await r.run()).toEqual({ kind: "connected", revokeFailed: false });
    expect(JSON.stringify(r.uploads[0])).toContain("OM_REALTIME_APP_TOKEN");
    expect(await rig({ asks: true, noCalls: true }).run()).toEqual({ kind: "connected", revokeFailed: false, callsOff: true });
    // The answer to the upload was lost, but not what the account said about calls.
    expect(await rig({ asks: true, noCalls: true, upload: "lost" }).run()).toEqual({ kind: "connected", revokeFailed: false, callsOff: true });
    expect(await rig({ asks: true, upload: "lost" }).run()).toEqual({ kind: "connected", revokeFailed: false });
    const repair = rig({ asks: true, repair: true, running: { kind: "unreachable" } });
    expect(await repair.run()).toEqual({ kind: "connected", revokeFailed: false });
    expect(repair.scope()).toBe("a b");
    expect(repair.calls.some((c) => c.includes("realtime"))).toBe(false);
  });

  it("says what Cloudflare learns and which way the keys go, wherever it is offered", () => {
    for (const text of [onboardingCopy.relay.cloudflare.signIn.calls, beaconCallsCopy.signIn.intro]) {
      expect(text).toMatch(/Cloudflare sees your internet address and when you call/);
      expect(text).toMatch(/keys.*pass through OM's website/);
    }
  });

  it("says it uses the person's own account and never offers to pay", () => {
    expect(beaconCallsCopy.signIn.permission).toMatch(/While it does this.*every Worker.*so this passes/);
    expect(beaconCallsCopy.signIn.failed.calls_refused).toMatch(/nothing changed.*OM never adds them/);
    for (const line of [beaconCallsCopy.heading, beaconCallsCopy.done, beaconCallsCopy.signIn.line]) expect(line.endsWith(".")).toBe(false);
  });
});

describe("files on the Beacon (ADR-0425)", () => {
  const same = { storage: true, asks: true, running: { kind: "ok", version: "0.5.0" } } as const;

  it("puts the same release in place with the person's own bucket, and asks for nothing about calls", async () => {
    const r = rig(same);
    expect(await r.update.available()).toBe(true);
    expect(await r.run()).toEqual({ kind: "connected", revokeFailed: false });
    expect(r.scope()).toBe("a b r2-scope");
    expect(r.uploads[0]?.bindings).toContainEqual({ type: "r2_bucket", name: "OM_STORE", bucket_name: "om-files-om-relay-2" });
    expect(r.calls.some((c) => c.includes("realtime"))).toBe(false);
    expect(await r.update.available()).toBe(false);
    expect(r.revoked()).toBe(1);
  });

  it("changes nothing where the account gives no bucket", async () => {
    const r = rig({ ...same, noStorage: true });
    expect(await r.run()).toEqual({ kind: "failed", reason: "storage_refused", revokeFailed: false });
    expect(r.uploads).toEqual([]);
    expect(r.revoked()).toBe(1);
  });

  it("lands on the screen the card is on, and says what it may cost and what the permission covers", async () => {
    const r = rig(same);
    await r.update.signIn.start();
    const u = new URL(r.page());
    const replace = vi.fn();
    routeSignInReturn(r.store, u, replace);
    expect(replace).toHaveBeenCalledWith(`/settings/beacon/more${u.search}`);
    expect(beaconStorageCopy.body).toContain("Cloudflare may ask for a payment card");
    expect(beaconStorageCopy.signIn.permission).toMatch(/every storage bucket in your account/);
  });
});

describe("what an update may do to stored data", () => {
  it("sends no migration when none is pending, and refuses any step that is not a new SQLite class", () => {
    expect(updateMetadata(CONFIG, "v3")).not.toHaveProperty("migrations");
    for (const step of [{ deleted_classes: ["MailboxQueue"] }, { renamed_classes: [{ from: "A", to: "B" }] }, { transferred_classes: [] }, { new_classes: ["X"] }]) {
      expect(updateMetadata({ ...CONFIG, migrations: [...CONFIG.migrations, { tag: "v4", ...step }] }, "v3")).toBeNull();
    }
    expect(updateMetadata({ ...CONFIG, migrations: [{ tag: "v1", deleted_classes: ["Old"] }, { tag: "v2", new_sqlite_classes: ["B"] }] }, "v1")).not.toBeNull(); // already applied: not run again
  });
});

describe("the way back from the sign-in page", () => {
  it("lands on Settings > Your Beacon, and only the update card takes it", async () => {
    const r = rig();
    await r.update.signIn.start();
    expect(pendingOrigin(r.store)).toBe("beacon_update");
    const u = new URL(r.page());
    const replace = vi.fn();
    routeSignInReturn(r.store, u, replace);
    expect(replace).toHaveBeenCalledWith(`/settings/beacon${u.search}`);
  });
});

describe("words", () => {
  it("says the permission covers the whole account, and never that nothing changed when that is not known", () => {
    expect(beaconUpdateCopy.signIn.permission).toMatch(/every Worker .* in your account, not only OM's/);
    expect(beaconUpdateCopy.signIn.intro).toMatch(/Nobody independent has checked it yet/); // ADR-0133 section 2: said while no transparency monitor exists
    expect(beaconUpdateCopy.signIn.notAnswering).not.toMatch(/nothing was changed/);
    for (const line of [beaconUpdateCopy.heading, beaconUpdateCopy.done, beaconUpdateCopy.signIn.line]) expect(line.endsWith(".")).toBe(false);
    for (const text of Object.values(beaconUpdateCopy.signIn.failed)) expect(text).not.toMatch(/Other ways/);
  });
});
