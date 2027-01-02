// Delivery-service setup with a Cloudflare sign-in and no GitHub or GitLab account (ADR-0349): the OAuth installer of
// PROVISIONING_AND_BOOTSTRAP section 4, the "optional Cloudflare OAuth client" of section 10. Runs entirely in the person's own
// app: a public OAuth client with PKCE (no client secret, no OM server in the path), an access token that lives only in memory
// for one setup and is revoked at the end, and a deployment of the signed relay release verified here against the same pinned
// roots as the web release (R-261: no method activates code that is not a verified release).
//
// The grant is account-wide (Workers Scripts Write covers every Worker in the account), so the UI must never call it limited to
// OM (ADR-0130 rule 2), and setup never overwrites a Worker: it picks a free script name, and stops to ask when the account already has
// an OM Beacon this device did not make (ADR-0376). A Worker is replaced only by `updateRelay` (ADR-0358: the
// person's own Beacon, found by its own address) and, when the person says so after being told what is lost, by recovery and "Start
// over" (ADR-0377 decision 2: `replace`).
//
// Nothing here is vendor protocol semantics: the profile (client id, endpoints, scopes, release location) comes from the build's
// configuration, so another distribution swaps it or leaves it unset (then only the deploy-button path is offered).
import { verifyBundleSignature, type TrustRoot } from "../update/signature";
import type { BundleManifest } from "../update/manifest";
import { sha256Hex } from "../update/hash";
import { isReleaseVersion } from "@om/home-wire";
import { prepareStorage, readStorageProfile, withStorage, type StorageEnv, type StorageProfile } from "./cloudflareStorage";
import { prepareCalls, readCallsProfile, removeCalls, type CallsEnv, type CallsProfile, type PreparedCalls } from "./cloudflareCalls";

export interface CloudflareInstallProfile {
  readonly clientId: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly revokeUrl: string;
  /** API base, ending before `/accounts`. */
  readonly apiBase: string;
  /** Where the app is told the result: this app's own page. */
  readonly redirectUri: string;
  readonly scopes: readonly string[];
  /** Folder that holds `relay-manifest.json` and `relay/worker.js` of the signed relay release. */
  readonly releaseBase: string;
  /** Help for calls (ADR-0381). Left out, the sign-in asks for nothing more and setup makes a Beacon without it. */
  readonly calls?: CallsProfile;
  /** Files kept on the Beacon (ADR-0425). Asked for, never required. */
  readonly storage?: StorageProfile;
}

/** The build's settings (`import.meta.env`). */
export interface CloudflareInstallEnv extends CallsEnv, StorageEnv {
  readonly VITE_OM_CF_OAUTH_CLIENT_ID?: string | undefined;
  readonly VITE_OM_CF_OAUTH_AUTHORIZE_URL?: string | undefined;
  readonly VITE_OM_CF_OAUTH_TOKEN_URL?: string | undefined;
  readonly VITE_OM_CF_OAUTH_REVOKE_URL?: string | undefined;
  readonly VITE_OM_CF_API_URL?: string | undefined;
  readonly VITE_OM_CF_OAUTH_SCOPES?: string | undefined;
  readonly VITE_OM_RELAY_RELEASE_URL?: string | undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const httpsUrl = (v: string | undefined): string | undefined => {
  if (v === undefined || v.trim() === "") return undefined;
  try { const u = new URL(v.trim()); return u.protocol === "https:" && u.username === "" && u.password === "" && u.hash === "" ? u.href : undefined; } catch { return undefined; }
};
const noSlash = (u: string): string => u.replace(/\/+$/, "");
/**
 * The API base: an https address (a native shell calls Cloudflare directly), or a path on this app's own origin (ADR-0353: the
 * web app goes through its site's setup pass-through, because Cloudflare's API refuses calls made from a web page).
 */
const apiUrl = (v: string | undefined, appUrl: string): string | undefined => {
  const t = v?.trim() ?? "";
  if (!/^\/[A-Za-z0-9/_-]+$/.test(t) || t.startsWith("//")) return httpsUrl(v);
  try {
    const u = new URL(t, appUrl);
    return u.protocol === "https:" || u.hostname === "localhost" ? u.href : undefined;
  } catch { return undefined; }
};

/** The profile, or `undefined` (the sign-in path is then not offered) unless every piece is set and every endpoint is https. */
export function readInstallProfile(env: CloudflareInstallEnv, appUrl: string): CloudflareInstallProfile | undefined {
  const clientId = env.VITE_OM_CF_OAUTH_CLIENT_ID?.trim() ?? "";
  const authorizeUrl = httpsUrl(env.VITE_OM_CF_OAUTH_AUTHORIZE_URL);
  const tokenUrl = httpsUrl(env.VITE_OM_CF_OAUTH_TOKEN_URL);
  const revokeUrl = httpsUrl(env.VITE_OM_CF_OAUTH_REVOKE_URL);
  const apiBase = apiUrl(env.VITE_OM_CF_API_URL, appUrl);
  const releaseBase = apiUrl(env.VITE_OM_RELAY_RELEASE_URL?.replace(/\/$/, ""), appUrl);
  const scopes = (env.VITE_OM_CF_OAUTH_SCOPES ?? "").split(/\s+/).filter(Boolean);
  let redirectUri: string | undefined;
  try { const u = new URL(appUrl); u.search = ""; u.hash = ""; redirectUri = u.protocol === "https:" || u.hostname === "localhost" ? u.href : undefined; } catch { redirectUri = undefined; }
  if (!/^[A-Za-z0-9._~-]{1,200}$/.test(clientId) || authorizeUrl === undefined || tokenUrl === undefined || revokeUrl === undefined || apiBase === undefined || releaseBase === undefined || redirectUri === undefined || scopes.length === 0) return undefined;
  const calls = readCallsProfile(env);
  const storage = readStorageProfile(env);
  return { clientId, authorizeUrl, tokenUrl, revokeUrl, apiBase: noSlash(apiBase), redirectUri, scopes, releaseBase: `${noSlash(releaseBase)}/`, ...(calls === undefined ? {} : { calls }), ...(storage === undefined ? {} : { storage }) };
}

// ---- Sign-in: Authorization Code + PKCE (S256), public client ----

/**
 * Where the one-time PKCE verifier waits while the person is on the sign-in page. It is not a credential by itself (it is useless
 * without the one-time code, which only the redirect to this app's own address carries) and it is removed when the return is read.
 * The browser host uses localStorage, not sessionStorage: an installed app on a phone can come back from the sign-in page in another
 * window, which has its own sessionStorage, and the return then looked like a plain reload (om-web 0.3.0).
 */
export interface PendingStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
const PENDING = "om-cf-signin-v1";
/** A sign-in left longer than this is not finished: the person starts again. */
export const SIGNIN_MAX_MS = 30 * 60_000;

const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomB64 = (n: number): string => b64url(crypto.getRandomValues(new Uint8Array(n)));
export const pkceChallenge = async (verifier: string): Promise<string> =>
  b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));

