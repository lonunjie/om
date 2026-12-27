// What a deleted profile leaves on a Beacon, and removing that Beacon too (ADR-0377 decision 3). Two moments: while the profile is closing
// the admissions of its other devices are ended and a guest place is given back; after it is gone from this device, a short record says
// what is left, so the page that offers "Remove my Beacon too" survives the reload and the Cloudflare sign-in. The record holds the
// Beacon's address and counts, never a name, a key or an account. Only the main secret can say who else uses a Beacon: without it the
// answer is "unknown", never "nobody".
import { ADMISSION_HEADER, DEVICES_PATH, isAdmissionHash, toBase64Url } from "@om/home-wire";
import { createIndexedDbSecretStore, readAdmission, type SecretStore } from "@om/provider-http";
import type { CloudflareSetupFailure, CloudflareSetupStep } from "@om/ui";
import { clearGuest, readGuest, releaseGuestPlace } from "../join/guest";
import { relayAddress, removeRelay, type PendingStore } from "./cloudflareInstall";
import { browserSignInStore, createSignInSession, type SignInHost } from "./cloudflareSetup";
import { usesSharedBeacon } from "./existingBeacon";
import { saveRelayUrl, type HomeSet, type ProviderEnv } from "./providerConfig";

/** Whose Beacon this install uses: the person's own with its main secret here, one another device of theirs set up, or a friend's. */
export type BeaconOwner = "mine" | "shared" | "friend";

export interface BeaconUse {
  readonly whose: BeaconOwner;
  /**
   * People whose mailbox may still be on it, and devices admitted now; `null`: this device could not find out. A guest whose place ended keeps
   * the mailbox for another 30 days (R-266), so it still counts until then.
   */
  readonly guests: number | null;
  readonly devices: number | null;
}

export interface EndedDevices {
  readonly ended: number;
  /** Still admitted although OM asked, or the list could not be read (`unread`): worth another try. */
  readonly failed: number;
  readonly unread: boolean;
  /** Left alone: another profile on this device uses the same Beacon, and the Beacon does not say whose device is whose. */
  readonly unsure: number;
}

/** What closing the profile could not do. */
export interface Unfinished {
  readonly untold: boolean;
  /** Own channels still on the Beacon; `null`: they could not even be listed. */
  readonly channels: number | null;
  readonly mailboxes: number;
  readonly devices: EndedDevices;
}

export interface LeftBehind extends Unfinished {
  readonly baseUrl: string;
  readonly whose: BeaconOwner;
  /** Other profiles on this device, which go on using the Beacon. */
  readonly othersHere: number;
  readonly backups: readonly string[];
  /** The friend's Beacon could not be told that this guest left. */
  readonly friendUntold: boolean;
  /** The stored copy on this device could not be removed. */
  readonly copyHere: boolean;
  /** The Beacon is gone. */
  readonly removed?: true;
}

export type RemovalOutcome =
  | { readonly kind: "removed"; readonly revokeFailed: boolean }
  /** `unknown`: it may be gone. `still_there`: it is not. Every other reason: nothing was changed. */
  | { readonly kind: "failed"; readonly reason: CloudflareSetupFailure | "unknown" | "still_there"; readonly revokeFailed: boolean; readonly detail?: string };

export interface BeaconRemoval {
  /** The sign-in also asks for the calls permission (ADR-0381), and the page says so. */
  readonly asksForCalls?: boolean;
  readonly start: () => Promise<boolean>;
  readonly startPending: () => boolean;
  readonly isReturn: () => boolean;
  readonly finish: (progress: (s: CloudflareSetupStep) => void) => Promise<RemovalOutcome>;
}

export interface Leaving {
  /** Who uses the main Beacon, or `undefined` when none is set. */
  readonly look: () => Promise<BeaconUse | undefined>;
  /** Ends the admissions of this profile's other devices, on every Beacon this device holds the main secret of. */
  readonly endDevices: (othersHere: number) => Promise<EndedDevices>;
  /** The guest place this profile used is given back, when no other profile here uses it. `false`: the friend's Beacon was not told. */
  readonly leaveFriend: (othersHere: number) => Promise<boolean>;
  /** After the wipe: keeps what is worth telling. */
  readonly record: (u: Unfinished, more: { readonly othersHere: number; readonly friendUntold: boolean; readonly copyHere: boolean; readonly whose: BeaconOwner }) => void;
  readonly read: () => LeftBehind | undefined;
  readonly clear: () => void;
  /** Left out where the Beacon's address is not one that setup makes, or this build has no sign-in: the page then says how to do it by hand. */
  readonly removal?: (baseUrl: string) => BeaconRemoval | undefined;
  readonly reconnect: () => void;
}

