// "Update your Beacon" (ADR-0358): puts OM's newest signed relay release over the person's own Beacon, with the same Cloudflare sign-in
// as setup. No Worker Loader and no paid plan: the person's app is the update controller. It verifies the release against the pinned
// roots, replaces the Beacon's code in one step, hands the permission back, and then asks the Beacon itself what it runs. Nothing is
// updated without the person's press, and no Cloudflare credential is kept on this device or in the Beacon.
// "Repair your Beacon" (ADR-0358 amendment) is the same path for a Beacon that gives no answer at all: the Cloudflare sign-in to the
// account its address belongs to stands in for the answer, and what this device last saw it run is the floor.
// "Help for calls" (ADR-0381) is the same path for a Beacon that is up to date but was set up without it, or whose account refused it before.
import type { BeaconUpdateServices, CloudflareSetupOutcome, CloudflareSetupStep } from "@om/ui";
import type { RunningRelease } from "@om/provider-http";
import { compareReleases, isReleaseVersion } from "@om/home-wire";
import { fetchVerifiedManifest, fetchVerifiedRelease, relayAddress, updateRelay } from "./cloudflareInstall";
import type { PendingStore } from "./cloudflareInstall";
import { createSignInSession, type SignInInput } from "./cloudflareSetup";

/** The last relay release that could not say which one it is. A Beacon that does not say counts as this one, so a release that could not confirm itself is never offered. */
const LAST_SILENT_RELEASE = "0.4.0";

export interface BeaconUpdateInput extends Omit<SignInInput, "origin"> {
  readonly baseUrl: string;
  /** Asks the Beacon with this device's setup secret; `failed` when this device holds none, so that nothing is ever offered then. */
  readonly running: () => Promise<RunningRelease>;
  /** Whether the Beacon says it helps with calls (forwarding and TURN); `undefined` when it did not say. */
  readonly helpsCalls?: () => Promise<boolean | undefined>;
  /** Whether the Beacon says it keeps files; `undefined` when it did not say. */
  readonly keepsFiles?: () => Promise<boolean | undefined>;
  readonly wait?: (ms: number) => Promise<void>;
  /** How many times the Beacon is asked after the update before the card offers "Check again". */
  readonly tries?: number;
}

const SEEN = "om.beacon-release-v1";
/** The newest release this device saw this Beacon run, or `undefined`. */
function seenRelease(store: PendingStore, baseUrl: string): string | undefined {
  try {
    const v = JSON.parse(store.getItem(SEEN) ?? "null") as { baseUrl?: unknown; version?: unknown } | null;
    return v?.baseUrl === baseUrl && isReleaseVersion(v.version) ? v.version : undefined;
  } catch { return undefined; }
}
function remember(store: PendingStore, baseUrl: string, version: string): void {
  const seen = seenRelease(store, baseUrl);
  if (seen !== undefined && compareReleases(version, seen) <= 0) return;
  try { store.setItem(SEEN, JSON.stringify({ baseUrl, version })); } catch { /* the floor is then what was kept before */ }
}

const newer = (release: string, running: RunningRelease): boolean =>
  (running.kind === "ok" || running.kind === "silent") && compareReleases(release, running.kind === "ok" ? running.version : LAST_SILENT_RELEASE) > 0;

const sameRelease = (release: string, running: RunningRelease): boolean => running.kind === "ok" && compareReleases(release, running.version) === 0;

/** `undefined` where the Beacon's address is not one that setup makes: it is then updated the way it was installed. */
export const createBeaconUpdate = (input: BeaconUpdateInput): BeaconUpdateServices | undefined => create(input, "beacon_update");
/** The same services for a Beacon that does not answer: offered only then, and only while OM's own site can be reached. */
export const createBeaconRepair = (input: BeaconUpdateInput): BeaconUpdateServices | undefined => create(input, "beacon_repair");

/** The same services for a Beacon that runs the newest release without help for calls; `undefined` while this build does not ask for it. */
export const createBeaconCalls = (input: BeaconUpdateInput): BeaconUpdateServices | undefined =>
  (input.profile.calls === undefined || input.helpsCalls === undefined ? undefined : create(input, "beacon_calls"));

/** The same services for a Beacon with nowhere to keep files (ADR-0425); `undefined` while this build does not ask for it. */
export const createBeaconStorage = (input: BeaconUpdateInput): BeaconUpdateServices | undefined =>
  (input.profile.storage === undefined || input.keepsFiles === undefined ? undefined : create(input, "beacon_storage"));

