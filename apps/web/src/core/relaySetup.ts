// First-run delivery-service setup over the real configuration (ADR-0186): no built-in service exists, so a new install asks
// the person to set up their own. This adapts @om/provider-http to the page (`RelaySetup`): the owner's admission secret is made
// on this device before the address is known (the setup asks for its public hash), the typed address is checked like every
// other source (providerConfig.ts) and asked who it is, and only then are address and secret stored together. The setup link is
// the only place this app sends a person to a vendor, and only because they chose it on a page that names it.
import { adoptAdmission, checkProviderUrl, hasPendingAdmission, createIndexedDbSecretStore, pendingAdmissionHash, probeHome } from "@om/provider-http";
import type { RelaySetupServices } from "@om/ui";
import { saveRelayUrl, type ProviderEnv } from "./providerConfig";
import { createExistingBeacon, triedExistingBeacon } from "./existingBeacon";
import { createRecoveredBeacon } from "./recoveredBeacon";
import { createCloudflareSetup, type SignInHost } from "./cloudflareSetup";

export interface RelaySetupInput {
  readonly env: ProviderEnv;
  /** `import.meta.env.VITE_OM_RELAY_DEPLOY_URL`: the one-click setup. Anything that is not an https address is ignored. */
  readonly deployUrl?: string | undefined;
  /** Restarts the connection with whatever is saved. */
  readonly reconnect: () => void;
  /** The "Sign in to Cloudflare" setup (ADR-0349), when this build carries a complete profile. */
  readonly signIn?: SignInHost | undefined;
  /** The main Beacon in use, when there is one. */
  readonly baseUrl?: string | undefined;
}

/** True once the person has set up a delivery service on this page load: first run then continues past the landing page they already saw. */
let connectedThisLoad = false;
export const relayJustConnected = (): boolean => connectedThisLoad || triedExistingBeacon();

export const httpsOnly = (url: string | undefined): string | undefined => {
  if (url === undefined || url === "") return undefined;
  try { const u = new URL(url); return u.protocol === "https:" && u.username === "" && u.password === "" ? u.href : undefined; } catch { return undefined; }
};

/** Set when the setup step has shown this device's setup value, cleared when an address is connected: a returning person (a phone that reloaded the tab while they were deploying) reopens on the setup step. A pending secret alone is not enough, because it can exist without the person ever having seen the step. */
const SETUP_SHOWN = "relay-setup-shown-v1";

export function createRelaySetup({ env, deployUrl, reconnect, signIn, baseUrl }: RelaySetupInput): RelaySetupServices {
  const loopback = env.allowLoopbackHttp === true;
  const secrets = createIndexedDbSecretStore(env.indexedDB);
  const link = httpsOnly(deployUrl);
  const recovered = createRecoveredBeacon({ secrets, ...(env.fetch === undefined ? {} : { fetch: env.fetch }) });
  // Finishes a clean-up that could not be done when the account was recovered (offline, a page closed too soon).
  void recovered.finish();
  let main = baseUrl;
  const services: RelaySetupServices = {
    deployUrl: link,
    async prepare() {
      const hex = await pendingAdmissionHash(secrets);
      await secrets.put(SETUP_SHOWN, Uint8Array.of(1)).catch(() => undefined);
      return hex;
    },
    async resume() {
      try { return (await secrets.get(SETUP_SHOWN))?.[0] === 1 && (await hasPendingAdmission(secrets)); } catch { return false; }
    },
    async probe(input) {
      const url = checkProviderUrl(input, { allowLoopbackHttp: loopback });
      if (!url.ok) return { kind: "invalid_url", reason: url.reason };
      return probeHome(url.config.baseUrl, env.fetch === undefined ? {} : { fetch: env.fetch });
    },
    async connect(baseUrl) {
      try {
        const url = checkProviderUrl(baseUrl, { allowLoopbackHttp: loopback });
        if (!url.ok) return false;
        if (!(await adoptAdmission(secrets, url.config.baseUrl))) return false;
        if (!(await saveRelayUrl(env, url.config.baseUrl))) return false;
        await secrets.put(SETUP_SHOWN, new Uint8Array(0)).catch(() => undefined);
        connectedThisLoad = true;
        main = url.config.baseUrl;
        return true;
      } catch { return false; }
    },
    existing: createExistingBeacon(env, reconnect),
    done: reconnect,
    recovered: () => { if (main !== undefined) void recovered.start(main); },
  };
  if (signIn === undefined) return services;
  const cloudflare = createCloudflareSetup({
    ...signIn, origin: "first_run", checkExisting: () => "new_device",
    prepare: () => pendingAdmissionHash(secrets),
    probe: (baseUrl) => services.probe(baseUrl),
    save: async (baseUrl) => ((await services.connect(baseUrl)) ? "ok" : "failed"),
  });
  return { ...services, cloudflare };
}
