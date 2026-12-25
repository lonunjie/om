import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { NOW, delegate, mkOnline, mkRoot, pinOf, signWith } from "../../build/testkit";
import type { BundleManifest } from "../update/manifest";
import type { TrustRoot } from "../update/signature";
import { beginSignIn, deployRelay, fetchVerifiedRelease, finishSignIn, isSignInReturn, signInErrorDetail, pkceChallenge, readInstallProfile, removeRelay, revokeToken, uploadMetadata, type CloudflareInstallEnv, type PendingStore, type ReplaceBeacon, type VerifiedRelease } from "./cloudflareInstall";

const ENV: CloudflareInstallEnv = {
  VITE_OM_CF_OAUTH_CLIENT_ID: "om-client",
  VITE_OM_CF_OAUTH_AUTHORIZE_URL: "https://auth.example/oauth2/auth",
  VITE_OM_CF_OAUTH_TOKEN_URL: "https://auth.example/oauth2/token",
  VITE_OM_CF_OAUTH_REVOKE_URL: "https://auth.example/oauth2/revoke",
  VITE_OM_CF_API_URL: "https://api.example/client/v4/",
  VITE_OM_CF_OAUTH_SCOPES: "workers-scripts.admin account-settings.read",
  VITE_OM_RELAY_RELEASE_URL: "https://app.example/relay/0.3.0",
};
const APP = "https://app.example/?x=1#y";
const profile = () => { const p = readInstallProfile(ENV, APP); if (p === undefined) throw new Error("no profile"); return p; };
const memStore = (): PendingStore & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); } }; };
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("profile", () => {
  it("is offered only when every piece is set and every endpoint is https; the redirect is this app's page without query or fragment", () => {
    const p = profile();
    expect(p.redirectUri).toBe("https://app.example/");
    expect(p.apiBase).toBe("https://api.example/client/v4");
    expect(p.releaseBase).toBe("https://app.example/relay/0.3.0/");
    expect(readInstallProfile({ ...ENV, VITE_OM_CF_OAUTH_CLIENT_ID: undefined }, APP)).toBeUndefined(); // not registered yet: only the deploy-button path
    expect(readInstallProfile({ ...ENV, VITE_OM_CF_OAUTH_TOKEN_URL: "http://auth.example/token" }, APP)).toBeUndefined();
    expect(readInstallProfile({ ...ENV, VITE_OM_CF_API_URL: "https://u:p@api.example" }, APP)).toBeUndefined();
    expect(readInstallProfile({ ...ENV, VITE_OM_CF_OAUTH_SCOPES: " " }, APP)).toBeUndefined();
    expect(readInstallProfile({ ...ENV, VITE_OM_RELAY_RELEASE_URL: undefined }, APP)).toBeUndefined();
    expect(readInstallProfile(ENV, "http://app.example/")).toBeUndefined();
  });

  it("takes a path on the app's own origin as the API base (ADR-0353: the web app's setup pass-through), and nothing looser", () => {
    expect(readInstallProfile({ ...ENV, VITE_OM_CF_API_URL: "/cf-setup/client/v4" }, APP)?.apiBase).toBe("https://app.example/cf-setup/client/v4");
    expect(readInstallProfile({ ...ENV, VITE_OM_CF_API_URL: "/cf-setup/client/v4" }, "http://localhost:5173/")?.apiBase).toBe("http://localhost:5173/cf-setup/client/v4");
    for (const bad of ["//evil.example/client/v4", "cf-setup/client/v4", "/cf-setup/../x", "/cf-setup?x=1"]) {
      expect(readInstallProfile({ ...ENV, VITE_OM_CF_API_URL: bad }, APP)).toBeUndefined();
    }
  });
});

