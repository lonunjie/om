// Help for calls, set up with the Beacon (ADR-0381): a Realtime app that forwards group calls and a TURN key for networks that block direct
// calls, both made in the person's own Cloudflare account by the same short sign-in. Their secrets come back once, in the answer to "create",
// and go straight into the Worker's upload as secret bindings: never into this device's storage, a log or an address.
//
// Nothing here may stand in the way of the Beacon. A refusal of any kind means a Beacon without this help, and the person is told in plain
// words. OM never subscribes to anything or adds a way to pay; the Home's own monthly stop (ADR-0304) is unchanged.

/** The build's part of it. Without it nothing is asked for, made or said. */
export interface CallsProfile {
  /** Asked for beside the setup's own scopes. */
  readonly scopes: readonly string[];
  /** Where the Beacon reaches the forwarder and the TURN issuer (`OM_REALTIME_API_BASE`). */
  readonly apiBase: string;
  /** What a direct call uses to find its own address (`OM_MEDIA_STUN`). */
  readonly stun?: string;
}
export interface CallsEnv {
  readonly VITE_OM_CF_OAUTH_CALLS_SCOPES?: string | undefined;
  readonly VITE_OM_CF_CALLS_API_URL?: string | undefined;
  readonly VITE_OM_CF_CALLS_STUN?: string | undefined;
}
export function readCallsProfile(env: CallsEnv): CallsProfile | undefined {
  const scopes = (env.VITE_OM_CF_OAUTH_CALLS_SCOPES ?? "").split(/\s+/).filter(Boolean);
  const stun = env.VITE_OM_CF_CALLS_STUN?.trim() ?? "";
  if (scopes.length === 0) return undefined;
  try {
    const u = new URL(env.VITE_OM_CF_CALLS_API_URL ?? "");
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "") return undefined;
    return { scopes, apiBase: u.href.replace(/\/+$/, ""), ...(/^stuns?:[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(stun) ? { stun } : {}) };
  } catch { return undefined; }
}

type Call = (method: string, path: string, body?: BodyInit) => Promise<{ readonly status: number; readonly body: { readonly success?: boolean; readonly result?: unknown } | null }>;
type Answer = Awaited<ReturnType<Call>>;
interface SecretBinding { readonly type: "secret_text"; readonly name: string; readonly text: string }

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const rows = (r: Answer): Record<string, unknown>[] | null =>
  (r.status >= 200 && r.status < 300 && r.body?.success !== false && Array.isArray(r.body?.result) ? (r.body.result as unknown[]).filter(isRecord) : null);

/** What each kind is called at the provider, and the Worker settings it fills. */
const KINDS = [
  { path: "sfu_apps", id: "OM_REALTIME_APP_ID", token: "OM_REALTIME_APP_TOKEN" },
  { path: "turn_keys", id: "OM_REALTIME_TURN_KEY_ID", token: "OM_REALTIME_TURN_KEY_TOKEN" },
] as const;
/** The owner's own issuer of TURN permits, a service binding. The Beacon uses it before any TURN key (ADR-0221). */
const ISSUER = "MEDIA_TURN";
const ID = /^[0-9a-f]{32}$/;
const SECRET = /^[A-Za-z0-9._~-]{16,512}$/;
/** The name in the person's account, so they can see what it is for and OM finds only its own. */
export const callsName = (script: string): string => `OM calls (${script})`;

/** Deletes what OM made there for this Beacon and nothing else. Best effort: a leftover does nothing and costs nothing. */
export async function removeCalls(call: Call, accountId: string, script: string, kinds: readonly { readonly path: string }[] = KINDS): Promise<void> {
  for (const { path } of kinds) {
    const base = `/accounts/${accountId}/realtime/${path}`;
    for (const x of rows(await call("GET", base)) ?? []) {
      if (x.name === callsName(script) && typeof x.uid === "string" && ID.test(x.uid)) await call("DELETE", `${base}/${x.uid}`);
    }
  }
}

export type PreparedCalls =
  /** `bindings` go into the upload; empty when the Beacon has everything already. `undo` after an upload that was refused for certain. */
  | { readonly ok: true; readonly bindings: readonly SecretBinding[]; readonly undo: () => Promise<void>; readonly keepIssuer: boolean }
  /** The account said no, or did not answer. Whatever was made on the way is gone again. */
  | { readonly ok: false; readonly keepIssuer: boolean };
// `keepIssuer`: the owner's own issuer is bound, and an upload drops a service binding that it is not told to keep.

/** The names of everything set on the Worker, secret or not; undefined when that cannot be read. The values of plain settings are not looked at. */
const namesOn = (r: Answer): ReadonlySet<unknown> | undefined => {
  const result = r.status >= 200 && r.status < 300 && r.body?.success !== false ? r.body?.result : undefined;
  return isRecord(result) && Array.isArray(result.bindings) ? new Set((result.bindings as unknown[]).filter(isRecord).map((b) => b.name)) : undefined;
};

/**
 * Makes what `script` still lacks. `exists`: the Worker is there already, so the names of what its owner set by hand are looked up first and
 * left alone.
 */
export async function prepareCalls(call: Call, calls: CallsProfile, accountId: string, script: string, exists: boolean): Promise<PreparedCalls> {
  const held = exists ? namesOn(await call("GET", `/accounts/${accountId}/workers/scripts/${script}/settings`)) : new Set();
  if (held === undefined) return { ok: false, keepIssuer: false }; // not known: nothing may be replaced
  const keepIssuer = held.has(ISSUER);
  const missing = KINDS.filter((k) => !held.has(k.id) && !held.has(k.token) && !(k.path === "turn_keys" && keepIssuer));
  const bindings: SecretBinding[] = [];
  const set = (name: string, text: string): void => { if (!held.has(name)) bindings.push({ type: "secret_text", name, text }); };
  // The Beacon holds no secret for these, so one of the same name is left from a setup that did not finish or a Beacon that is gone.
  await removeCalls(call, accountId, script, missing);
  const made: string[] = [];
  const undo = async (): Promise<void> => { for (const path of made) await call("DELETE", path); };
  for (const k of missing) {
    const base = `/accounts/${accountId}/realtime/${k.path}`;
    const r = await call("POST", base, JSON.stringify({ name: callsName(script) }));
    const x = r.status >= 200 && r.status < 300 && r.body?.success !== false && isRecord(r.body?.result) ? r.body.result : {};
    if (typeof x.uid === "string" && ID.test(x.uid)) made.push(`${base}/${x.uid}`);
    if (typeof x.uid !== "string" || !ID.test(x.uid) || typeof x.secret !== "string" || !SECRET.test(x.secret)) { await undo(); return { ok: false, keepIssuer }; }
    set(k.id, x.uid);
    set(k.token, x.secret);
    if (k.path === "turn_keys" && calls.stun !== undefined) set("OM_MEDIA_STUN", calls.stun);
  }
  if (missing.length > 0) set("OM_REALTIME_API_BASE", calls.apiBase);
  return { ok: true, bindings, undo, keepIssuer };
}
