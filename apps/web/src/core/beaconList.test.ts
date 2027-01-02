// "Your Beacons" (ADR-0470) over a stand-in for Cloudflare's API, behind the real pass-through function, so every call it makes is one
// the pass-through lets through.
import { describe, expect, it } from "vitest";
import { mkRoot, pinOf } from "../../build/testkit";
import { createBeaconList } from "./beaconList";
import { pendingOrigin, readInstallProfile, type PendingStore } from "./cloudflareInstall";
import { routeSignInReturn } from "./cloudflareSetup";
// @ts-expect-error plain JavaScript that ships in the release folder
import { handleSetupCall as passThrough } from "../../../../deploy/cloudflare-pages/functions/cf-setup/[[path]].js";

const handleSetupCall = passThrough as (request: Request, upstream: typeof fetch) => Promise<Response>;
const APP = "https://app.example";
const MAIN = "https://om-relay.mine.workers.dev";
const BACKUP = "https://om-relay-2.mine.workers.dev";
const EXTRA = "om-relay-abcdefgh23456723";
const ACCOUNT = "a".repeat(32);
const OTHER = "b".repeat(32);
const TOKEN = "tok_0123456789abcdefghij";
const profile = (() => {
  const p = readInstallProfile({
    VITE_OM_CF_OAUTH_CLIENT_ID: "om-client", VITE_OM_CF_OAUTH_AUTHORIZE_URL: "https://auth.example/auth", VITE_OM_CF_OAUTH_TOKEN_URL: "https://auth.example/token",
    VITE_OM_CF_OAUTH_REVOKE_URL: "https://auth.example/revoke", VITE_OM_CF_API_URL: "/cf-setup/client/v4", VITE_OM_CF_OAUTH_SCOPES: "a b", VITE_OM_RELAY_RELEASE_URL: `${APP}/relay-release/`,
  }, `${APP}/`);
  if (p === undefined) throw new Error("no profile");
  return p;
})();
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const memStore = (): PendingStore => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } }; };

function rig(w: { used?: readonly string[]; accounts?: string[]; subdomain?: string; refuseDelete?: boolean; scripts?: string[] } = {}) {
  const scripts = new Set(w.scripts ?? ["om-relay", "om-relay-2", EXTRA, "my-site"]);
  const deletes: string[] = [];
  let revoked = 0;
  const answer = (url: string, init: RequestInit): Response => {
    const path = new URL(url).pathname.replace("/client/v4", "");
    if (path === "/accounts") return json({ success: true, result: (w.accounts ?? [ACCOUNT]).map((id) => ({ id, name: id === ACCOUNT ? "Mine" : "Work" })) });
    if (path.endsWith("/workers/subdomain")) return json({ success: true, result: { subdomain: w.subdomain ?? "mine" } });
    if (path.endsWith("/workers/scripts")) return json({ success: true, result: [...scripts].map((id) => ({ id, modified_on: "2026-12-01T00:00:00Z" })) });
    const script = /\/workers\/scripts\/([a-z0-9-]+)$/.exec(path)?.[1];
    if (init.method === "DELETE" && script !== undefined) {
      if (w.refuseDelete === true) return json({ success: false }, 403);
      deletes.push(script);
      scripts.delete(script);
      return json({ success: true, result: null });
    }
    return json({ success: false }, 404);
  };
  const cloudflare = ((url: string, init: RequestInit) => Promise.resolve(answer(url, init))) as typeof fetch;
  const store = memStore();
  let page = `${APP}/`;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (url === "https://auth.example/token") return json({ access_token: TOKEN, token_type: "bearer" });
    if (url === "https://auth.example/revoke") { revoked += 1; return json({}); }
    return handleSetupCall(new Request(url, init), cloudflare);
  }) as typeof fetch;
  const services = createBeaconList({
    profile, store, fetch: fetchFn, trustRoot: { roots: pinOf([mkRoot()]), now: () => 0 }, used: w.used ?? [MAIN, BACKUP], wait: () => Promise.resolve(),
    pageUrl: () => page, go: (u) => { page = `${APP}/?code=c&state=${new URL(u).searchParams.get("state") ?? ""}`; }, clearReturn: () => undefined,
  });
  const open = async () => {
    if (services === undefined) throw new Error("not offered");
    await services.start();
    return services.finish(() => undefined);
  };
  return { services, store, open, scripts, deletes, revoked: () => revoked, page: () => page };
}

describe("Your Beacons", () => {
  it("counts the account's Beacons only, and marks the ones in use", async () => {
    const r = rig();
    const o = await r.open();
    expect(o).toEqual({ kind: "listed", mainElsewhere: false, beacons: [
      { name: "om-relay", changedAt: Date.parse("2026-12-01T00:00:00Z"), use: "main" },
      { name: "om-relay-2", changedAt: Date.parse("2026-12-01T00:00:00Z"), use: "backup" },
      { name: EXTRA, changedAt: Date.parse("2026-12-01T00:00:00Z") },
    ] });
    expect(r.revoked()).toBe(0); // kept while the list is open
    await r.services?.done();
    expect(r.revoked()).toBe(1);
  });

  it("removes an extra one and refuses the ones in use, and any other Worker", async () => {
    const r = rig();
    await r.open();
    for (const name of ["om-relay", "om-relay-2", "my-site"]) expect(await r.services?.remove(name)).toBe("failed");
    expect(r.deletes).toEqual([]);
    expect(await r.services?.remove(EXTRA)).toBe("removed");
    expect(r.deletes).toEqual([EXTRA]);
    await r.services?.done();
    expect(await r.services?.remove(EXTRA)).toBe("failed"); // nothing after the permission is handed back
  });

  it("says so when a removal is refused", async () => {
    const r = rig({ refuseDelete: true });
    await r.open();
    expect(await r.services?.remove(EXTRA)).toBe("failed");
    expect(r.scripts.has(EXTRA)).toBe(true);
  });

  it("another account: the same names are not the ones in use, and the page is told", async () => {
    const o = await rig({ subdomain: "work" }).open();
    expect(o.kind === "listed" && o.mainElsewhere).toBe(true);
    expect(o.kind === "listed" && o.beacons.every((b) => b.use === undefined)).toBe(true);
  });

  it("an address in use that cannot be matched to a Worker: nothing else is offered for removal", async () => {
    const r = rig({ used: [MAIN, "https://beacon.example.org"] });
    const o = await r.open();
    expect(o.kind === "listed" && o.beacons.map((b) => b.use)).toEqual(["main", "unsure", "unsure"]);
    expect(await r.services?.remove(EXTRA)).toBe("failed");
    expect(r.deletes).toEqual([]);
  });

  it("asks which account where the sign-in has several", async () => {
    const r = rig({ accounts: [ACCOUNT, OTHER] });
    expect(await r.open()).toEqual({ kind: "choose_account", accounts: [{ id: ACCOUNT, name: "Mine" }, { id: OTHER, name: "Work" }] });
    const o = await r.services?.finish(() => undefined, ACCOUNT);
    expect(o?.kind).toBe("listed");
  });

  it("is not offered where the main Beacon's address is not one setup makes, and returns to the second screen", async () => {
    expect(rig({ used: ["https://beacon.example.org"] }).services).toBeUndefined();
    const r = rig();
    await r.services?.start();
    expect(pendingOrigin(r.store)).toBe("beacon_list");
    let moved = "";
    const url = new URL(r.page());
    routeSignInReturn(r.store, { href: url.href, pathname: url.pathname, search: url.search }, (u) => { moved = u; });
    expect(moved).toBe(`/settings/beacon/more${url.search}`);
  });
});