describe("sign-in (Authorization Code + PKCE, public client)", () => {
  it("opens the sign-in page with an S256 challenge of a fresh verifier, and finishes with an access token only", async () => {
    const store = memStore();
    const url = new URL(await beginSignIn(profile(), store, NOW));
    const pending = JSON.parse(store.m.get("om-cf-signin-v1") ?? "{}") as { verifier: string; state: string };
    expect(url.origin + url.pathname).toBe("https://auth.example/oauth2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code", client_id: "om-client", redirect_uri: "https://app.example/", scope: "workers-scripts.admin account-settings.read",
      state: pending.state, code_challenge: await pkceChallenge(pending.verifier), code_challenge_method: "S256",
    });
    expect(url.searchParams.has("client_secret")).toBe(false);
    expect(pending.state.length).toBeGreaterThanOrEqual(8); // Cloudflare refuses a state shorter than 8 characters
    const back = `https://app.example/?code=abc&state=${pending.state}`;
    expect(isSignInReturn(back)).toBe(true);
    const seen: { url: string; body: string }[] = [];
    const fetchFn = ((u: string, init: RequestInit) => { seen.push({ url: u, body: init.body as string }); return Promise.resolve(json({ access_token: "tok", token_type: "bearer", refresh_token: "never-kept", expires_in: 3600 })); }) as unknown as typeof fetch;
    expect(await finishSignIn(profile(), store, back, fetchFn, NOW + 60_000)).toEqual({ ok: true, token: "tok" });
    expect(seen[0]?.url).toBe("https://auth.example/oauth2/token");
    expect(Object.fromEntries(new URLSearchParams(seen[0]?.body))).toEqual({ grant_type: "authorization_code", code: "abc", redirect_uri: "https://app.example/", client_id: "om-client", code_verifier: pending.verifier });
    expect(store.m.size).toBe(0); // the verifier is gone; nothing of the grant is stored
  });

  it("refuses a return that is not this tab's (wrong state), a declined consent, a stale sign-in and a missing one", async () => {
    const never = (() => Promise.reject(new Error("must not be called"))) as unknown as typeof fetch;
    const store = memStore();
    await beginSignIn(profile(), store, NOW);
    expect(await finishSignIn(profile(), store, "https://app.example/?code=abc&state=other", never, NOW)).toEqual({ ok: false, reason: "state_mismatch" });
    expect(await finishSignIn(profile(), store, "https://app.example/?code=abc&state=other", never, NOW)).toEqual({ ok: false, reason: "no_pending" }); // one try only
    await beginSignIn(profile(), store, NOW);
    const st = (JSON.parse(store.m.get("om-cf-signin-v1") ?? "{}") as { state: string }).state;
    expect(await finishSignIn(profile(), store, `https://app.example/?error=access_denied&state=${st}`, never, NOW)).toEqual({ ok: false, reason: "declined", detail: "access_denied" });
    await beginSignIn(profile(), store, NOW);
    const st2 = (JSON.parse(store.m.get("om-cf-signin-v1") ?? "{}") as { state: string }).state;
    expect(await finishSignIn(profile(), store, `https://app.example/?code=abc&state=${st2}`, never, NOW + 31 * 60_000)).toEqual({ ok: false, reason: "expired" });
    // A return whose pending entry is gone is still a return: the page says to start again instead of showing page one as if nothing happened.
    expect(isSignInReturn("https://app.example/?code=abc&state=x")).toBe(true);
    expect(isSignInReturn("https://app.example/?state=x")).toBe(false);
    expect(isSignInReturn("https://app.example/")).toBe(false);
  });

  it("an error from the sign-in page that never asked the person (OM's client is not allowed that scope) is a refusal, not a decline", async () => {
    const never = (() => Promise.reject(new Error("must not be called"))) as unknown as typeof fetch;
    const store = memStore();
    for (const error of ["invalid_scope", "invalid_client", "unauthorized_client", "invalid_request"]) {
      await beginSignIn(profile(), store, NOW);
      const st = (JSON.parse(store.m.get("om-cf-signin-v1") ?? "{}") as { state: string }).state;
      const back = `https://app.example/?error=${error}&error_description=The+OAuth+2.0+Client+is+not+allowed+to+request+scope&state=${st}`;
      expect(isSignInReturn(back)).toBe(true);
      expect(await finishSignIn(profile(), store, back, never, NOW)).toEqual({ ok: false, reason: "refused", detail: `${error}: The OAuth 2.0 Client is not allowed to request scope` });
    }
    expect(store.m.size).toBe(0);
  });

  it("what the sign-in page said is kept for Details, made safe: no links, nothing token-like, no control characters, short", () => {
    expect(signInErrorDetail("invalid_scope", null)).toBe("invalid_scope");
    expect(signInErrorDetail("Bad Code!", "x")).toBe("unknown_error: x");
    const d = signInErrorDetail("invalid_request", "Bad\u0000 request see https://dash.example/x?code=abc for help, id eyJhbGciOiJIUzI1NiJ9.abcdefghijklmnop\u202e");
    expect(d).toBe("invalid_request: Bad request see [link] for help, id [removed]");
    expect(signInErrorDetail("server_error", "a ".repeat(400)).length).toBeLessThanOrEqual("server_error: ".length + 300);
  });

  it("a token answer that is not a bearer access token fails; revoke posts the token to the revoke endpoint", async () => {
    const store = memStore();
    await beginSignIn(profile(), store, NOW);
    const st = (JSON.parse(store.m.get("om-cf-signin-v1") ?? "{}") as { state: string }).state;
    const bad = (() => Promise.resolve(json({ token_type: "mac", access_token: "x" }))) as unknown as typeof fetch;
    expect(await finishSignIn(profile(), store, `https://app.example/?code=abc&state=${st}`, bad, NOW)).toEqual({ ok: false, reason: "token_failed" });
    const seen: string[] = [];
    const rev = ((u: string, init: RequestInit) => { seen.push(`${u} ${init.body as string}`); return Promise.resolve(new Response(null, { status: 200 })); }) as unknown as typeof fetch;
    expect(await revokeToken(profile(), "tok", rev)).toBe(true);
    expect(seen[0]).toBe("https://auth.example/oauth2/revoke token=tok&token_type_hint=access_token&client_id=om-client");
  });
});

