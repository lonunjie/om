// After an account was recovered on this device (ADR-0377 decision 2, "I lost my other device"), the Beacon still admits the devices
// the account no longer has: a new main secret does not end device admissions, and the map from hash to device was only in the lost
// device's Core. Recovery leaves this device as the only one, so every admission listed then is ended. The list is taken once and
// remembered, and a retry skips what was admitted after the recovery, so it never ends a device added later.
import { ADMISSION_HEADER, DEVICES_PATH, isAdmissionHash, toBase64Url } from "@om/home-wire";
import { readAdmission, type SecretStore } from "@om/provider-http";

const PENDING = "om-recovered-beacon-v1";

interface Pending { readonly baseUrl: string; readonly at: number; readonly hashes?: readonly string[] }

export interface RecoveredBeaconInput {
  readonly secrets: SecretStore;
  readonly fetch?: typeof fetch;
  readonly store?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
}

const pageStore = (): RecoveredBeaconInput["store"] => {
  try { return globalThis.localStorage; } catch { return undefined; }
};

export function createRecoveredBeacon({ secrets, fetch: fetchFn = (...a) => globalThis.fetch(...a), store = pageStore() }: RecoveredBeaconInput) {
  const read = (): Pending | undefined => {
    try {
      const p = JSON.parse(store?.getItem(PENDING) ?? "null") as { baseUrl?: unknown; at?: unknown; hashes?: unknown } | null;
      if (typeof p?.baseUrl !== "string" || typeof p.at !== "number") return undefined;
      return { baseUrl: p.baseUrl, at: p.at, ...(Array.isArray(p.hashes) ? { hashes: p.hashes.filter(isAdmissionHash) } : {}) };
    } catch { return undefined; }
  };
  const write = (p: Pending | undefined): void => {
    try { if (p === undefined) store?.removeItem(PENDING); else store?.setItem(PENDING, JSON.stringify(p)); } catch { /* storage refused: it is tried once, now */ }
  };

  /** Ends what is left. `false`: something is still admitted and will be tried again. */
  const run = async (pending: Pending, retry: boolean): Promise<boolean> => {
    try {
      const admission = await readAdmission(secrets, pending.baseUrl);
      if (admission === undefined) return false;
      const base = `${pending.baseUrl.replace(/\/+$/, "")}${DEVICES_PATH}`;
      const headers = { [ADMISSION_HEADER]: toBase64Url(admission) };
      const ask = (url: string, method: string): Promise<Response> => fetchFn(url, { method, headers, credentials: "omit", cache: "no-store" });
      let hashes = pending.hashes;
      if (hashes === undefined) {
        const r = await ask(base, "GET");
        // A Beacon without device admissions, or one this device holds no main secret for: there is nothing it can end.
        if (r.status === 404 || r.status === 401) { write(undefined); return true; }
        if (!r.ok) return false;
        const body = await r.json() as { devices?: readonly { admission_hash?: unknown; admitted_at?: unknown }[] };
        // The Beacon counts in seconds.
        hashes = (body.devices ?? []).filter((d) => !retry || (typeof d.admitted_at === "number" && d.admitted_at <= pending.at / 1000)).map((d) => d.admission_hash).filter(isAdmissionHash);
        write({ ...pending, hashes });
      }
      const left: string[] = [];
      for (const hash of hashes) {
        const r = await ask(`${base}/${hash}`, "DELETE").catch(() => undefined);
        if (r?.ok !== true) left.push(hash);
      }
      write(left.length === 0 ? undefined : { ...pending, hashes: left });
      return left.length === 0;
    } catch { return false; }
  };

  return {
    /** The account was just recovered on the Beacon at `baseUrl`. */
    start: (baseUrl: string): Promise<boolean> => {
      const pending = { baseUrl, at: Date.now() };
      write(pending);
      return run(pending, false);
    },
    /** Carries on with a clean-up that did not finish; does nothing otherwise. */
    finish: async (): Promise<boolean> => { const p = read(); return p === undefined ? true : run(p, true); },
  };
}
