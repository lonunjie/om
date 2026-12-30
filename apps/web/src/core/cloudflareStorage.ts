// Files kept on the Beacon (ADR-0425, amendment 2026-12-30): an R2 bucket in the person's own Cloudflare account, bound to their Beacon
// as OM_STORE by the same short sign-in. Asked for at setup and update and from its own card, and never required: a person may decline
// it on Cloudflare's screen. OM never turns on R2, subscribes to anything or adds a way to pay: where the account has no R2, the Beacon
// is made without it, and the card says why when pressed.

/** The build's part of it. Without it nothing is asked for, made or said. */
export interface StorageProfile {
  /** Asked for beside the setup's own scopes. */
  readonly scopes: readonly string[];
}
export interface StorageEnv { readonly VITE_OM_CF_OAUTH_STORAGE_SCOPES?: string | undefined }
export function readStorageProfile(env: StorageEnv): StorageProfile | undefined {
  const scopes = (env.VITE_OM_CF_OAUTH_STORAGE_SCOPES ?? "").split(/\s+/).filter(Boolean);
  return scopes.length === 0 ? undefined : { scopes };
}

type Answer = { readonly status: number; readonly body: { readonly success?: boolean; readonly result?: unknown; readonly errors?: unknown } | null };
type Call = (method: string, path: string, body?: BodyInit) => Promise<Answer>;

export const STORE_BINDING = "OM_STORE";
/** The bucket's name, so the person can see what it is for and a second try finds it again. */
export const bucketName = (script: string): string => `om-files-${script}`.slice(0, 63);
/** Cloudflare's code for "this bucket is already yours". */
const ALREADY_OWNED = 10004;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ok = (r: Answer): boolean => r.status >= 200 && r.status < 300 && r.body?.success !== false;

/** The upload's metadata with the bucket in it. */
export const withStorage = (metadata: Record<string, unknown>, p: PreparedStorage | undefined): Record<string, unknown> =>
  (p?.ok !== true || p.bindings.length === 0 ? metadata : { ...metadata, bindings: [...((metadata.bindings ?? []) as unknown[]), ...p.bindings] });

export type PreparedStorage =
  /** Added to the upload; none when the Beacon has the binding already. A bucket made and then not bound stays, empty and free. */
  | { readonly ok: true; readonly bindings: readonly { readonly type: "r2_bucket"; readonly name: string; readonly bucket_name: string }[] }
  /** The account said no (R2 not turned on, or not allowed), or did not answer. Nothing was changed. */
  | { readonly ok: false };

/** `existing`: the Beacon is in the account already, so what is bound to it is read first. */
export async function prepareStorage(call: Call, accountId: string, script: string, existing: boolean): Promise<PreparedStorage> {
  const settings = existing ? await call("GET", `/accounts/${accountId}/workers/scripts/${script}/settings`) : undefined;
  const bound = settings === undefined ? [] : ok(settings) && isRecord(settings.body?.result) && Array.isArray(settings.body.result.bindings) ? (settings.body.result.bindings as unknown[]) : undefined;
  if (bound === undefined) return { ok: false }; // not known: the owner's own bucket must not be replaced
  if (bound.some((b) => isRecord(b) && b.name === STORE_BINDING)) return { ok: true, bindings: [] };
  const name = bucketName(script);
  const made = await call("POST", `/accounts/${accountId}/r2/buckets`, JSON.stringify({ name }));
  const exists = Array.isArray(made.body?.errors) && (made.body.errors as unknown[]).some((e) => isRecord(e) && e.code === ALREADY_OWNED);
  return ok(made) || exists ? { ok: true, bindings: [{ type: "r2_bucket", name: STORE_BINDING, bucket_name: name }] } : { ok: false };
}
