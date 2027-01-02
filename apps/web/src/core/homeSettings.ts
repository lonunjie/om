// The Settings > Message delivery controls over the real configuration: validate the typed address, ask it who it is, store the
// choice, report mailboxes this install lost. A choice is only ever made from text the user typed on this screen (there
// is no link, query string or deep link that reaches saveRelayUrl or addBackupHome), and only for an address that passed the same checks
// as every other source (providerConfig.ts).
// Advanced: more than one delivery service. Adding a backup reuses the first-run setup (a setup secret made on this device, bound to the typed
// address once it answers as a delivery service that asks for it). Moving away calls Core's `retire_home` for every unlocked identity and then
// records the service as leaving, so the next connection passes it to the provider as "draining" and Core does not add a route there again.
import { MEDIA_GB_PER_USD, MEDIA_LIMIT_USD_MAX, freeUsePercent, readFreeUse, readRelease, adoptAdmission, hasPendingAdmission, checkProviderUrl, createIndexedDbSecretStore, createMediaSettingsClient, pendingAdmissionHash, probeHome, readAdmission, type HttpProvider, type MediaSettingsResult, type RunningRelease } from "@om/provider-http";
import { toBase64Url } from "@om/home-wire";
import type { BeaconListServices, BeaconUpdateServices, DeliveryServiceItem, FreeUseMetric, FreeUseResult, FreeUseServices, FreeUseView, GuestItem, GuestsServices, HomeSettingsServices, MediaChoiceServices, MoreHomesServices } from "@om/ui";
import { usesSharedBeacon } from "./existingBeacon";
import { MAX_HOMES, addBackupHome, hasBuildDefault, markHomeLeaving, resolveHomeSet, saveRelayUrl, type HomeSet, type ProviderChoice, type ProviderEnv } from "./providerConfig";
import { httpsOnly } from "./relaySetup";
import { clearGuest, readGuest, releaseGuestPlace } from "../join/guest";
import { createCloudflareSetup, type SignInHost } from "./cloudflareSetup";
import { relayAddress } from "./cloudflareInstall";
import { createBeaconList } from "./beaconList";
import { createBeaconCalls, createBeaconRepair, createBeaconStorage, createBeaconUpdate } from "./beaconUpdate";

/** Core's `retire_home` for the route name of one service, over every unlocked identity: how many chats had no other service and so stay on it. */
export type RetireHome = (relayUri: string) => Promise<number>;

export interface HomeSettingsInput {
  readonly env: ProviderEnv;
  readonly choice: ProviderChoice | null;
  /** Every configured service. Left out, the main one in `choice` is the only one. */
  readonly set?: HomeSet | null | undefined;
  /** The provider in use; when it can stop offering a service at once (`leave`), moving away does that before it asks Core. */
  readonly provider: (HttpProvider & { readonly leave?: (baseUrl: string) => () => void }) | null;
  /** `import.meta.env.VITE_OM_RELAY_DEPLOY_URL`: the one-click setup, offered again when adding a backup. Anything that is not an https address is ignored. */
  readonly deployUrl?: string | undefined;
  /** Restarts the connection with whatever is saved (the host asks the user to unlock again). */
  readonly reconnect: () => void;
  /** The "Sign in to Cloudflare" setup (ADR-0349) for adding a backup, when this build carries a complete profile. */
  readonly signIn?: SignInHost | undefined;
}

/** Set when Settings showed the add steps with this device's setup value, cleared when a backup is added: a reloaded tab reopens the steps (first run keeps its own mark, relaySetup.ts). */
const ADD_SHOWN = "relay-add-shown-v1";

/** The services the screen uses, plus the way to give "move away" its Core once an identity is open. */
export type HomeHost = HomeSettingsServices & {
  readonly bindCore?: (retire: RetireHome) => HomeSettingsServices & { readonly freeUse?: FreeUseServices; readonly update?: BeaconUpdateServices; readonly repair?: BeaconUpdateServices; readonly calls?: BeaconUpdateServices; readonly storage?: BeaconUpdateServices; readonly beacons?: BeaconListServices };
  /** Present when this device holds the owner's setup secret for the main Beacon: today's share of its free daily allowance (ADR-0356). */
  readonly freeUse?: FreeUseServices;
  /** Present when the main Beacon is one the sign-in can update and this device is not a guest there (ADR-0358). It offers nothing without the owner's setup secret. */
  readonly update?: BeaconUpdateServices;
  /** The same, for when that Beacon gives no answer at all (ADR-0358 amendment). */
  readonly repair?: BeaconUpdateServices;
  /** The same, for a Beacon that is up to date but has no help for calls (ADR-0381). */
  readonly calls?: BeaconUpdateServices;
  /** The same, for a Beacon with nowhere to keep files (ADR-0425). */
  readonly storage?: BeaconUpdateServices;
  /** "Beacons in your account" (ADR-0470); left out like `update`. */
  readonly beacons?: BeaconListServices;
};