/** Longest wait for one answer: a Beacon that never answers must not keep a closed profile on this device. */
const ASK_MS = 20_000;
/** `p`, or `otherwise` when it fails or takes longer than `ms`. */
export function within<T>(ms: number, p: Promise<T>, otherwise: T): Promise<T> {
  return new Promise((done) => {
    const timer = setTimeout(() => { done(otherwise); }, ms);
    p.then(done, () => { done(otherwise); }).finally(() => { clearTimeout(timer); });
  });
}

const LEFT = "om.left-behind-v1";
/** What this device keeps about a Beacon of its own; none of it means anything once that Beacon is gone. */
const ABOUT_BEACON = ["om-recovered-beacon-v1", "om-cf-existing-choice-v1", "om-cf-made-v1", "om.beacon-release-v1", "om.guest-passes-v1", "om.free-use-last-v1"];

export interface LeavingInput {
  readonly env: ProviderEnv;
  readonly set: HomeSet | null;
  readonly reconnect: () => void;
  readonly signIn?: SignInHost | undefined;
  readonly secrets?: SecretStore;
  readonly store?: PendingStore | undefined;
  readonly wait?: (ms: number) => Promise<void>;
}

/** How long a guest's mailbox goes on working after the place ended (R-266, home-api.md section 3.4 rule 7). */
const GUEST_FLOOR_S = 30 * 86_400;
/** The list does not say when a place was ended early, only when it would have run out at the latest: until 30 days after that the mailbox may be there. */
const mayHaveMailbox = (x: Record<string, unknown>): boolean => x.state === "live" || typeof x.expires_at !== "number" || Date.now() / 1000 < x.expires_at + GUEST_FLOOR_S;