/** Makes a fresh verifier and state, keeps them in `store`, and returns the address to open (same tab). */
export async function beginSignIn(profile: CloudflareInstallProfile, store: PendingStore, now = Date.now(), origin: SignInOrigin = "first_run", statePrefix = ""): Promise<string> {
  const verifier = randomB64(32);
  const state = statePrefix + randomB64(16);
  store.setItem(PENDING, JSON.stringify({ verifier, state, at: now, origin }));
  const u = new URL(profile.authorizeUrl);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", profile.clientId);
  u.searchParams.set("redirect_uri", profile.redirectUri);
  // A repair only puts the program back, so it asks for no more than that.
  u.searchParams.set("scope", [...profile.scopes, ...(origin === "beacon_repair" || origin === "beacon_storage" ? [] : profile.calls?.scopes ?? []), ...(origin === "beacon_repair" || origin === "beacon_calls" || origin === "beacon_remove" || origin === "beacon_list" ? [] : profile.storage?.scopes ?? [])].join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", await pkceChallenge(verifier));
  u.searchParams.set("code_challenge_method", "S256");
  return u.href;
}

/** What started the sign-in, so the return reopens it: first run, Settings > Your Beacon (adding a backup), or its "Update your Beacon" and "Repair your Beacon" cards (ADR-0358), its "Help for calls" card (ADR-0381), its list of the account's Beacons (ADR-0470), or "Remove my Beacon too" after a profile was deleted (ADR-0377 decision 3). */
export type SignInOrigin = "first_run" | "settings" | "beacon_update" | "beacon_repair" | "beacon_calls" | "beacon_storage" | "beacon_remove" | "beacon_list";

/** The screen that started the sign-in waiting in `store`, or `undefined` when none is waiting. Read only: the entry stays for `finishSignIn`. */
export function pendingOrigin(store: PendingStore): SignInOrigin | undefined {
  const raw = store.getItem(PENDING);
  if (raw === null) return undefined;
  try { const p: unknown = JSON.parse(raw); return isRecord(p) && (p.origin === "settings" || p.origin === "beacon_update" || p.origin === "beacon_repair" || p.origin === "beacon_calls" || p.origin === "beacon_storage" || p.origin === "beacon_remove" || p.origin === "beacon_list") ? p.origin : "first_run"; } catch { return undefined; }
}

/**
 * True when this page load is the return from the sign-in page (the app then finishes the setup instead of showing page one). A return
 * whose pending entry is gone still counts, so the person is told to start again instead of seeing page one as if nothing happened.
 */
export function isSignInReturn(pageUrl: string): boolean {
  try { const q = new URL(pageUrl).searchParams; return q.has("state") && (q.has("code") || q.has("error")); } catch { return false; }
}

export type SignInResult =
  | { readonly ok: true; readonly token: string }
  | {
    readonly ok: false;
    readonly reason: "declined" | "refused" | "no_pending" | "expired" | "state_mismatch" | "token_failed";
    /** What the sign-in page said, sanitized (see `signInErrorDetail`), so a person can copy it into a bug report. Only on an error return. */
    readonly detail?: string;
  };

/**
 * Cloudflare's `error` and `error_description` as one short line a person can copy: the code only if it is a plain OAuth code, the
 * description cut to 300 characters, without control characters, links or anything long enough to be a token or a code.
 */
export function signInErrorDetail(error: string, description: string | null): string {
  const code = /^[a-z_]{1,64}$/.test(error) ? error : "unknown_error";
  // Control, line-separator, zero-width and direction characters become spaces (they could hide or reorder what is shown).
  const hidden = (c: number): boolean => c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
  const text = Array.from(description ?? "", (ch) => (hidden(ch.codePointAt(0) ?? 0) ? " " : ch)).join("")
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link]")
    .replace(/[A-Za-z0-9_~+/=.-]{24,}/g, "[removed]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return text === "" ? code : `${code}: ${text}`;
}

/**
 * Errors the sign-in page sends back when it would not even ask the person (RFC 6749 4.1.2.1): the client's registration does not
 * match the request (scope, client, redirect). That is a fault in OM's setup, not the person's choice. Only `access_denied` is theirs.
 */
const REFUSED = new Set(["invalid_scope", "invalid_client", "unauthorized_client", "invalid_request", "unsupported_response_type", "server_error", "temporarily_unavailable"]);

/** Reads the return address, checks it belongs to the sign-in this tab started, and trades the code for a short-lived access token. A refresh token, if any comes back, is dropped. The pending entry is removed in every case. */
export async function finishSignIn(profile: CloudflareInstallProfile, store: PendingStore, pageUrl: string, fetchFn: typeof fetch, now = Date.now()): Promise<SignInResult> {
  const raw = store.getItem(PENDING);
  store.removeItem(PENDING);
  // An error return trades nothing, so it is reported as it is even when the pending entry is gone: a refusal must not read as "expired".
  let early: URLSearchParams | undefined;
  try { early = new URL(pageUrl).searchParams; } catch { early = undefined; }
  const earlyError = early?.get("error") ?? null;
  if (earlyError !== null) return { ok: false, reason: REFUSED.has(earlyError) ? "refused" : "declined", detail: signInErrorDetail(earlyError, early?.get("error_description") ?? null) };
  let parsed: unknown;
  try { parsed = raw === null ? null : JSON.parse(raw); } catch { parsed = null; }
  if (!isRecord(parsed) || typeof parsed.verifier !== "string" || typeof parsed.state !== "string" || typeof parsed.at !== "number") return { ok: false, reason: "no_pending" };
  const pending = { verifier: parsed.verifier, state: parsed.state, at: parsed.at };
  if (now - pending.at > SIGNIN_MAX_MS || now < pending.at) return { ok: false, reason: "expired" };
  let q: URLSearchParams;
  try { q = new URL(pageUrl).searchParams; } catch { return { ok: false, reason: "state_mismatch" }; }
  if (q.get("state") !== pending.state) return { ok: false, reason: "state_mismatch" };
  const code = q.get("code");
  if (code === null || code === "") return { ok: false, reason: "declined" };
  try {
    const res = await fetchFn(profile.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: profile.redirectUri, client_id: profile.clientId, code_verifier: pending.verifier }).toString(),
      credentials: "omit",
    });
    if (!res.ok) return { ok: false, reason: "token_failed" };
    const body = await res.json() as { access_token?: unknown; token_type?: unknown };
    if (typeof body.access_token !== "string" || body.access_token === "" || (typeof body.token_type === "string" && body.token_type.toLowerCase() !== "bearer")) return { ok: false, reason: "token_failed" };
    return { ok: true, token: body.access_token };
  } catch { return { ok: false, reason: "token_failed" }; }
}