// The last free-use reading, kept on this device: a Beacon that has used up its day answers a browser with nothing at all, so this
// is what still tells the two apart from a broken one. Only today's figure means anything.
const FREE_USE_NAMES = { worker_requests: "requests", durable_object_requests: "storage", rows_written: "rows", stored_bytes: "stored" } as const;
const FREE_USE_LAST = "om.free-use-last-v1";
function keepFreeUse<R extends { readonly kind: "ok"; readonly view: FreeUseView }>(baseUrl: string, result: R): R {
  try { globalThis.localStorage.setItem(FREE_USE_LAST, JSON.stringify({ baseUrl, percent: result.view.percent, state: result.view.state, resetsAt: result.view.resetsAt })); } catch { /* it is only a hint */ }
  return result;
}
function lastFreeUse(baseUrl: string): FreeUseView | undefined {
  try {
    const v = JSON.parse(globalThis.localStorage.getItem(FREE_USE_LAST) ?? "null") as Partial<FreeUseView & { baseUrl: string }> | null;
    if (v?.baseUrl !== baseUrl || typeof v.percent !== "number" || typeof v.resetsAt !== "number" || v.resetsAt * 1000 <= Date.now()) return undefined;
    if (v.state !== "healthy" && v.state !== "soft" && v.state !== "hard") return undefined;
    return { percent: v.percent, state: v.state, resetsAt: v.resetsAt, metrics: [] };
  } catch { return undefined; }
}