// A throwaway root -> delegation -> online key chain, as the web release tests use.
const ROOT = mkRoot();
const ONLINE = mkOnline();
const DELEGATION = delegate({ roots: [ROOT], online: ONLINE });
const TRUST: TrustRoot = { roots: pinOf([ROOT]), now: () => NOW };
const WORKER = new TextEncoder().encode("export default { fetch() { return new Response('om'); } };");
const WRANGLER = {
  main: "relay/worker.js", no_bundle: true, compatibility_date: "2026-06-01", workers_dev: true,
  vars: { OM_PROVIDER_ID: "om-reference-home", OM_ADMISSION_REQUIRED: "1" },
  durable_objects: { bindings: [{ name: "QUEUES", class_name: "MailboxQueue" }, { name: "BLOBS", class_name: "BlobSpool" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["MailboxQueue"] }, { tag: "v2", new_sqlite_classes: ["BlobSpool"] }],
};
const relayManifest = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: "om.relay-release/1", version: "0.3.0", worker: "relay/worker.js",
  files: [{ path: "relay/worker.js", sha256: createHash("sha256").update(WORKER).digest("hex"), bytes: WORKER.byteLength }],
  config: { wrangler: WRANGLER, package: {} }, createdFrom: { gitCommit: "abc" }, signature: null, ...over,
});
const signed = (m: Record<string, unknown>): BundleManifest => signWith(m as unknown as BundleManifest, DELEGATION, ONLINE);
const releaseFetch = (manifest: unknown, worker: Uint8Array = WORKER): typeof fetch => ((u: string) => {
  if (u === "https://app.example/relay/0.3.0/relay-manifest.json") return Promise.resolve(json(manifest));
  if (u === "https://app.example/relay/0.3.0/relay/worker.js") return Promise.resolve(new Response(worker as BodyInit));
  return Promise.resolve(new Response(null, { status: 404 }));
}) as unknown as typeof fetch;