/** Ends the grant at the provider (PROVISIONING_AND_BOOTSTRAP section 4: revoked when setup finishes). `false`: the person is told how to revoke it themselves. */
export async function revokeToken(profile: CloudflareInstallProfile, token: string, fetchFn: typeof fetch): Promise<boolean> {
  try {
    const res = await fetchFn(profile.revokeUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, token_type_hint: "access_token", client_id: profile.clientId }).toString(),
      credentials: "omit",
    });
    return res.ok;
  } catch { return false; }
}

// ---- The signed relay release ----

export interface RelayMigration { readonly tag: string; readonly [k: string]: unknown }
export interface RelayConfig {
  readonly compatibility_date: string;
  readonly compatibility_flags?: readonly string[];
  readonly vars?: Readonly<Record<string, string>>;
  readonly durable_objects?: { readonly bindings: readonly { readonly name: string; readonly class_name: string }[] };
  readonly migrations?: readonly RelayMigration[];
}
export interface VerifiedRelease { readonly version: string; readonly worker: Uint8Array; readonly config: RelayConfig }
export type ReleaseResult = { readonly ok: true; readonly release: VerifiedRelease } | { readonly ok: false; readonly reason: string };

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TAG = /^[A-Za-z0-9._-]{1,64}$/;
const WORKER_FILE = "relay/worker.js";

/** The signed configuration as the upload needs it; `null` when anything is outside what an OM relay release carries. */
function relayConfig(w: unknown): RelayConfig | null {
  if (!isRecord(w) || w.main !== WORKER_FILE || w.no_bundle !== true || typeof w.compatibility_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(w.compatibility_date)) return null;
  const flags = w.compatibility_flags;
  if (flags !== undefined && !(Array.isArray(flags) && flags.every((f) => typeof f === "string"))) return null;
  const vars = w.vars;
  if (vars !== undefined && !(isRecord(vars) && Object.entries(vars).every(([k, v]) => NAME.test(k) && typeof v === "string"))) return null;
  const dos = w.durable_objects;
  if (dos !== undefined && !(isRecord(dos) && Array.isArray(dos.bindings) && dos.bindings.every((b) => isRecord(b) && typeof b.name === "string" && NAME.test(b.name) && typeof b.class_name === "string" && NAME.test(b.class_name)))) return null;
  const mig = w.migrations;
  if (mig !== undefined && !(Array.isArray(mig) && mig.every((m) => isRecord(m) && typeof m.tag === "string" && TAG.test(m.tag)))) return null;
  if (isRecord(vars) && "OM_ADMISSION" in vars) return null; // the setup value is the person's, never the release's
  return w as unknown as RelayConfig;
}

interface VerifiedManifest { readonly version: string; readonly config: RelayConfig; readonly sha256: string; readonly bytes: number }
export type ManifestResult = { readonly ok: true; readonly manifest: VerifiedManifest } | { readonly ok: false; readonly reason: string };

/** Fetches `relay-manifest.json` and checks its signature chain (pinned root, delegation, release key), without the Worker itself. Fails closed. */
export async function fetchVerifiedManifest(profile: CloudflareInstallProfile, fetchFn: typeof fetch, trustRoot: TrustRoot, delegationFloor: number | null = null): Promise<ManifestResult> {
  let manifest: unknown;
  try {
    const res = await fetchFn(new URL("relay-manifest.json", profile.releaseBase).href, { credentials: "omit", cache: "no-store" });
    if (!res.ok) return { ok: false, reason: "manifest_unavailable" };
    manifest = await res.json();
  } catch { return { ok: false, reason: "manifest_unavailable" }; }
  if (!isRecord(manifest) || manifest.format !== "om.relay-release/1" || !isReleaseVersion(manifest.version) || manifest.worker !== WORKER_FILE || !Array.isArray(manifest.files) || !isRecord(manifest.config)) return { ok: false, reason: "manifest_malformed" };
  const entry = manifest.files.find((f): f is { path: string; sha256: string; bytes: number } => isRecord(f) && f.path === WORKER_FILE && typeof f.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256) && Number.isSafeInteger(f.bytes));
  if (entry === undefined) return { ok: false, reason: "manifest_malformed" };
  const config = relayConfig(manifest.config.wrangler);
  if (config === null) return { ok: false, reason: "config_unexpected" };
  // The relay manifest is signed exactly like the web manifest: canonical JSON with the signature slot empty (verify-chain.mjs verifyManifestSignature). Never unsigned dev.
  const sig = await verifyBundleSignature(manifest as unknown as BundleManifest, { ...trustRoot, allowUnsignedDev: false }, delegationFloor);
  if (!sig.ok) return { ok: false, reason: `signature_${sig.reason}` };
  return { ok: true, manifest: { version: manifest.version, config, sha256: entry.sha256, bytes: entry.bytes } };
}

