// "I already use OM" (ADR-0377): a new device uses the Beacon of the person's other device, with no Cloudflare sign-in. The address comes from
// the link that device shows. This device makes an admission secret of its own for that address; only its hash is sent, inside the sealed link
// request, for the other device to have the Beacon admit. Until then the Beacon refuses this device, so the address is kept only as long
// as the link is under way or an account exists here.
import { checkProviderUrl, createIndexedDbSecretStore, holdsMainAdmission, newDeviceAdmission, probeHome, readAdmission, type SecretStore } from "@om/provider-http";
import { deviceLinkBeacon } from "@om/platform-api";
import type { DeviceLinkRequest, ExistingBeaconServices } from "@om/ui";
import { createProfileRegistry } from "./registry";
import { resolveProviderChoice, saveRelayUrl, type ProviderEnv } from "./providerConfig";

/** The address of a Beacon another device set up and this one uses. Kept while this device uses it. */
const SHARED = "beacon-shared-v1";
/** In memory only: the link carries a one-time secret and lasts minutes. */
let held: DeviceLinkRequest | undefined;
/** The person was past the landing page on this page load, also when the link then came to nothing. */
let tried = false;
export const triedExistingBeacon = (): boolean => tried;

async function sharedBeacon(secrets: SecretStore): Promise<string | undefined> {
  const raw = await secrets.get(SHARED);
  return raw === undefined || raw.length === 0 ? undefined : new TextDecoder().decode(raw);
}

/** True when this device uses this Beacon through an admission another device had made for it: what belongs to the main secret is not offered here. */
export async function usesSharedBeacon(secrets: SecretStore, baseUrl: string): Promise<boolean> {
  return (await sharedBeacon(secrets)) === baseUrl;
}

/**
 * Called before the configuration is read. A link that never finished (the page reloaded on the way), or an account deleted here, leaves the
 * address of a Beacon that refuses this device: first run would then make an account that can receive nothing. So it is forgotten.
 */
export async function forgetAbandonedBeacon(env: ProviderEnv): Promise<void> {
  if (held !== undefined) return;
  const secrets = createIndexedDbSecretStore(env.indexedDB);
  const shared = await sharedBeacon(secrets);
  if (shared === undefined || (await createProfileRegistry(env.indexedDB).list()).length > 0) return;
  if ((await resolveProviderChoice(env))?.config.baseUrl === shared) await saveRelayUrl(env, undefined);
  await secrets.put(SHARED, new Uint8Array(0));
}

export function createExistingBeacon(env: ProviderEnv, reconnect: () => void): ExistingBeaconServices {
  const secrets = createIndexedDbSecretStore(env.indexedDB);
  return {
    async open(link) {
      const uri = deviceLinkBeacon(link);
      const url = uri === undefined ? undefined : checkProviderUrl(uri, { allowLoopbackHttp: env.allowLoopbackHttp === true });
      if (url?.ok !== true) return "not_a_link";
      const base = url.config.baseUrl;
      const probe = await probeHome(base, env.fetch === undefined ? {} : { fetch: env.fetch });
      if (probe.kind !== "ok" || probe.health === "unhealthy") return "unreachable";
      try {
        const mine = await readAdmission(secrets, base);
        const main = !probe.admission || mine === undefined ? "no" : await holdsMainAdmission(base, { fetch: env.fetch ?? globalThis.fetch.bind(globalThis), timeoutMs: 8000, admission: mine });
        if (main === "unknown") return "unreachable";
        let admissionHash: string | undefined;
        if (main === "no") {
          if (probe.admission && !probe.devices) return "too_old";
          if (probe.admission) admissionHash = await newDeviceAdmission(secrets, base);
          await secrets.put(SHARED, new TextEncoder().encode(base));
        }
        if (!(await saveRelayUrl(env, base))) return "failed";
        tried = true;
        held = { link: link.trim(), ...(admissionHash === undefined ? {} : { admissionHash }) };
        return "ready";
      } catch { return "failed"; }
    },
    request: () => held,
    finish: () => { held = undefined; },
    async leave() {
      held = undefined;
      try {
        await forgetAbandonedBeacon(env);
        // This device's own Beacon, found again through the link: it was not configured before, so first run starts without it too.
        if ((await createProfileRegistry(env.indexedDB).list()).length === 0) await saveRelayUrl(env, undefined);
      } finally { reconnect(); }
    },
  };
}