describe("the signed relay release", () => {
  it("accepts a release the pinned root's chain signs, with the Worker's exact digest and size", async () => {
    const r = await fetchVerifiedRelease(profile(), releaseFetch(signed(relayManifest())), TRUST);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.release.version).toBe("0.3.0"); expect(Array.from(r.release.worker)).toEqual(Array.from(WORKER)); }
  });
  it("refuses unsigned, tampered, wrongly configured and differently signed releases", async () => {
    expect(await fetchVerifiedRelease(profile(), releaseFetch(relayManifest()), TRUST)).toEqual({ ok: false, reason: "signature_unsigned" });
    expect(await fetchVerifiedRelease(profile(), releaseFetch({ ...signed(relayManifest()), version: "0.3.1" }), TRUST)).toEqual({ ok: false, reason: "signature_bad_signature" });
    expect(await fetchVerifiedRelease(profile(), releaseFetch(signed(relayManifest()), new TextEncoder().encode("evil")), TRUST)).toEqual({ ok: false, reason: "worker_mismatch" });
    expect(await fetchVerifiedRelease(profile(), releaseFetch(signed(relayManifest({ config: { wrangler: { ...WRANGLER, vars: { OM_ADMISSION: "x" } }, package: {} } }))), TRUST)).toEqual({ ok: false, reason: "config_unexpected" });
    expect(await fetchVerifiedRelease(profile(), releaseFetch(signed(relayManifest({ config: { wrangler: { ...WRANGLER, no_bundle: false }, package: {} } }))), TRUST)).toEqual({ ok: false, reason: "config_unexpected" });
    const other = mkRoot();
    expect((await fetchVerifiedRelease(profile(), releaseFetch(signed(relayManifest())), { roots: pinOf([other]), now: () => NOW })).ok).toBe(false);
    expect(await fetchVerifiedRelease(profile(), releaseFetch({ format: "nope" }), TRUST)).toEqual({ ok: false, reason: "manifest_malformed" });
  });
});