/** The verified manifest (above) and the Worker it names, whose digest and size must match. Fails closed. */
export async function fetchVerifiedRelease(profile: CloudflareInstallProfile, fetchFn: typeof fetch, trustRoot: TrustRoot, delegationFloor: number | null = null): Promise<ReleaseResult> {
  const m = await fetchVerifiedManifest(profile, fetchFn, trustRoot, delegationFloor);
  if (!m.ok) return m;
  const { version, config, sha256, bytes } = m.manifest;
  let worker: Uint8Array;
  try {
    const res = await fetchFn(new URL(WORKER_FILE, profile.releaseBase).href, { credentials: "omit", cache: "no-store" });
    if (!res.ok) return { ok: false, reason: "worker_unavailable" };
    worker = new Uint8Array(await res.arrayBuffer());
  } catch { return { ok: false, reason: "worker_unavailable" }; }
  if (worker.byteLength !== bytes || (await sha256Hex(worker)) !== sha256) return { ok: false, reason: "worker_mismatch" };
  return { ok: true, release: { version, worker, config } };
}

// ---- Deployment into the person's own account ----

/** What every upload carries from the signed configuration: the module, compatibility settings and the release's own bindings. */
const releaseMetadata = (config: RelayConfig, extra: readonly Record<string, unknown>[] = []): Record<string, unknown> => ({
  main_module: "worker.js",
  compatibility_date: config.compatibility_date,
  ...(config.compatibility_flags === undefined ? {} : { compatibility_flags: config.compatibility_flags }),
  bindings: [
    ...(config.durable_objects?.bindings ?? []).map((b) => ({ type: "durable_object_namespace", name: b.name, class_name: b.class_name })),
    ...Object.entries(config.vars ?? {}).map(([name, text]) => ({ type: "plain_text", name, text })),
    ...extra,
  ],
  observability: { enabled: false },
});
const stepsOf = (migrations: readonly RelayMigration[]): Record<string, unknown>[] => migrations.map((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== "tag")));

/** The Script Upload metadata for the signed configuration plus the person's setup value (a secret binding, never a plain variable). */
export function uploadMetadata(config: RelayConfig, admissionHex: string): Record<string, unknown> {
  const migrations = config.migrations ?? [];
  const last = migrations[migrations.length - 1];
  return {
    ...releaseMetadata(config, [{ type: "secret_text", name: "OM_ADMISSION", text: admissionHex }]),
    ...(last === undefined ? {} : { migrations: { new_tag: last.tag, steps: stepsOf(migrations) } }),
  };
}

/**
 * The Script Upload metadata for putting a newer release over a Beacon whose last applied Durable Object migration is `appliedTag`
 * (ADR-0358), or `null` when that must not be done: the tag is not in this release's list (the Beacon is newer, or not this relay), or a
 * step still to run does anything but add a SQLite class (deleting, renaming or moving one could lose stored messages).
 * The setup value and whatever the owner set themselves (call settings, their tokens) stay as they are: OM never reads or resends them.
 */
export function updateMetadata(config: RelayConfig, appliedTag: string): Record<string, unknown> | null {
  const migrations = config.migrations ?? [];
  const at = migrations.findIndex((m) => m.tag === appliedTag);
  if (at < 0) return null;
  const pending = migrations.slice(at + 1);
  if (!pending.every((m) => Object.keys(m).every((k) => k === "tag" || k === "new_sqlite_classes"))) return null;
  const last = pending[pending.length - 1];
  return {
    ...releaseMetadata(config),
    // "r2_bucket": storage the owner bound themselves (OM_STORE, ADR-0422) is not dropped by an update.
    keep_bindings: ["secret_text", "secret_key", "plain_text", "json", "r2_bucket"],
    ...(last === undefined ? {} : { migrations: { old_tag: appliedTag, new_tag: last.tag, steps: stepsOf(pending) } }),
  };
}

export interface CloudflareAccount { readonly id: string; readonly name: string }
export type DeployResult =
  /** `callsOff`: help for calls was asked for and the account did not give it. */
  | { readonly kind: "deployed"; readonly baseUrl: string; readonly scriptName: string; readonly callsOff?: true }
  | { readonly kind: "choose_account"; readonly accounts: readonly CloudflareAccount[] }
  | { readonly kind: "no_account" }
  | { readonly kind: "no_free_name" }
  /** The account already has an OM Beacon this device did not make (ADR-0376). Nothing was created. */
  | { readonly kind: "existing"; readonly account: BeaconAccount; readonly scripts: readonly string[] }
  /** `replace`: the account has several Beacons and the person has not said which. Nothing was changed. */
  | { readonly kind: "choose_beacon"; readonly accountId: string; readonly scripts: readonly string[]; readonly changedAt?: Readonly<Record<string, number>> }
  /** `replace`: this is not the account or the Beacon the person confirmed, so they must say so again. Nothing was changed. */
  | { readonly kind: "confirm"; readonly account: BeaconAccount; readonly script: string }
  /** `replace`: there is no such Beacon in this account. Nothing was changed. */
  | { readonly kind: "no_beacon" }
  /** `replace` with a new secret: the Beacon's stored data is not something this release can take over safely. Nothing was changed. */
  | { readonly kind: "cannot_update" }
  /** `otherThan`: this is the account the person's main Beacon is in (ADR-0377 decision 5). Nothing was created. */
  | { readonly kind: "same_account" }
  /** `partly`: of several Beacons to delete, one or more are gone already. */
  | { readonly kind: "failed"; readonly step: "accounts" | "subdomain" | "scripts" | "delete" | "upload" | "enable"; readonly status: number; readonly partly?: true };

/** The account a sign-in is for. `name` is only known when the sign-in lists one account; otherwise the person just chose it from a list. */
export interface BeaconAccount { readonly id: string; readonly name?: string }