function create(input: BeaconUpdateInput, origin: "beacon_update" | "beacon_repair" | "beacon_calls" | "beacon_storage"): BeaconUpdateServices | undefined {
  if (relayAddress(input.baseUrl) === undefined) return undefined;
  const { profile, baseUrl, store } = input;
  const wait = input.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = Math.max(1, input.tries ?? 4);
  const session = createSignInSession({ ...input, origin });
  /** The release the last upload carried, which the Beacon must report. A reloaded page starts over with `available`. */
  let expected: string | undefined;
  let callsOff = false;
  const forCalls = origin === "beacon_calls";
  const forStorage = origin === "beacon_storage";
  /** A card that adds something to a Beacon rather than a newer release: whether the Beacon has it. */
  const adds = forCalls || forStorage;
  const helps = async (): Promise<boolean | undefined> => (forStorage ? input.keepsFiles : input.helpsCalls)?.().catch(() => undefined);

  const ask = async (): Promise<RunningRelease> => {
    const r = await input.running().catch((): RunningRelease => ({ kind: "failed" }));
    if (r.kind === "ok") remember(store, baseUrl, r.version);
    return r;
  };
  /** One lost request is not a broken Beacon: it counts as unreachable only after a second one, a little later. */
  const askTwice = async (): Promise<RunningRelease> => {
    const first = await ask();
    if (first.kind !== "unreachable") return first;
    await wait(3_000);
    return ask();
  };
  /** Never older than what this device saw it run, and never one that could not confirm itself afterwards. The same release again is fine. */
  const mayRepairWith = (release: string): boolean =>
    compareReleases(release, LAST_SILENT_RELEASE) > 0 && compareReleases(release, seenRelease(store, baseUrl) ?? LAST_SILENT_RELEASE) >= 0;

  /** Done only when the Beacon itself, asked with this device's setup secret, says it runs that release: so the secret survived too. */
  const confirm = async (progress: (s: CloudflareSetupStep) => void, revokeFailed: boolean): Promise<CloudflareSetupOutcome> => {
    progress("checking");
    for (let i = 0; i < tries; i++) {
      if (i > 0) await wait(5_000);
      const r = await ask();
      if (r.kind === "ok" && expected !== undefined && !newer(expected, r) && (!adds || await helps() === true)) return { kind: "connected", revokeFailed, ...(callsOff ? { callsOff } : {}) };
    }
    return { kind: "not_answering", baseUrl, revokeFailed };
  };

  return {
    async available() {
      const running = origin === "beacon_repair" ? await askTwice() : await ask();
      if (origin === "beacon_repair" ? running.kind !== "unreachable" : running.kind !== "ok" && running.kind !== "silent") return false;
      // Only once it runs what OM would upload: before that, the update sets the help up as well.
      if (adds && await helps() !== false) return false;
      // Read from OM's own site, so for a repair this also shows that the device itself is online.
      const m = await fetchVerifiedManifest(profile, input.fetch, input.trustRoot);
      if (!m.ok) return false;
      if (adds) return sameRelease(m.manifest.version, running);
      return origin === "beacon_repair" ? mayRepairWith(m.manifest.version) : newer(m.manifest.version, running);
    },
    signIn: {
      start: session.start,
      startPending: session.startPending,
      isReturn: session.isReturn,
      ...(profile.calls === undefined || origin === "beacon_repair" || forStorage ? {} : { asksForCalls: true }),
    ...(profile.storage === undefined || origin !== "beacon_update" ? {} : { asksForStorage: true }),
      async finish(progress) {
        const token = await session.permission(progress);
        if (typeof token !== "string") return token;
        progress("release");
        const v = await fetchVerifiedRelease(profile, input.fetch, input.trustRoot);
        if (!v.ok) return { kind: "failed", reason: "release", revokeFailed: await session.giveBack() };
        // Asked again right before replacing anything: never an older release over a newer one, never over a Beacon that refuses this
        // device. No answer is accepted only where the person pressed Repair.
        const running = origin === "beacon_repair" ? await askTwice() : await ask();
        const done = adds ? await helps() === true : running.kind === "ok" && !newer(v.release.version, running);
        if (done) return { kind: "connected", revokeFailed: await session.giveBack() }; // another device did it, or it came back by itself
        const allowed = running.kind === "unreachable" ? origin === "beacon_repair" && mayRepairWith(v.release.version)
          : newer(v.release.version, running) || (adds && sameRelease(v.release.version, running));
        if (!allowed) return { kind: "failed", reason: "cannot_update", revokeFailed: await session.giveBack() };
        progress("deploying");
        const u = await updateRelay({ apiBase: profile.apiBase, token, fetch: input.fetch }, v.release, baseUrl,
          profile.calls === undefined || origin === "beacon_repair" || forStorage ? undefined : { profile: profile.calls, only: forCalls },
          profile.storage === undefined || origin === "beacon_repair" || forCalls ? undefined : { only: forStorage });
        const revokeFailed = await session.giveBack();
        const lost = u.kind === "failed" && u.step === "upload" && (u.status === 0 || u.status >= 500);
        if (u.kind === "uploaded" || lost) {
          expected = v.release.version;
          callsOff = u.callsOff === true;
          return confirm(progress, revokeFailed);
        }
        if (u.kind === "failed") return { kind: "failed", reason: u.status === 0 && u.step === "accounts" ? "blocked" : "deploy", revokeFailed };
        return { kind: "failed", reason: u.kind, revokeFailed };
      },
      check: (_baseUrl, progress) => confirm(progress, false),
    },
  };
}