export function createHomeSettings({ env, choice, set, provider, deployUrl, reconnect, signIn }: HomeSettingsInput): HomeHost {
  const loopback = env.allowLoopbackHttp === true;
  const secrets = createIndexedDbSecretStore(env.indexedDB);
  const homes = set ?? (choice === null ? null : { source: choice.source, homes: [{ config: choice.config, leaving: false }] } satisfies HomeSet);

  // The account a Beacon is in shows as its workers.dev name; another host or a custom domain cannot be told apart.
  const accountOf = (baseUrl: string): string | undefined => relayAddress(baseUrl)?.subdomain;
  const mainUrl = homes?.homes.find((h) => !h.leaving)?.config.baseUrl;
  const mainAccount = mainUrl === undefined ? undefined : accountOf(mainUrl);
  let addRef: ((baseUrl: string) => Promise<string>) | undefined;
  // One instance per screen setup, so a choice of account carries on with the same short-lived permission.
  const cloudflare = signIn === undefined || homes === null ? undefined : createCloudflareSetup({
    ...signIn, origin: "settings",
    // A guest finishing setup is asked about an OM Beacon already in the account (ADR-0376); adding a backup means to make another.
    checkExisting: () => (readGuest() === null ? undefined : "guest"),
    // A guest finishing setup moves to a Beacon of their own: that is not a backup.
    otherThan: () => (readGuest() === null ? mainAccount : undefined),
    prepare: () => pendingAdmissionHash(secrets),
    probe: (baseUrl) => probeHome(baseUrl, env.fetch === undefined ? {} : { fetch: env.fetch }),
    save: async (baseUrl) => (addRef !== undefined && (await addRef(baseUrl)) === "added" ? "ok" : "failed"),
  });

  const more = (retire: RetireHome | undefined): MoreHomesServices | undefined => {
    if (homes === null) return undefined;
    const services: DeliveryServiceItem[] = homes.homes.map((h, i) => ({ baseUrl: h.config.baseUrl, role: h.leaving ? "leaving" : i === 0 ? "main" : "backup", ...(!h.leaving && i > 0 && mainAccount !== undefined && accountOf(h.config.baseUrl) === mainAccount ? { sameAccount: true } : {}) }));
    const out: MoreHomesServices = {
      services,
      setup: {
        deployUrl: httpsOnly(deployUrl),
        async prepare() {
          const hex = await pendingAdmissionHash(secrets);
          await secrets.put(ADD_SHOWN, Uint8Array.of(1)).catch(() => undefined);
          return hex;
        },
        async resume() {
          try { return (await secrets.get(ADD_SHOWN))?.[0] === 1 && (await hasPendingAdmission(secrets)); } catch { return false; }
        },
        ...(cloudflare === undefined ? {} : { cloudflare }),
      },
      async add(input) {
        const url = checkProviderUrl(input, { allowLoopbackHttp: loopback });
        if (!url.ok) return "failed";
        const base = url.config.baseUrl;
        if (homes.homes.some((h) => h.config.baseUrl === base)) return "already";
        if (readGuest() === null && mainAccount !== undefined && accountOf(base) === mainAccount) return "same_account";
        if (homes.homes.length >= MAX_HOMES) return "full";
        try {
          // A secret already bound to this address (an earlier attempt that stored nothing else) is kept: the pending one was used up making it.
          if ((await readAdmission(secrets, base)) === undefined && !(await adoptAdmission(secrets, base))) return "failed";
          const added = await addBackupHome(env, base);
          if (added === "added") await secrets.put(ADD_SHOWN, new Uint8Array(0)).catch(() => undefined);
          // Finishing setup as a guest (ADR-0354): the new service becomes the main one, the inviter's service is left the ordinary way
          // (Core renews every route, the old one keeps collecting for the 30-day floor) and this device lets go of its guest place.
          const guest = readGuest();
          if (added === "added" && guest !== null && guest.beacon !== base && retire !== undefined) {
            const moved = await out.move(guest.beacon);
            if (moved.kind === "moved") {
              await releaseGuestPlace(env, secrets, guest.beacon);
              clearGuest();
            }
          }
          return added;
        } catch { return "failed"; }
      },
      async move(baseUrl) {
        // The stored list, not the one this screen started with: a service may have been left a moment ago, before the next connection.
        const now = await resolveHomeSet(env).catch(() => null) ?? homes;
        const target = now.homes.find((h) => h.config.baseUrl === baseUrl);
        if (target === undefined || retire === undefined) return { kind: "failed" };
        if (!target.leaving && !now.homes.some((h) => !h.leaving && h.config.baseUrl !== baseUrl)) return { kind: "last" };
        const undo = provider?.leave?.(baseUrl);
        try {
          const stuck = await retire(`${baseUrl}/`);
          // Core has acted. If this cannot be recorded, saying so lets the person repeat it: retiring again is harmless.
          if (!(await markHomeLeaving(env, baseUrl))) { undo?.(); return { kind: "failed" }; }
          return { kind: "moved", stuck };
        } catch { undo?.(); return { kind: "failed" }; }
      },
    };
    addRef = out.add;
    return out;
  };

  // The owner's choice past the free call allowance (ADR-0304 rule 4), at the main service only and only with this device's setup secret for it.
  const main = homes?.homes.find((h) => !h.leaving)?.config.baseUrl;
  const media: MediaChoiceServices | undefined = main === undefined ? undefined : {
    gbPerUsd: MEDIA_GB_PER_USD, maxUsd: MEDIA_LIMIT_USD_MAX,
    read: () => withMedia(main, (c) => c.read()),
    save: (choice) => withMedia(main, (c) => c.save(choice)),
  };
  async function withMedia(base: string, act: (c: ReturnType<typeof createMediaSettingsClient>) => Promise<MediaSettingsResult>): Promise<MediaSettingsResult> {
    try {
      const admission = await readAdmission(secrets, base);
      if (admission === undefined || await usesSharedBeacon(secrets, base)) return { kind: "unavailable" };
      return await act(createMediaSettingsClient(base, { fetch: env.fetch ?? globalThis.fetch.bind(globalThis), timeoutMs: 8000, admission }));
    } catch { return { kind: "failed" }; }
  }

  // Today's free use of the owner's own Beacon (ADR-0356), read with the setup secret for the main service, like the media setting.
  const freeUse: FreeUseServices | undefined = main === undefined || readGuest() !== null ? undefined : {
    last: () => lastFreeUse(main),
    async read(): Promise<FreeUseResult> {
      try {
        const admission = await readAdmission(secrets, main);
        if (admission === undefined) return { kind: "unavailable" };
        const r = await readFreeUse(main, { fetch: env.fetch ?? globalThis.fetch.bind(globalThis), timeoutMs: 8000, admission });
        if (r.kind !== "ok") return r;
        const u = r.usage;
        if (u.window === null || (u.state !== "healthy" && u.state !== "soft" && u.state !== "hard")) return { kind: "failed" };
        return keepFreeUse(main, {
          kind: "ok",
          view: {
            percent: freeUsePercent(u), state: u.state, resetsAt: u.window.resetsAt, cloudflare: new URL(main).hostname.endsWith(".workers.dev"),
            // The parser keeps only the names it knows, so anything else never reaches the screen.
            metrics: u.metrics.map((m): FreeUseMetric => ({ name: FREE_USE_NAMES[m.name], used: m.used, ceiling: m.ceiling })),
          },
        });
      } catch { return { kind: "failed" }; }
    },
  };

  // One instance per screen setup, like `cloudflare` above. The Beacon is asked with the setup secret bound to exactly its address.
  const beaconInput = main === undefined || signIn === undefined || readGuest() !== null ? undefined : {
    ...signIn, baseUrl: main,
    running: async (): Promise<RunningRelease> => {
      const admission = await readAdmission(secrets, main);
      return admission === undefined ? { kind: "failed" } : readRelease(main, { fetch: env.fetch ?? globalThis.fetch.bind(globalThis), timeoutMs: 8000, admission });
    },
    async helpsCalls(): Promise<boolean | undefined> {
      const p = await probeHome(main, env.fetch === undefined ? {} : { fetch: env.fetch });
      return p.kind === "ok" ? p.calls : undefined;
    },
    async keepsFiles(): Promise<boolean | undefined> {
      const p = await probeHome(main, env.fetch === undefined ? {} : { fetch: env.fetch });
      return p.kind === "ok" ? p.files : undefined;
    },
  };
  const update = beaconInput === undefined ? undefined : createBeaconUpdate(beaconInput);
  const repair = beaconInput === undefined ? undefined : createBeaconRepair(beaconInput);
  const calls = beaconInput === undefined ? undefined : createBeaconCalls(beaconInput);
  const storage = beaconInput === undefined ? undefined : createBeaconStorage(beaconInput);

  // The account's Beacons (ADR-0470): every address this profile uses is one that may not be removed.
  const beacons = beaconInput === undefined ? undefined
    : createBeaconList({ ...beaconInput, used: [...(homes?.homes.filter((h) => !h.leaving) ?? []), ...(homes?.homes.filter((h) => h.leaving) ?? [])].map((h) => h.config.baseUrl) });

  // Guests of the owner's own Beacon (ADR-0354): asked with the setup secret for the main service; a guest holds no such secret there.
  const guests: GuestsServices | undefined = main === undefined || readGuest() !== null ? undefined : {
    async list() {
      try {
        const admission = await readAdmission(secrets, main);
        if (admission === undefined || await usesSharedBeacon(secrets, main)) return "unavailable";
        const r = await (env.fetch ?? globalThis.fetch.bind(globalThis))(`${main}/v1/sponsorship/guests`, { headers: { "om-admission": toBase64Url(admission) } });
        if (r.status !== 200) return r.status === 404 ? "unavailable" : null;
        const rows = (await r.json()) as { guest_id: string; redeemed_at: number; expires_at: number; state: GuestItem["state"] }[];
        return rows.map((g) => ({ id: g.guest_id, joinedAt: g.redeemed_at * 1000, expiresAt: g.expires_at * 1000, state: g.state }));
      } catch { return null; }
    },
    async remove(id) {
      try {
        const admission = await readAdmission(secrets, main);
        if (admission === undefined || !/^[0-9a-f]{32}$/.test(id)) return false;
        const r = await (env.fetch ?? globalThis.fetch.bind(globalThis))(`${main}/v1/sponsorship/guests/${id}`, { method: "DELETE", headers: { "om-admission": toBase64Url(admission) } });
        return r.status < 300;
      } catch { return false; }
    },
  };

  const build = (retire: RetireHome | undefined): HomeSettingsServices & { readonly freeUse?: FreeUseServices; readonly update?: BeaconUpdateServices; readonly repair?: BeaconUpdateServices; readonly calls?: BeaconUpdateServices; readonly storage?: BeaconUpdateServices; readonly beacons?: BeaconListServices } => {
    const m = more(retire);
    return {
      current: { baseUrl: choice?.config.baseUrl, source: choice === null ? "none" : choice.source, hasDefault: hasBuildDefault(env) },
      async probe(input) {
        const url = checkProviderUrl(input, { allowLoopbackHttp: loopback });
        if (!url.ok) return { kind: "invalid_url", reason: url.reason };
        return probeHome(url.config.baseUrl, env.fetch === undefined ? {} : { fetch: env.fetch });
      },
      save: (baseUrl) => saveRelayUrl(env, baseUrl).catch(() => false),
      clear: () => saveRelayUrl(env, undefined).catch(() => false),
      lostMailboxes: () => provider?.lostMailboxes() ?? [],
      reconnect,
      ...(m === undefined ? {} : { more: m }),
      ...(media === undefined ? {} : { media }),
      ...(guests === undefined ? {} : { guests }),
      ...(freeUse === undefined ? {} : { freeUse }),
      ...(update === undefined ? {} : { update }),
      ...(repair === undefined ? {} : { repair }),
      ...(calls === undefined ? {} : { calls }),
      ...(storage === undefined ? {} : { storage }),
      ...(beacons === undefined ? {} : { beacons }),
    };
  };
  return { ...build(undefined), bindCore: (retire) => build(retire) };
}