describe("deployment into the person's own account", () => {
  const RELEASE: VerifiedRelease = { version: "0.3.0", worker: WORKER, config: WRANGLER };
  const HEX = "ab".repeat(32);
  const ACCT = "0123456789abcdef0123456789abcdef";

  it("uploads the signed configuration with the setup value as a secret binding and every migration step", () => {
    expect(uploadMetadata(RELEASE.config, HEX)).toEqual({
      main_module: "worker.js", compatibility_date: "2026-06-01",
      bindings: [
        { type: "durable_object_namespace", name: "QUEUES", class_name: "MailboxQueue" },
        { type: "durable_object_namespace", name: "BLOBS", class_name: "BlobSpool" },
        { type: "plain_text", name: "OM_PROVIDER_ID", text: "om-reference-home" },
        { type: "plain_text", name: "OM_ADMISSION_REQUIRED", text: "1" },
        { type: "secret_text", name: "OM_ADMISSION", text: HEX },
      ],
      migrations: { new_tag: "v2", steps: [{ new_sqlite_classes: ["MailboxQueue"] }, { new_sqlite_classes: ["BlobSpool"] }] },
      observability: { enabled: false },
    });
  });

  type Call = { method: string; path: string; auth: string | null; body: unknown };
  const api = (routes: (c: Call) => Response | undefined) => {
    const calls: Call[] = [];
    const fetchFn = ((u: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const c: Call = { method: init.method ?? "GET", path: u.replace("https://api.example/client/v4", ""), auth: headers.get("authorization"), body: init.body };
      calls.push(c);
      return Promise.resolve(routes(c) ?? json({ success: false, errors: [{ code: 7003 }] }, 404));
    }) as unknown as typeof fetch;
    return { calls, fetchFn };
  };

  it("makes the workers.dev name when the account has none, never reuses a script name, uploads and turns it on", async () => {
    const { calls, fetchFn } = api((c) => {
      if (c.path === "/accounts?per_page=50") return json({ success: true, result: [{ id: ACCT, name: "Majal's account" }] });
      if (c.path.endsWith("/workers/subdomain") && c.method === "GET") return json({ success: false, errors: [{ code: 10007 }] }, 404);
      if (c.path.endsWith("/workers/subdomain") && c.method === "PUT") return json({ success: true, result: { subdomain: "om-k2x9q" } });
      if (c.path.endsWith("/workers/scripts") && c.method === "GET") return json({ success: true, result: [{ id: "om-relay" }, { id: "my-site" }] });
      if (/\/workers\/scripts\/om-relay-[a-z2-7]{16}$/.test(c.path) && c.method === "PUT") return json({ success: true, result: {} });
      if (/\/workers\/scripts\/om-relay-[a-z2-7]{16}\/subdomain$/.test(c.path) && c.method === "POST") return json({ success: true, result: { enabled: true } });
      return undefined;
    });
    const r = await deployRelay({ apiBase: "https://api.example/client/v4", token: "tok", fetch: fetchFn }, RELEASE, HEX, { randomName: () => "om-k2x9q" });
    const name = r.kind === "deployed" ? r.scriptName : "";
    expect(name).toMatch(/^om-relay-[a-z2-7]{16}$/);
    expect(r).toEqual({ kind: "deployed", scriptName: name, baseUrl: `https://${name}.om-k2x9q.workers.dev` });
    expect(calls.every((c) => c.auth === "Bearer tok")).toBe(true);
    expect(calls.some((c) => c.method === "PUT" && c.path.endsWith("/scripts/om-relay"))).toBe(false); // the existing Worker is left alone
    const upload = calls.find((c) => c.method === "PUT" && c.path.endsWith(`/scripts/${name}`));
    const form = upload?.body as FormData;
    expect(JSON.parse(await (form.get("metadata") as Blob).text())).toEqual(uploadMetadata(RELEASE.config, HEX));
    const file = form.get("worker.js") as File;
    expect(file.type).toBe("application/javascript+module");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(WORKER);
    expect(JSON.parse(String(calls.at(-1)?.body))).toEqual({ enabled: true, previews_enabled: false });
  });

  it("asks which account when there are several, and stops with the step that failed", async () => {
    const two = api((c) => (c.path === "/accounts?per_page=50" ? json({ success: true, result: [{ id: ACCT, name: "A" }, { id: "f".repeat(32), name: "B" }] }) : undefined));
    expect(await deployRelay({ apiBase: "https://api.example/client/v4", token: "t", fetch: two.fetchFn }, RELEASE, HEX)).toEqual({ kind: "choose_account", accounts: [{ id: ACCT, name: "A" }, { id: "f".repeat(32), name: "B" }] });
    const denied = api((c) => {
      if (c.path.endsWith("/workers/subdomain")) return json({ success: true, result: { subdomain: "mine" } });
      if (c.path.endsWith("/workers/scripts") && c.method === "GET") return json({ success: true, result: [] });
      if (c.method === "PUT") return json({ success: false, errors: [{ code: 10000 }] }, 403);
      return undefined;
    });
    expect(await deployRelay({ apiBase: "https://api.example/client/v4", token: "t", fetch: denied.fetchFn }, RELEASE, HEX, { accountId: ACCT })).toEqual({ kind: "failed", step: "upload", status: 403 });
    expect(denied.calls.some((c) => c.path.endsWith("/subdomain") && c.method === "POST")).toBe(false);
    await expect(deployRelay({ apiBase: "https://api.example/client/v4", token: "t", fetch: denied.fetchFn }, RELEASE, "not-hex")).rejects.toThrow();
  });

  const present = (scripts: unknown[]) => api((c) => {
    if (c.path.endsWith("/workers/scripts") && c.method === "GET") return json({ success: true, result: scripts });
    if (c.path.endsWith("/workers/subdomain")) return json({ success: true, result: { subdomain: "mine" } });
    if (c.method === "PUT" || c.method === "POST" || c.method === "DELETE") return json({ success: true, result: {} });
    return undefined;
  });
  const at = { apiBase: "https://api.example/client/v4", token: "t" };
  const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path.replace(`/accounts/${ACCT}/workers/scripts/`, "")}`);
  const metadata = async (calls: Call[]) => JSON.parse(await ((calls.find((c) => c.method === "PUT")?.body as FormData).get("metadata") as Blob).text()) as Record<string, unknown>;

  it("recovery uploads the same Beacon with a new setup value and keeps its data and settings (ADR-0377)", async () => {
    const a = present([{ id: "om-relay", migration_tag: "v2" }]);
    expect((await deployRelay({ ...at, fetch: a.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode: "new_secret", confirmed: { accountId: ACCT, script: "om-relay" } } })).kind).toBe("deployed");
    expect(writes(a.calls)).toEqual(["PUT om-relay", "POST om-relay/subdomain"]);
    const sent = await metadata(a.calls);
    expect(sent.bindings).toContainEqual({ type: "secret_text", name: "OM_ADMISSION", text: HEX });
    expect(sent.keep_bindings).toContain("secret_text");
    expect(sent.migrations).toBeUndefined(); // already at the last step: nothing is migrated again
    const unknown = present([{ id: "om-relay" }]);
    expect(await deployRelay({ ...at, fetch: unknown.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode: "new_secret", confirmed: { accountId: ACCT, script: "om-relay" } } })).toEqual({ kind: "cannot_update" });
    expect(writes(unknown.calls)).toEqual([]);
  });

  it("starting over deletes that Beacon and then makes it again, and nothing else", async () => {
    const a = present([{ id: "my-site" }, { id: "om-relay-2" }]);
    const told: string[] = [];
    expect(await deployRelay({ ...at, fetch: a.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode: "start_over", confirmed: { accountId: ACCT, script: "om-relay-2" }, deleting: (n) => { told.push(n); } } })).toEqual(expect.objectContaining({ kind: "deployed", scriptName: "om-relay-2" }));
    expect(writes(a.calls)).toEqual(["DELETE om-relay-2?force=true", "PUT om-relay-2", "POST om-relay-2/subdomain"]);
    expect(told).toEqual(["om-relay-2"]);
    const gone = present([]);
    expect((await deployRelay({ ...at, fetch: gone.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode: "start_over", script: "om-relay", confirmed: { accountId: ACCT, script: "om-relay" } } })).kind).toBe("deployed");
    expect(writes(gone.calls)).toEqual(["PUT om-relay", "POST om-relay/subdomain"]);
  });

  it("changes nothing when there are several Beacons and none is named, or none at all", async () => {
    const two = present([{ id: "om-relay-2" }, { id: "om-relay" }]);
    expect(await deployRelay({ ...at, fetch: two.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode: "start_over" } })).toEqual({ kind: "choose_beacon", accountId: ACCT, scripts: ["om-relay", "om-relay-2"] });
    const none = present([{ id: "my-site" }]);
    expect(await deployRelay({ ...at, fetch: none.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode: "new_secret" } })).toEqual({ kind: "no_beacon" });
    expect(writes([...two.calls, ...none.calls])).toEqual([]);
  });

  it("replaces and deletes nothing in an account, or on a Beacon, other than the one confirmed", async () => {
    const OTHER = "e".repeat(32);
    for (const mode of ["start_over", "new_secret"] as const) {
      const one = [{ id: "om-relay", migration_tag: "v2" }];
      const run = async (scripts: unknown[], replace: Omit<ReplaceBeacon, "mode">) => {
        const a = present(scripts);
        const r = await deployRelay({ ...at, fetch: a.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode, ...replace } });
        expect(writes(a.calls)).toEqual([]);
        return r;
      };
      const ask = { kind: "confirm", account: { id: ACCT }, script: "om-relay" };
      expect(await run(one, {})).toEqual(ask); // nothing is known to be confirmed
      expect(await run(one, { confirmed: { accountId: OTHER, script: "om-relay" } })).toEqual(ask);
      expect(await run(one, { script: "om-relay", confirmed: { accountId: OTHER, script: "om-relay" } })).toEqual(ask);
      expect(await run(one, { confirmed: { accountId: ACCT, script: "om-relay-2" } })).toEqual(ask); // the confirmed one is gone
      expect(await run(one, { confirmed: { accountId: ACCT } })).toEqual(ask);
      // Several there: the confirmed one is meant only in its own account.
      expect((await run([...one, { id: "om-relay-3" }], { confirmed: { accountId: OTHER, script: "om-relay" } })).kind).toBe("choose_beacon");
      // One this setup deleted in another account is not made here.
      expect(await run([], { script: "om-relay", confirmed: { accountId: OTHER, script: "om-relay" } })).toEqual({ kind: "no_beacon" });
    }
    const two = present([{ id: "om-relay" }, { id: "om-relay-2" }]);
    expect((await deployRelay({ ...at, fetch: two.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode: "start_over", confirmed: { accountId: ACCT, script: "om-relay-2" } } })).kind).toBe("deployed");
    expect(writes(two.calls)[0]).toBe("DELETE om-relay-2?force=true");
  });

  it("makes no backup in the account of the main Beacon (ADR-0377 decision 5)", async () => {
    const a = present([{ id: "om-relay" }]);
    expect(await deployRelay({ ...at, fetch: a.fetchFn }, RELEASE, HEX, { accountId: ACCT, otherThan: "mine" })).toEqual({ kind: "same_account" });
    expect(writes(a.calls)).toEqual([]);
    expect((await deployRelay({ ...at, fetch: present([]).fetchFn }, RELEASE, HEX, { accountId: ACCT, otherThan: "other" })).kind).toBe("deployed");
  });

  it("finds a Beacon with a random name like an older one, and gives each new one another (ADR-0390)", async () => {
    const named = "om-relay-abcdefgh234567qr";
    expect(await deployRelay({ ...at, fetch: present([{ id: named }]).fetchFn }, RELEASE, HEX, { accountId: ACCT, stopIfPresent: true })).toEqual({ kind: "existing", account: { id: ACCT }, scripts: [named] });
    const again = present([{ id: named, migration_tag: "v2" }]);
    expect(await deployRelay({ ...at, fetch: again.fetchFn }, RELEASE, HEX, { accountId: ACCT, replace: { mode: "start_over", confirmed: { accountId: ACCT, script: named } } })).toMatchObject({ kind: "deployed", scriptName: named });
    const names = await Promise.all([1, 2].map(async () => { const r = await deployRelay({ ...at, fetch: present([]).fetchFn }, RELEASE, HEX, { accountId: ACCT }); return r.kind === "deployed" ? r.scriptName : ""; }));
    expect(new Set(names).size).toBe(2);
  });

  it("stops and creates nothing when the account already has an OM Beacon this device did not make, and carries on past its own (ADR-0376)", async () => {
    const account = () => api((c) => {
      if (c.path.endsWith("/workers/scripts") && c.method === "GET") return json({ success: true, result: [{ id: "my-site" }, { id: "om-relay" }] });
      if (c.path.endsWith("/workers/subdomain")) return json({ success: true, result: { subdomain: "mine" } });
      if (c.method === "PUT" || c.method === "POST") return json({ success: true, result: {} });
      return undefined;
    });
    const at = { apiBase: "https://api.example/client/v4", token: "t" };
    const made = new Set<string>();
    const madeHere = { has: (k: string) => made.has(k), add: (k: string) => { made.add(k); } };
    const theirs = account();
    expect(await deployRelay({ ...at, fetch: theirs.fetchFn }, RELEASE, HEX, { accountId: ACCT, stopIfPresent: true, madeHere })).toEqual({ kind: "existing", account: { id: ACCT }, scripts: ["om-relay"] });
    expect(theirs.calls.every((c) => c.method === "GET")).toBe(true);
    // A setup this device started and did not finish is its own: trying again is not "You already use OM".
    made.add(`${ACCT}/om-relay`);
    const own = account();
    expect((await deployRelay({ ...at, fetch: own.fetchFn }, RELEASE, HEX, { accountId: ACCT, stopIfPresent: true, madeHere })).kind).toBe("deployed");
    expect([...made].filter((k) => new RegExp(`^${ACCT}/om-relay-[a-z2-7]{16}$`).test(k))).toHaveLength(1);
  });
});

describe("removing the person's own Beacon (ADR-0377 decision 3)", () => {
  const ACCT = "a".repeat(32);
  const BASE = "https://om-relay.mine.workers.dev";
  /** `del`: what the delete call answers, and whether the Worker is gone afterwards. */
  const cloud = (o: { sub?: string; scripts?: string[]; del?: { status: number; gone: boolean }; listAfter?: number } = {}) => {
    const scripts = new Set(o.scripts ?? ["om-relay", "my-site"]);
    const deleted: string[] = [];
    let tried = false;
    const f = ((url: string, init: RequestInit) => {
      const path = url.replace("https://api.example/client/v4", "");
      if (init.method === "DELETE") {
        tried = true;
        deleted.push(path);
        const d = o.del ?? { status: 200, gone: true };
        if (d.gone) scripts.delete("om-relay");
        return d.status === 0 ? Promise.reject(new Error("lost")) : Promise.resolve(json({ success: d.status < 300 }, d.status));
      }
      if (path.startsWith("/accounts?")) return Promise.resolve(json({ success: true, result: [{ id: ACCT, name: "Mine" }] }));
      if (path.endsWith("/workers/subdomain")) return Promise.resolve(json({ success: true, result: { subdomain: o.sub ?? "mine" } }));
      if (tried && o.listAfter !== undefined) return Promise.resolve(json({}, o.listAfter));
      return Promise.resolve(json({ success: true, result: [...scripts].map((id) => ({ id })) }));
    }) as unknown as typeof fetch;
    return { deleted, run: (base = BASE) => removeRelay({ apiBase: "https://api.example/client/v4", token: "t", fetch: f }, base, () => Promise.resolve()) };
  };

  it("deletes only the Worker in the address, with its data, and checks the account's list before saying so", async () => {
    const c = cloud();
    expect(await c.run()).toEqual({ kind: "removed" });
    expect(c.deleted).toEqual([`/accounts/${ACCT}/workers/scripts/om-relay?force=true`]);
  });
  it("touches nothing in another account, at another kind of address, or when it is already gone", async () => {
    const other = cloud({ sub: "someone" });
    expect(await other.run()).toEqual({ kind: "wrong_account" });
    expect(await other.run("https://home.example")).toEqual({ kind: "cannot_remove" });
    const gone = cloud({ scripts: ["my-site"] });
    expect(await gone.run()).toEqual({ kind: "removed" });
    expect([...other.deleted, ...gone.deleted]).toEqual([]);
  });
  it("settles a lost answer by looking, and never calls it removed while the account still lists it", async () => {
    expect(await cloud({ del: { status: 0, gone: true } }).run()).toEqual({ kind: "removed" });
    expect(await cloud({ del: { status: 0, gone: false } }).run()).toEqual({ kind: "failed", step: "delete", status: 0 });
    expect(await cloud({ del: { status: 0, gone: true }, listAfter: 503 }).run()).toEqual({ kind: "unknown" });
    expect(await cloud({ del: { status: 200, gone: false } }).run()).toEqual({ kind: "unknown" });
    expect(await cloud({ del: { status: 404, gone: false } }).run()).toEqual({ kind: "failed", step: "delete", status: 404 });
  });
});
