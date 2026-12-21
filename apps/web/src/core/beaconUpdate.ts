// "Update your Beacon" (ADR-0358): puts OM's newest signed relay release over the person's own Beacon, with the same Cloudflare sign-in
// as setup. No Worker Loader and no paid plan: the person's app is the update controller. It verifies the release against the pinned
// roots, replaces the Beacon's code in one step, hands the permission back, and then asks the Beacon itself what it runs. Nothing is
// updated without the person's press, and no Cloudflare credential is kept on this device or in the Beacon.
import type { BeaconUpdateServices, CloudflareSetupOutcome, CloudflareSetupStep } from "@om/ui";
import type { RunningRelease } from "@om/provider-http";
import { compareReleases } from "@om/home-wire";
import { fetchVerifiedManifest, fetchVerifiedRelease, relayAddress, updateRelay } from "./cloudflareInstall";
import { createSignInSession, type SignInInput } from "./cloudflareSetup";

/** The last relay release that could not say which one it is. A Beacon that does not say counts as this one, so a release that could not confirm itself is never offered. */
const LAST_SILENT_RELEASE = "0.4.0";

export interface BeaconUpdateInput extends Omit<SignInInput, "origin"> {
  readonly baseUrl: string;
  /** Asks the Beacon with this device's setup secret; `failed` when this device holds none. */
  readonly running: () => Promise<RunningRelease>;
  readonly wait?: (ms: number) => Promise<void>;
  /** How many times the Beacon is asked after the update before the card offers "Check again". */
  readonly tries?: number;
}

const newer = (release: string, running: RunningRelease): boolean =>
  running.kind !== "failed" && compareReleases(release, running.kind === "ok" ? running.version : LAST_SILENT_RELEASE) > 0;

/** `undefined` where the Beacon's address is not one that setup makes: it is then updated the way it was installed. */
export function createBeaconUpdate(input: BeaconUpdateInput): BeaconUpdateServices | undefined {
  if (relayAddress(input.baseUrl) === undefined) return undefined;
  const { profile, baseUrl } = input;
  const wait = input.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = Math.max(1, input.tries ?? 4);
  const session = createSignInSession({ ...input, origin: "beacon_update" });
  /** The release the last upload carried, which the Beacon must report. A reloaded page starts over with `available`. */
  let expected: string | undefined;

  /** Done only when the Beacon itself, asked with this device's setup secret, says it runs that release: so the secret survived too. */
  const confirm = async (progress: (s: CloudflareSetupStep) => void, revokeFailed: boolean): Promise<CloudflareSetupOutcome> => {
    progress("checking");
    for (let i = 0; i < tries; i++) {
      if (i > 0) await wait(5_000);
      const r = await input.running().catch((): RunningRelease => ({ kind: "failed" }));
      if (r.kind === "ok" && expected !== undefined && !newer(expected, r)) return { kind: "connected", revokeFailed };
    }
    return { kind: "not_answering", baseUrl, revokeFailed };
  };

  return {
    async available() {
      const running = await input.running();
      if (running.kind === "failed") return false;
      const m = await fetchVerifiedManifest(profile, input.fetch, input.trustRoot);
      return m.ok && newer(m.manifest.version, running);
    },
    signIn: {
      start: session.start,
      startPending: session.startPending,
      isReturn: session.isReturn,
      async finish(progress) {
        const token = await session.permission(progress);
        if (typeof token !== "string") return token;
        progress("release");
        const v = await fetchVerifiedRelease(profile, input.fetch, input.trustRoot);
        if (!v.ok) return { kind: "failed", reason: "release", revokeFailed: await session.giveBack() };
        // Asked again right before replacing anything: never an older release over a newer one, never over a Beacon that refuses this device.
        const running = await input.running().catch((): RunningRelease => ({ kind: "failed" }));
        if (running.kind === "failed") return { kind: "failed", reason: "cannot_update", revokeFailed: await session.giveBack() };
        if (!newer(v.release.version, running)) {
          // Another device did it, or a silent Beacon with nothing newer to take.
          const revokeFailed = await session.giveBack();
          return running.kind === "ok" ? { kind: "connected", revokeFailed } : { kind: "failed", reason: "cannot_update", revokeFailed };
        }
        progress("deploying");
        const u = await updateRelay({ apiBase: profile.apiBase, token, fetch: input.fetch }, v.release, baseUrl);
        const revokeFailed = await session.giveBack();
        const lost = u.kind === "failed" && u.step === "upload" && (u.status === 0 || u.status >= 500);
        if (u.kind === "uploaded" || lost) {
          expected = v.release.version;
          return confirm(progress, revokeFailed);
        }
        if (u.kind === "failed") return { kind: "failed", reason: u.status === 0 && u.step === "accounts" ? "blocked" : "deploy", revokeFailed };
        return { kind: "failed", reason: u.kind, revokeFailed };
      },
      check: (_baseUrl, progress) => confirm(progress, false),
    },
  };
}