/** What to do with a Beacon that is already there, instead of making one (ADR-0377 decision 2). */
export interface ReplaceBeacon {
  /**
   * `new_secret`: the program is uploaded again under the same name with this device's setup value, which ends the old one; stored data
   * stays. `start_over`: the Worker and everything on it is deleted, then a new one is made under the same name.
   */
  readonly mode: "new_secret" | "start_over";
  /** Which Beacon, when the account has several or one was already deleted by this setup. */
  readonly script?: string;
  /**
   * `start_over` for every Beacon the person was shown (ADR-0454): each of these is deleted and one new one is made. `confirmed` then
   * names the account alone, and `script` the new one when an earlier try already chose its name.
   */
  readonly all?: readonly string[];
  /**
   * The account and Beacon the person confirmed this for. Another sign-in may be to another account, so nothing there is replaced or
   * deleted unless both match; with no `script`, the person has not said which of several yet.
   */
  readonly confirmed?: { readonly accountId: string; readonly script?: string };
  /** Told just before the old Beacon is deleted, so a setup that stops half way can finish under the same name. */
  readonly deleting?: (script: string) => void;
}

// A new Beacon's name ends in 16 random base32 characters (80 bits, ADR-0390), so an account's name does not give its address away.
// Older Beacons are `om-relay` or `om-relay-2` to `-9` and stay the person's own. The pass-through allows the same names.
const SCRIPT = "om-relay(?:-(?:[2-9]|[a-z2-7]{16}))?";
const SCRIPT_NAME = new RegExp(`^${SCRIPT}$`);
const freshScriptName = (): string => `om-relay-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => "abcdefghijklmnopqrstuvwxyz234567"[b % 32]).join("")}`;
const ADMISSION = /^[0-9a-f]{64}$/;
// The person's own address on their account's workers.dev name: composed, not a hard-coded endpoint.
const SECURE = "https";

interface ApiBody { readonly success?: boolean; readonly result?: unknown }

interface ApiAccess { readonly apiBase: string; readonly token: string; readonly fetch: typeof fetch }
/** The metadata with the secrets for calls added, and the owner's own issuer of TURN permits kept. */
const withCalls = (metadata: Record<string, unknown>, p: PreparedCalls | undefined): Record<string, unknown> => ({
  ...metadata,
  ...(p?.ok === true ? { bindings: [...(metadata.bindings as Record<string, unknown>[]), ...p.bindings] } : {}),
  ...(p?.keepIssuer === true ? { keep_bindings: [...((metadata.keep_bindings ?? []) as string[]), "service"] } : {}),
});
/** An upload that was refused for certain leaves nothing behind; after a lost answer the Worker may be using them. */
const undoCalls = async (p: PreparedCalls | undefined, up: ApiAnswer): Promise<void> => {
  if (p?.ok === true && up.status >= 400 && up.status < 500) await p.undo();
};
interface ApiAnswer { readonly status: number; readonly body: ApiBody | null }
const isOk = (r: ApiAnswer): boolean => r.status >= 200 && r.status < 300 && r.body?.success !== false;
/** One call to the provider's API with the person's short-lived token. Status 0: no answer came back. */
const caller = (api: ApiAccess) => async (method: string, path: string, body?: BodyInit, json = true): Promise<ApiAnswer> => {
  const headers: Record<string, string> = { authorization: `Bearer ${api.token}` };
  if (json && body !== undefined) headers["content-type"] = "application/json";
  try {
    const res = await api.fetch(`${api.apiBase}${path}`, { method, headers, ...(body === undefined ? {} : { body }), credentials: "omit" });
    let parsed: ApiBody | null = null;
    try { parsed = await res.json() as ApiBody; } catch { parsed = null; }
    return { status: res.status, body: parsed };
  } catch { return { status: 0, body: null }; }
};
const accountsIn = (r: ApiAnswer): CloudflareAccount[] | null => (isOk(r) && Array.isArray(r.body?.result)
  ? (r.body.result as unknown[]).filter((a): a is CloudflareAccount => isRecord(a) && typeof a.id === "string" && typeof a.name === "string").map((a) => ({ id: a.id, name: a.name })) : null);
const uploadForm = (metadata: Record<string, unknown>, worker: Uint8Array): FormData => {
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append("worker.js", new Blob([worker as BlobPart], { type: "application/javascript+module" }), "worker.js");
  return form;
};

/**
 * Deploys the verified release under a script name not already used in the account (never replacing a Worker it did not make,
 * unless `replace` names what the person chose), creates the account's workers.dev name if it has none, and turns the Worker on there. The token is only passed through.
 */