const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export function createLeaving({ env, set, reconnect, signIn, secrets = createIndexedDbSecretStore(env.indexedDB), store = browserSignInStore(), wait }: LeavingInput): Leaving {
  const doFetch: typeof fetch = env.fetch ?? ((...a) => globalThis.fetch(...a));
  const homes = set?.homes ?? [];
  const main = homes.find((h) => !h.leaving)?.config.baseUrl;

  const ask = (base: string, admission: Uint8Array, path: string, method = "GET"): Promise<Response> =>
    doFetch(`${base}${path}`, { method, headers: { [ADMISSION_HEADER]: toBase64Url(admission) }, credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(ASK_MS) });
  /** The entries of one of the main secret's lists that `counts`. `refused`: this device's secret is not the main one. `null`: no answer. `none`: what a "not found" means. */
  async function listed(base: string, admission: Uint8Array, path: string, rows: (body: unknown) => unknown, counts: (row: Record<string, unknown>) => boolean, none: [] | null): Promise<readonly Record<string, unknown>[] | "refused" | null> {
    try {
      const r = await ask(base, admission, path);
      if (r.status === 404) return none;
      if (r.status === 401 || r.status === 403) return "refused";
      if (!r.ok) return null;
      const list = rows(await r.json());
      return Array.isArray(list) ? (list as Record<string, unknown>[]).filter(counts) : null;
    } catch { return null; }
  }
  const devicesOf = (base: string, admission: Uint8Array) => listed(base, admission, DEVICES_PATH, (b) => (b as { devices?: unknown }).devices, (x) => x.state === "live", []); // "not found": an older Beacon, which admits none
  const guestsOf = (base: string, admission: Uint8Array) => listed(base, admission, "/v1/sponsorship/guests", (b) => b, mayHaveMailbox, null); // "not found" is also the answer while hosting guests is turned off, so it says nothing about guests already there

  async function look(): Promise<BeaconUse | undefined> {
    if (main === undefined) return undefined;
    if (readGuest() !== null) return { whose: "friend", guests: null, devices: null };
    try {
      const admission = await readAdmission(secrets, main);
      if (admission === undefined || await usesSharedBeacon(secrets, main)) return { whose: "shared", guests: null, devices: null };
      const [guests, devices] = await Promise.all([guestsOf(main, admission), devicesOf(main, admission)]);
      if (guests === "refused" || devices === "refused") return { whose: "shared", guests: null, devices: null };
      return { whose: "mine", guests: guests?.length ?? null, devices: devices?.length ?? null };
    } catch { return { whose: "mine", guests: null, devices: null }; }
  }

  function write(r: LeftBehind): void { try { store?.setItem(LEFT, JSON.stringify(r)); } catch { /* the page then shows once less; nothing is claimed */ } }

  function read(): LeftBehind | undefined {
    try {
      const v = JSON.parse(store?.getItem(LEFT) ?? "null") as Partial<LeftBehind> | null;
      if (v === null || typeof v.baseUrl !== "string" || (v.whose !== "mine" && v.whose !== "shared" && v.whose !== "friend")) return undefined;
      const d: Partial<EndedDevices> = v.devices ?? {};
      const n = (x: unknown): number => (count(x) ? x : 0);
      return {
        baseUrl: v.baseUrl, whose: v.whose, othersHere: n(v.othersHere), untold: v.untold === true, channels: v.channels === null ? null : n(v.channels), mailboxes: n(v.mailboxes),
        devices: { ended: n(d.ended), failed: n(d.failed), unread: d.unread === true, unsure: n(d.unsure) },
        backups: Array.isArray(v.backups) ? v.backups.filter((x): x is string => typeof x === "string") : [],
        friendUntold: v.friendUntold === true, copyHere: v.copyHere === true, ...(v.removed === true ? { removed: true as const } : {}),
      };
    } catch { return undefined; }
  }

  /** The Beacon is gone: its address, secret and what was noted about it go too, so the next setup starts clean. */
  async function forgetBeacon(baseUrl: string): Promise<void> {
    if (main === baseUrl) await saveRelayUrl(env, undefined);
    await secrets.put(`admission-v1:${baseUrl}`, new Uint8Array(0));
    for (const k of ABOUT_BEACON) try { store?.removeItem(k); } catch { /* it only names a Beacon that is gone */ }
  }

  function removal(baseUrl: string): BeaconRemoval | undefined {
    if (signIn === undefined || relayAddress(baseUrl) === undefined) return undefined;
    const session = createSignInSession({ ...signIn, origin: "beacon_remove" });
    return {
      ...(signIn.profile.calls === undefined ? {} : { asksForCalls: true }),
      start: session.start,
      startPending: session.startPending,
      isReturn: session.isReturn,
      async finish(progress) {
        const token = await session.permission(progress);
        if (typeof token !== "string") return token;
        progress("deploying");
        const r = await removeRelay({ apiBase: signIn.profile.apiBase, token, fetch: signIn.fetch }, baseUrl, wait, signIn.profile.calls !== undefined);
        const revokeFailed = await session.giveBack();
        if (r.kind === "removed") {
          const left = read();
          if (left !== undefined) write({ ...left, removed: true });
          await forgetBeacon(baseUrl).catch(() => undefined);
          return { kind: "removed", revokeFailed };
        }
        if (r.kind === "failed") return { kind: "failed", reason: r.status === 0 && r.step === "accounts" ? "blocked" : r.step === "delete" ? "still_there" : "deploy", revokeFailed };
        return { kind: "failed", reason: r.kind === "cannot_remove" ? "cannot_update" : r.kind, revokeFailed };
      },
    };
  }

  return {
    look,
    async endDevices(othersHere) {
      let ended = 0, failed = 0, unsure = 0, unread = false;
      if (readGuest() !== null) return { ended, failed, unread, unsure };
      for (const { config: { baseUrl } } of homes) {
        const admission = await readAdmission(secrets, baseUrl).catch(() => undefined);
        if (admission === undefined || await usesSharedBeacon(secrets, baseUrl).catch(() => true)) continue;
        const rows = await devicesOf(baseUrl, admission);
        if (rows === "refused") continue; // not this device's to end
        if (rows === null) { unread = true; continue; }
        if (othersHere > 0) { unsure += rows.length; continue; }
        for (const { admission_hash: hash } of rows) {
          const ok = isAdmissionHash(hash) && await ask(baseUrl, admission, `${DEVICES_PATH}/${hash}`, "DELETE").then((r) => r.ok, () => false);
          if (ok) ended += 1; else failed += 1;
        }
      }
      return { ended, failed, unread, unsure };
    },
    async leaveFriend(othersHere) {
      const guest = readGuest();
      if (guest === null || othersHere > 0) return true;
      const told = await within(ASK_MS, releaseGuestPlace(env, secrets, guest.beacon, false), false);
      clearGuest();
      if (main === guest.beacon) await saveRelayUrl(env, undefined).catch(() => false);
      await secrets.put(`admission-v1:${guest.beacon}`, new Uint8Array(0)).catch(() => undefined);
      return told;
    },
    record(u, more) {
      if (main === undefined) return;
      const d = u.devices;
      const something = u.untold || u.channels !== 0 || u.mailboxes > 0 || d.failed + d.unsure > 0 || d.unread || more.friendUntold || more.copyHere;
      // A friend's Beacon is not this person's to clear up, and one that other profiles here use stays.
      if (!something && (more.whose === "friend" || more.othersHere > 0)) return;
      write({ ...u, ...more, baseUrl: main, backups: more.whose === "friend" ? [] : homes.map((h) => h.config.baseUrl).filter((b) => b !== main) });
    },
    read,
    clear() { try { store?.removeItem(LEFT); } catch { /* it shows once more */ } },
    removal,
    reconnect,
  };
}
