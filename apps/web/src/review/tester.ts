// SPDX-License-Identifier: MPL-2.0
// A test account on a review Beacon (home-api.md section 12, ADR-0461). This device makes one account (one admission secret), and its two
// profiles, Tester A and Tester B, share it. The app talks to that Beacon alone; the Beacon enforces the account's limits and lifetime.
import { toBase64Url } from "@om/home-wire";
import type { DeviceVault } from "@om/platform-api";
import { adoptAdmission, createIndexedDbSecretStore, createMemorySecretStore, pendingAdmissionHash, readAdmission } from "@om/provider-http";
import { saveRelayUrl, type ProviderEnv } from "../core/providerConfig";
import type { TestLink } from "./link";

const KEY = "om.tester-v1";

/** `paired`: both profiles exist and are connected. `link`: the fragment the account came from, for a new account after this one ends. */
export interface TesterRecord { readonly beacon: string; readonly link: string; readonly paired: boolean }

export function readTester(): TesterRecord | null {
  try {
    const v = JSON.parse(globalThis.localStorage.getItem(KEY) ?? "null") as Partial<TesterRecord> | null;
    return typeof v?.beacon === "string" && typeof v.link === "string" ? { beacon: v.beacon, link: v.link, paired: v.paired === true } : null;
  } catch { return null; }
}
export function writeTester(t: TesterRecord | null): void {
  try { if (t === null) globalThis.localStorage.removeItem(KEY); else globalThis.localStorage.setItem(KEY, JSON.stringify(t)); } catch { /* blocked storage: a reload then forgets the account */ }
}

const doFetch = (env: ProviderEnv): typeof fetch => env.fetch ?? globalThis.fetch.bind(globalThis);

/** `gone`: the link was revoked, expired or is unknown. `unavailable`: try again. */
export async function joinAsTester(env: ProviderEnv, link: TestLink, fragment: string): Promise<"joined" | "gone" | "unavailable"> {
  // A secret of its own, held in memory until the account exists. The stored pending one may already be the main secret of a Beacon this person
  // is setting up, and a link must never be able to have that sent to the address it names.
  const fresh = createMemorySecretStore();
  const hash = await pendingAdmissionHash(fresh);
  let r: Response;
  try {
    r = await doFetch(env)(`${link.beacon}/v1/review/redeem`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: link.token, admission_hash: hash }) });
  } catch { return "unavailable"; }
  if (r.status !== 200) return r.status >= 500 || r.status === 429 ? "unavailable" : "gone";
  const kept = createIndexedDbSecretStore(env.indexedDB);
  const secrets = { get: (name: string) => fresh.get(name), put: (name: string, value: Uint8Array) => (value.length === 0 ? fresh : kept).put(name, value) }; // the used-up pending slot stays in memory
  if (!(await adoptAdmission(secrets, link.beacon)) || !(await saveRelayUrl(env, link.beacon))) return "unavailable";
  writeTester({ beacon: link.beacon, link: fragment, paired: false });
  return "joined";
}

/** Whether the Beacon says this account is over. An unreachable Beacon says nothing, so the account is still taken as live. */
export async function testerEnded(env: ProviderEnv, beacon: string): Promise<boolean> {
  const secret = await readAdmission(createIndexedDbSecretStore(env.indexedDB), beacon);
  if (secret === undefined) return true;
  try {
    const r = await doFetch(env)(`${beacon}/v1/review/self`, { headers: { "om-admission": toBase64Url(secret) } });
    if (r.status === 401) return true;
    return r.status === 200 && ((await r.json()) as { state?: unknown }).state === "ended";
  } catch { return false; }
}

/** A fetch that reaches the review Beacon and nothing else: a contact or address elsewhere cannot be asked (enforced in the app only). */
export function onlyBeacon(beacon: string, inner: typeof fetch = globalThis.fetch.bind(globalThis)): typeof fetch {
  const origin = new URL(beacon).origin;
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.origin === origin ? inner(input, init) : Promise.reject(new TypeError("outside the review Beacon"));
  };
}

/** Removes the ended account's profiles and keys from this device. */
export async function forgetTester(env: ProviderEnv, vault: Pick<DeviceVault, "deleteProfileVault">, registry: { list(): Promise<readonly Parameters<DeviceVault["deleteProfileVault"]>[0][]>; remove(id: Parameters<DeviceVault["deleteProfileVault"]>[0]): Promise<unknown> }): Promise<boolean> {
  for (const id of await registry.list()) {
    if (!(await vault.deleteProfileVault(id)).ok) return false;
    await registry.remove(id);
  }
  await saveRelayUrl(env, undefined);
  writeTester(null);
  return true;
}