export async function deployRelay(
  api: ApiAccess,
  release: VerifiedRelease,
  admissionHex: string,
  opts: {
    readonly accountId?: string;
    readonly randomName?: () => string;
    /** Stop with `existing`, creating nothing, when the account has an OM Beacon that `madeHere` does not know. */
    readonly stopIfPresent?: boolean;
    /** The Beacons this device uploaded itself ("account/script"), so a setup it did not finish is not taken for another device's. */
    readonly madeHere?: { readonly has: (key: string) => boolean; readonly add: (key: string) => void };
    /** Act on a Beacon that is already in the account instead of making another. */
    readonly replace?: ReplaceBeacon;
    /** The workers.dev name of the account that must not be used: a backup beside the main Beacon is not a backup. */
    readonly otherThan?: string;
    /** Also set up help for calls (ADR-0381). The Beacon is made either way. */
    readonly calls?: CallsProfile;
    /** Also set up file storage (ADR-0425), where the account gives it. The Beacon is made either way. */
    readonly storage?: boolean;
  } = {},
): Promise<DeployResult> {
  if (!ADMISSION.test(admissionHex)) throw new Error("setup value must be 64 lowercase hex characters");
  const call = caller(api);
  const ok = isOk;

  // 1. which account
  let accountId = opts.accountId;
  let accountName: string | undefined;
  if (accountId === undefined) {
    const r = await call("GET", "/accounts?per_page=50");
    const accounts = accountsIn(r);
    if (accounts === null) return { kind: "failed", step: "accounts", status: r.status };
    if (accounts.length === 0) return { kind: "no_account" };
    if (accounts.length > 1) return { kind: "choose_account", accounts };
    accountId = (accounts[0] as CloudflareAccount).id;
    accountName = (accounts[0] as CloudflareAccount).name;
  }
  const account: BeaconAccount = { id: accountId, ...(accountName === undefined ? {} : { name: accountName }) };
  if (!/^[0-9a-f]{32}$/.test(accountId)) return { kind: "failed", step: "accounts", status: 0 };
  const acct = `/accounts/${accountId}/workers`;

  if (opts.otherThan !== undefined) {
    const r = await call("GET", `${acct}/subdomain`);
    // Not knowing is not "another account": nothing is made until the answer is in.
    if (r.status === 0 || r.status >= 500) return { kind: "failed", step: "subdomain", status: r.status };
    if (ok(r) && isRecord(r.body?.result) && r.body.result.subdomain === opts.otherThan) return { kind: "same_account" };
  }

  // 2. a script name nobody uses in this account, read before anything is created
  const list = await call("GET", `${acct}/scripts`);
  if (!ok(list) || !Array.isArray(list.body?.result)) return { kind: "failed", step: "scripts", status: list.status };
  const used = new Set((list.body.result as unknown[]).map((s) => (isRecord(s) && typeof s.id === "string" ? s.id : "")));
  const present = [...used].filter((n) => SCRIPT_NAME.test(n)).sort();
  if (opts.stopIfPresent === true && present.some((n) => opts.madeHere?.has(`${accountId}/${n}`) !== true)) return { kind: "existing", account, scripts: present };
  const replace = opts.replace;
  let scriptName: string;
  let replaced: Record<string, unknown> | undefined;
  let doomed: readonly string[] = [];
  if (replace === undefined) {
    scriptName = freshScriptName();
    if (used.has(scriptName)) return { kind: "no_free_name" }; // never in practice; never replace what is there
  } else if (replace.mode === "start_over" && replace.all !== undefined) {
    // Only in the account the person saw them in, and only the ones they saw (and the new one an earlier try may have left half made).
    if (replace.confirmed?.accountId !== accountId) return { kind: "no_beacon" };
    scriptName = replace.script ?? freshScriptName();
    if (!SCRIPT_NAME.test(scriptName)) return { kind: "no_beacon" };
    doomed = present.filter((n) => replace.all?.includes(n) === true || n === replace.script);
  } else {
    // What was confirmed, when this is the account it was confirmed for.
    const agreed = replace.confirmed?.accountId === accountId ? replace.confirmed : undefined;
    const meant = replace.script ?? present.find((n) => n === agreed?.script);
    if (meant === undefined && present.length > 1) {
      // When each was last changed, so the person can tell them apart; left out where the provider does not say.
      const changed = (list.body.result as unknown[]).flatMap((s): [string, number][] => {
        const at = isRecord(s) && typeof s.id === "string" && typeof s.modified_on === "string" ? Date.parse(s.modified_on) : Number.NaN;
        return isRecord(s) && present.includes(s.id as string) && Number.isFinite(at) ? [[s.id as string, at]] : [];
      });
      return { kind: "choose_beacon", accountId, scripts: present, ...(changed.length === 0 ? {} : { changedAt: Object.fromEntries(changed) }) };
    }
    const target = meant ?? present[0];
    // A missing Beacon is made again only after "start over" deleted it (`script` names it then).
    if (target === undefined || !SCRIPT_NAME.test(target) || (!used.has(target) && (replace.mode !== "start_over" || replace.script === undefined || agreed === undefined))) return { kind: "no_beacon" };
    if (agreed?.script !== target) return { kind: "confirm", account, script: target };
    scriptName = target;
    if (replace.mode === "start_over") doomed = used.has(target) ? [target] : [];
    else {
      const script = (list.body.result as unknown[]).find((x) => isRecord(x) && x.id === target);
      const kept = isRecord(script) && typeof script.migration_tag === "string" ? updateMetadata(release.config, script.migration_tag) : null;
      if (kept === null) return { kind: "cannot_update" };
      // The owner's own settings are kept as an update keeps them; only the setup value is set anew.
      replaced = { ...kept, bindings: [...(kept.bindings as Record<string, unknown>[]), { type: "secret_text", name: "OM_ADMISSION", text: admissionHex }] };
    }
  }

  // 3. the account's workers.dev name, made if missing (PROVISIONING_AND_BOOTSTRAP section 9)
  let sub: string | undefined;
  const got = await call("GET", `${acct}/subdomain`);
  const have = isRecord(got.body?.result) ? got.body.result.subdomain : undefined;
  if (ok(got) && typeof have === "string" && have !== "") sub = have;
  else {
    const random = opts.randomName ?? (() => `om-${Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => (b % 36).toString(36)).join("")}`);
    for (let i = 0; i < 3 && sub === undefined; i++) {
      const name = random();
      const put = await call("PUT", `${acct}/subdomain`, JSON.stringify({ subdomain: name }));
      const made = isRecord(put.body?.result) ? put.body.result.subdomain : undefined;
      if (ok(put)) sub = typeof made === "string" && made !== "" ? made : name;
      else if (i === 2) return { kind: "failed", step: "subdomain", status: put.status };
    }
  }
  if (sub === undefined || !/^[a-z0-9-]{1,63}$/.test(sub)) return { kind: "failed", step: "subdomain", status: 0 };

  // 4. "start over": the old Beacon and everything on it goes, then the same name is made afresh
  if (doomed.length > 0) replace?.deleting?.(scriptName);
  for (const [i, name] of doomed.entries()) {
    const gone = await call("DELETE", `${acct}/scripts/${name}?force=true`);
    // It was in the list just read, so a "not found" is not "already gone" (a pass-through without the delete call answers so).
    if (!ok(gone)) return { kind: "failed", step: "delete", status: gone.status, ...(i > 0 ? { partly: true as const } : {}) };
    // What was made for its calls goes with it; the new one, under another name, gets its own.
    if (name !== scriptName && opts.calls !== undefined) await removeCalls(call, accountId, name);
  }

  // 5. upload the verified Worker with the signed configuration and the setup value
  opts.madeHere?.add(`${accountId}/${scriptName}`); // before the upload: a lost answer may still have made it
  const calls = opts.calls === undefined ? undefined : await prepareCalls(call, opts.calls, accountId, scriptName, replaced !== undefined);
  const bucket = opts.storage === true ? await prepareStorage(call, accountId, scriptName, replaced !== undefined) : undefined;
  const plain = withCalls(replaced ?? uploadMetadata(release.config, admissionHex), calls);
  const put = (metadata: Record<string, unknown>): ReturnType<typeof call> => call("PUT", `${acct}/scripts/${scriptName}`, uploadForm(metadata, release.worker), false);
  let up = await put(withStorage(plain, bucket));
  // The bucket is never required: an upload refused with it is tried once without.
  if (withStorage(plain, bucket) !== plain && up.status >= 400 && up.status < 500) up = await put(plain);
  if (!ok(up)) {
    await undoCalls(calls, up);
    return { kind: "failed", step: "upload", status: up.status };
  }

  // 6. reachable on workers.dev, no preview addresses
  const on = await call("POST", `${acct}/scripts/${scriptName}/subdomain`, JSON.stringify({ enabled: true, previews_enabled: false }));
  if (!ok(on)) return { kind: "failed", step: "enable", status: on.status };
  return { kind: "deployed", scriptName, baseUrl: `${SECURE}://${scriptName}.${sub}.workers.dev`, ...(calls?.ok === false ? { callsOff: true as const } : {}) };
}

// ---- Putting a newer release over the person's own Beacon (ADR-0358) ----

/** The script and account name in a Beacon's own workers.dev address, or `undefined` when it is not one the setup could have made (another host, a custom domain, another script name). */
export function relayAddress(baseUrl: string): { readonly scriptName: string; readonly subdomain: string } | undefined {
  let u: URL;
  try { u = new URL(baseUrl); } catch { return undefined; }
  const m = new RegExp(`^(${SCRIPT})\\.([a-z0-9-]{1,63})\\.workers\\.dev$`).exec(u.hostname);
  return u.protocol !== "https:" || u.port !== "" || u.pathname !== "/" || m === null ? undefined : { scriptName: m[1] as string, subdomain: m[2] as string };
}

export type UpdateResult =
  | { readonly kind: "uploaded"; readonly callsOff?: true }
  /** `calls.only`: the account did not give the help for calls, so nothing was changed. */
  | { readonly kind: "calls_refused" }
  /** `storage`: the account did not give a bucket, so nothing was changed. */
  | { readonly kind: "storage_refused" }
  /** None of the accounts of this sign-in is the one the Beacon's address belongs to. */
  | { readonly kind: "wrong_account" }
  /** The Beacon is no longer in its account, or its stored data is not something this release can take over safely. Nothing was changed. */
  | { readonly kind: "cannot_update" }
  /** `upload` with status 0 or 5xx: the answer was lost, so the new release may be in place all the same; ask the Beacon. `callsOff`: if it is, then without the help for calls. */
  | { readonly kind: "failed"; readonly step: "accounts" | "subdomain" | "scripts" | "upload"; readonly status: number; readonly callsOff?: true };

/** The account whose workers.dev name is the one in a Beacon's address, so a sign-in to another account never acts on anything. */
async function accountOf(call: ReturnType<typeof caller>, subdomain: string): Promise<
  | { readonly kind: "ok"; readonly acct: string; readonly id: string }
  | { readonly kind: "wrong_account" }
  | { readonly kind: "failed"; readonly step: "accounts" | "subdomain"; readonly status: number }
> {
  const listed = await call("GET", "/accounts?per_page=50");
  const accounts = accountsIn(listed);
  if (accounts === null) return { kind: "failed", step: "accounts", status: listed.status };
  let unread: number | undefined;
  for (const a of accounts) {
    if (!/^[0-9a-f]{32}$/.test(a.id)) continue;
    const r = await call("GET", `/accounts/${a.id}/workers/subdomain`);
    if (isOk(r) && isRecord(r.body?.result) && r.body.result.subdomain === subdomain) return { kind: "ok", acct: `/accounts/${a.id}/workers`, id: a.id };
    if (r.status === 0 || r.status >= 500) unread = r.status;
  }
  // An account that could not be read is not "the wrong account": the person is told to try again.
  return unread === undefined ? { kind: "wrong_account" } : { kind: "failed", step: "subdomain", status: unread };
}

/**
 * Replaces the code of the Worker that answers at `baseUrl` with the verified release. The account is found by its workers.dev name,
 * which must be the one in the address, so a sign-in to another account changes nothing. The upload is one step at the provider: it is
 * taken whole or the old release keeps running. `calls`: help for calls is set up in the same step (ADR-0381); `only`: that is what it is for,
 * so nothing is uploaded without it.
 */
export async function updateRelay(api: ApiAccess, release: VerifiedRelease, baseUrl: string, calls?: { readonly profile: CallsProfile; readonly only: boolean }, storage?: { readonly only: boolean }): Promise<UpdateResult> {
  const at = relayAddress(baseUrl);
  if (at === undefined) return { kind: "cannot_update" };
  const call = caller(api);
  const found = await accountOf(call, at.subdomain);
  if (found.kind !== "ok") return found;
  const { acct } = found;
  const scripts = await call("GET", `${acct}/scripts`);
  if (!isOk(scripts) || !Array.isArray(scripts.body?.result)) return { kind: "failed", step: "scripts", status: scripts.status };
  const script = (scripts.body.result as unknown[]).find((x) => isRecord(x) && x.id === at.scriptName);
  if (!isRecord(script)) return { kind: "cannot_update" }; // the right account, but the Beacon was removed from it
  const metadata = typeof script.migration_tag === "string" ? updateMetadata(release.config, script.migration_tag) : null;
  if (metadata === null) return { kind: "cannot_update" };
  const prepared = calls === undefined ? undefined : await prepareCalls(call, calls.profile, found.id, at.scriptName, true);
  if (prepared?.ok === false && calls?.only === true) return { kind: "calls_refused" };
  const bucket = storage === undefined ? undefined : await prepareStorage(call, found.id, at.scriptName, true);
  if (bucket?.ok === false && storage?.only === true) return { kind: "storage_refused" };
  const plain = withCalls(metadata, prepared);
  const put = (body: Record<string, unknown>): ReturnType<typeof call> => call("PUT", `${acct}/scripts/${at.scriptName}`, uploadForm(body, release.worker), false);
  let up = await put(withStorage(plain, bucket));
  if (storage?.only === false && withStorage(plain, bucket) !== plain && up.status >= 400 && up.status < 500) up = await put(plain);
  const callsOff = prepared?.ok === false ? { callsOff: true as const } : {};
  if (isOk(up)) return { kind: "uploaded", ...callsOff };
  await undoCalls(prepared, up);
  return { kind: "failed", step: "upload", status: up.status, ...callsOff };
}

// ---- Removing the person's own Beacon after a profile was deleted (ADR-0377 decision 3) ----

export type RemoveResult =
  /** The account no longer lists it. */
  | { readonly kind: "removed" }
  | { readonly kind: "wrong_account" }
  /** Its address is not one setup makes, so there is nothing OM can name to the provider. */
  | { readonly kind: "cannot_remove" }
  /** It may or may not be gone: the answer was lost, or the account still lists it after saying yes. */
  | { readonly kind: "unknown" }
  /** It is still there. */
  | { readonly kind: "failed"; readonly step: "accounts" | "subdomain" | "scripts" | "delete"; readonly status: number };

/**
 * Deletes the Worker that answers at `baseUrl` with everything stored on it. What the delete call says is not enough: the account is asked
 * again what it holds, and only its list without the Beacon counts as removed (or a clear yes, when the list cannot be read afterwards).
 * `calls`: what setup made there for calls (ADR-0381) goes with it.
 */
export async function removeRelay(api: ApiAccess, baseUrl: string, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), calls = false): Promise<RemoveResult> {
  const at = relayAddress(baseUrl);
  if (at === undefined) return { kind: "cannot_remove" };
  const call = caller(api);
  const found = await accountOf(call, at.subdomain);
  if (found.kind !== "ok") return found;
  const r = await removeWorker(call, found.acct, at.scriptName, wait);
  if (r.kind === "removed" && calls) await removeCalls(call, found.id, at.scriptName); // the Beacon is gone either way
  return r;
}

async function removeWorker(call: ReturnType<typeof caller>, acct: string, scriptName: string, wait: (ms: number) => Promise<void>): Promise<RemoveResult> {
  const look = async (): Promise<{ readonly there: boolean | undefined; readonly status: number }> => {
    const r = await call("GET", `${acct}/scripts`);
    if (!isOk(r) || !Array.isArray(r.body?.result)) return { there: undefined, status: r.status };
    return { there: (r.body.result as unknown[]).some((x) => isRecord(x) && x.id === scriptName), status: r.status };
  };
  const before = await look();
  if (before.there === undefined) return { kind: "failed", step: "scripts", status: before.status };
  if (!before.there) return { kind: "removed" }; // an earlier try did it, or the person did it there
  const gone = await call("DELETE", `${acct}/scripts/${scriptName}?force=true`);
  const said = isOk(gone) ? "yes" : gone.status === 0 || gone.status >= 500 ? "lost" : "no";
  let after = await look();
  // The list can lag a moment behind a delete that went through.
  for (let i = 0; i < 3 && after.there !== false && said !== "no"; i++) { await wait(2_000); after = await look(); }
  if (after.there === false) return { kind: "removed" };
  if (after.there === undefined) return said === "yes" ? { kind: "removed" } : { kind: "unknown" };
  return said === "yes" ? { kind: "unknown" } : { kind: "failed", step: "delete", status: gone.status };
}

// ---- Which Beacons the account has, and removing the extra ones (ADR-0470) ----

export interface AccountBeacon {
  readonly script: string;
  /** Where it answers; left out only when the account has no workers.dev name. */
  readonly address?: string;
  /** When its program was last changed (ms), where the provider says. */
  readonly changedAt?: number;
}
export type ListResult =
  | { readonly kind: "listed"; readonly accountId: string; readonly beacons: readonly AccountBeacon[] }
  | { readonly kind: "choose_account"; readonly accounts: readonly CloudflareAccount[] }
  | { readonly kind: "no_account" }
  | { readonly kind: "failed"; readonly step: "accounts" | "subdomain" | "scripts"; readonly status: number };

/** Every Worker of the signed-in account that has a name OM gives a Beacon. Reads only. */
export async function listRelays(api: ApiAccess, accountId?: string): Promise<ListResult> {
  const call = caller(api);
  let id = accountId;
  if (id === undefined) {
    const r = await call("GET", "/accounts?per_page=50");
    const accounts = accountsIn(r);
    if (accounts === null) return { kind: "failed", step: "accounts", status: r.status };
    if (accounts.length === 0) return { kind: "no_account" };
    if (accounts.length > 1) return { kind: "choose_account", accounts };
    id = (accounts[0] as CloudflareAccount).id;
  }
  if (!/^[0-9a-f]{32}$/.test(id)) return { kind: "failed", step: "accounts", status: 0 };
  const acct = `/accounts/${id}/workers`;
  const list = await call("GET", `${acct}/scripts`);
  if (!isOk(list) || !Array.isArray(list.body?.result)) return { kind: "failed", step: "scripts", status: list.status };
  const found = (list.body.result as unknown[]).flatMap((s) => (isRecord(s) && typeof s.id === "string" && SCRIPT_NAME.test(s.id) ? [{ script: s.id, at: typeof s.modified_on === "string" ? Date.parse(s.modified_on) : Number.NaN }] : []));
  if (found.length === 0) return { kind: "listed", accountId: id, beacons: [] };
  // Without the account's name nothing says which one is in use, so nothing is listed.
  const got = await call("GET", `${acct}/subdomain`);
  const sub = isOk(got) && isRecord(got.body?.result) ? got.body.result.subdomain : undefined;
  if (typeof sub !== "string" || !/^[a-z0-9-]{1,63}$/.test(sub)) return { kind: "failed", step: "subdomain", status: got.status };
  return {
    kind: "listed", accountId: id,
    beacons: found.sort((a, b) => a.script.localeCompare(b.script)).map(({ script, at }) => ({ script, address: `${SECURE}://${script}.${sub}.workers.dev`, ...(Number.isFinite(at) ? { changedAt: at } : {}) })),
  };
}

/** Deletes one Beacon the account listed, with everything stored on it, and says "removed" only as `removeRelay` does. */
export async function removeListedRelay(api: ApiAccess, accountId: string, script: string, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), calls = false): Promise<RemoveResult> {
  if (!/^[0-9a-f]{32}$/.test(accountId) || !SCRIPT_NAME.test(script)) return { kind: "cannot_remove" };
  const call = caller(api);
  const r = await removeWorker(call, `/accounts/${accountId}/workers`, script, wait);
  if (r.kind === "removed" && calls) await removeCalls(call, accountId, script);
  return r;
}
