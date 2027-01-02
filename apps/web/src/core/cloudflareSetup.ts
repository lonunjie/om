// The "Sign in to Cloudflare" setup (ADR-0349) as the pages use it: adapts the installer engine (cloudflareInstall.ts) to the
// CloudflareSignIn block of @om/ui, for first run and for Settings > Message delivery (adding a backup). The access token lives
// only in this closure for one setup and is handed back as soon as the deployment is done or has failed; the address is stored
// only after it answered as a delivery service that asks for this device's setup value, exactly like a typed address.
import type { CloudflareSetupOutcome, CloudflareSetupStep, CloudflareSignInServices, ExistingChoice, HomeProbeResult } from "@om/ui";
import { hostBridge } from "@om/web-platform";
import type { TrustRoot } from "../update/signature";
import { APP_STATE_PREFIX } from "./appReturn";
import {
  SIGNIN_MAX_MS, beginSignIn, deployRelay, fetchVerifiedRelease, finishSignIn, isSignInReturn, pendingOrigin, readInstallProfile, revokeToken,
  type CloudflareInstallEnv, type CloudflareInstallProfile, type PendingStore, type ReplaceBeacon, type SignInOrigin, type VerifiedRelease,
} from "./cloudflareInstall";

/** How storing a checked address went: first run saves the main service, Settings adds a backup. */
export type SaveResult = "ok" | "failed";

/** What signing in needs, whatever is done with the permission afterwards. */
export interface SignInInput {
  readonly profile: CloudflareInstallProfile;
  /** Which screen this block is on; the return reopens the same screen. */
  readonly origin: SignInOrigin;
  /** Set inside the Android app, so a return that lands in the browser can find its way back (ADR-0364). */
  readonly statePrefix?: string;
  readonly store: PendingStore;
  readonly fetch: typeof fetch;
  readonly trustRoot: TrustRoot;
  readonly pageUrl: () => string;
  /** Opens the sign-in page in this tab. */
  readonly go: (url: string) => void;
  /** Takes the one-time code and state out of the address bar once they are used. */
  readonly clearReturn: () => void;
  /**
   * Before the sign-in page opens: makes sure this page runs the newest release. `true` when a newer one is being put in place (the page
   * reloads and the sign-in starts again on its own). An older copy can ask Cloudflare for a permission OM's client no longer lists, and
   * Cloudflare then refuses at once with `invalid_scope` (phones, 2026-12-21). Left out, or `false`, the sign-in opens as before.
   */
  readonly freshen?: () => Promise<boolean>;
}

export interface CloudflareSetupInput extends SignInInput {
  /** The setup value for the new delivery service (the same one the deploy-button path shows). */
  readonly prepare: () => Promise<string>;
  readonly probe: (baseUrl: string) => Promise<HomeProbeResult>;
  readonly save: (baseUrl: string) => Promise<SaveResult>;
  /** Waits between checks of a just-made address. */
  readonly wait?: (ms: number) => Promise<void>;
  /** How many times a just-made address is asked before the page offers "Check again". */
  readonly tries?: number;
  /**
   * Whether to stop and ask when the account already has an OM Beacon (ADR-0376): `new_device` before anything exists here, `guest` when
   * this device already has its own new OM. Left out, or `undefined` (adding a backup Beacon), another one is made.
   */
  readonly checkExisting?: () => "new_device" | "guest" | undefined;
  /** Settings, adding a backup: the workers.dev name of the main Beacon's account, which the sign-in must not be for (ADR-0377 decision 5). */
  readonly otherThan?: () => string | undefined;
}

/** What was picked at "You already use OM", kept over the sign-in that follows. */
const CHOICE = "om-cf-existing-choice-v1";
/** The Beacons this device uploaded ("account/script"). */
const MADE = "om-cf-made-v1";

const readMade = (store: PendingStore): string[] => {
  try { const v: unknown = JSON.parse(store.getItem(MADE) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The account and Beacon a choice was confirmed for. No `script`: the account had several and the person has not said which yet. */
interface Target { readonly accountId: string; readonly accountName?: string; readonly script?: string }
/** What the person picked on "You already use OM", for which Beacon, and how far a "start over" got (`deleted`, then `done`). */
interface Picked { readonly choice: ExistingChoice; readonly at: number; readonly target?: Target; readonly deleted?: true; readonly done?: true; /** "Delete all and start new" (ADR-0454): the Beacons the person was shown. */ readonly all?: readonly string[] }

const readTarget = (v: unknown): Target | undefined => {
  if (typeof v !== "object" || v === null) return undefined;
  const t = v as { accountId?: unknown; accountName?: unknown; script?: unknown };
  return typeof t.accountId !== "string" ? undefined
    : { accountId: t.accountId, ...(typeof t.accountName === "string" ? { accountName: t.accountName } : {}), ...(typeof t.script === "string" ? { script: t.script } : {}) };
};

/** Set while the page reloads into a newer release that `freshen` put in place: the sign-in then starts by itself, once. */
const START_AFTER_UPDATE = "om-cf-start-after-update-v1";
/** A reload that takes longer than this is not the one the person asked for: they press the button again. */
const START_AFTER_UPDATE_MS = 2 * 60_000;
const readStartFlag = (store: PendingStore, origin: SignInOrigin, now = Date.now()): boolean => {
  try {
    const raw = store.getItem(START_AFTER_UPDATE);
    if (raw === null) return false;
    const p = JSON.parse(raw) as { origin?: unknown; at?: unknown };
    return p.origin === origin && typeof p.at === "number" && now >= p.at && now - p.at <= START_AFTER_UPDATE_MS;
  } catch { return false; }
};

type Failed = Extract<CloudflareSetupOutcome, { kind: "failed" }>;

/** The sign-in itself, shared by setup and by the Beacon update (ADR-0358): one short-lived permission, held only in this closure. */
export function createSignInSession(input: SignInInput) {
  const { profile, store } = input;
  let token: string | undefined;
  return {
    start: async (): Promise<boolean> => {
      try {
        // Updated once already for this press (the flag is there): never a second time, so a release that keeps offering itself cannot loop.
        const resumed = store.getItem(START_AFTER_UPDATE) !== null;
        store.removeItem(START_AFTER_UPDATE);
        if (!resumed && input.freshen !== undefined && await input.freshen().catch(() => false)) {
          store.setItem(START_AFTER_UPDATE, JSON.stringify({ origin: input.origin, at: Date.now() }));
          return true; // the page reloads into the newer release and starts the sign-in there
        }
        input.go(await beginSignIn(profile, store, Date.now(), input.origin, input.statePrefix));
        return true;
      } catch { return false; }
    },
    startPending: (): boolean => token === undefined && readStartFlag(store, input.origin),
    // A return with no pending entry (started in another window, or already used) is first run's to explain: Settings is reached only with an identity.
    isReturn: (): boolean => token === undefined && isSignInReturn(input.pageUrl()) && (pendingOrigin(store) ?? "first_run") === input.origin,
    /** The permission of this session, trading the return for it the first time. */
    async permission(progress: (s: CloudflareSetupStep) => void): Promise<string | Failed> {
      if (token !== undefined) return token;
      progress("signing_in");
      const r = await finishSignIn(profile, store, input.pageUrl(), input.fetch);
      input.clearReturn();
      if (!r.ok) return { kind: "failed", reason: r.reason === "declined" || r.reason === "refused" ? r.reason : r.reason === "token_failed" ? "sign_in" : "expired", revokeFailed: false, ...(r.detail === undefined ? {} : { detail: r.detail }) };
      token = r.token;
      return token;
    },
    held: (): boolean => token !== undefined,
    /** Hands the permission back. `true` when it could not be (the person is told where to remove it). */
    giveBack: async (): Promise<boolean> => {
      const t = token;
      token = undefined;
      return t === undefined ? false : !(await revokeToken(profile, t, input.fetch));
    },
  };
}

export function createCloudflareSetup(input: CloudflareSetupInput): CloudflareSignInServices {
  const { profile } = input;
  const wait = input.wait ?? sleep;
  const tries = Math.max(1, input.tries ?? 4);
  const session = createSignInSession(input);
  const { giveBack } = session;
  let release: VerifiedRelease | undefined;
  /** The account did not give the help for calls this setup asked for; said once the Beacon answers. */
  let callsOff = false;
  const { store } = input;
  const picked = (): Picked | undefined => {
    try {
      const p = JSON.parse(store.getItem(CHOICE) ?? "null") as { choice?: unknown; origin?: unknown; at?: unknown; target?: unknown; deleted?: unknown; done?: unknown; all?: unknown } | null;
      if (p === null || p.origin !== input.origin || typeof p.at !== "number" || Date.now() < p.at || Date.now() - p.at > SIGNIN_MAX_MS) return undefined;
      if (p.choice !== "link" && p.choice !== "recover" && p.choice !== "separate" && p.choice !== "start_over") return undefined;
      const target = readTarget(p.target);
      const all = Array.isArray(p.all) ? p.all.filter((n): n is string => typeof n === "string") : [];
      return { choice: p.choice, at: p.at, ...(target === undefined ? {} : { target }), ...(p.deleted === true ? { deleted: true } : {}), ...(p.done === true ? { done: true } : {}), ...(all.length === 0 ? {} : { all }) };
    } catch { return undefined; }
  };
  const remember = (p: Picked): void => { try { store.setItem(CHOICE, JSON.stringify({ ...p, origin: input.origin })); } catch { /* the next sign-in asks again */ } };
  const chosen = (): ExistingChoice | undefined => picked()?.choice;
  const forgetChoice = (): void => { try { store.removeItem(CHOICE); } catch { /* it lapses on its own */ } };
  /** The names of the accounts this sign-in listed, and what it found: a choice made now is for exactly that. */
  const names = new Map<string, string>();
  let found: Target | undefined;
  /** What the person reads: the account's name, or its ID when the name is unknown or shared by both. */
  const named = (t: Target, other?: Target): { readonly account: string; readonly script?: string } => ({
    account: t.accountName === undefined ? t.accountId : t.accountName === other?.accountName && t.accountId !== other.accountId ? `${t.accountName} (${t.accountId})` : t.accountName,
    ...(t.script === undefined ? {} : { script: t.script }),
  });
  const madeHere = {
    has: (key: string): boolean => readMade(store).includes(key),
    add: (key: string): void => { try { store.setItem(MADE, JSON.stringify([...readMade(store).filter((k) => k !== key), key].slice(-16))); } catch { /* a retry then asks, and "Start a separate one" carries on */ } },
  };

  const check = async (baseUrl: string, progress: (s: CloudflareSetupStep) => void, revokeFailed: boolean): Promise<CloudflareSetupOutcome> => {
    progress("checking");
    for (let i = 0; i < tries; i++) {
      if (i > 0) await wait(5_000);
      let r: HomeProbeResult;
      try { r = await input.probe(baseUrl); } catch { continue; }
      // Same rule as a typed address: only a healthy delivery service that asks for this device's setup value is stored.
      if (r.kind !== "ok" || r.health === "unhealthy" || r.admission !== true) continue;
      progress("saving");
      const saved = await input.save(r.baseUrl).catch((): SaveResult => "failed");
      return saved === "ok" ? { kind: "connected", revokeFailed, ...(callsOff ? { callsOff } : {}) } : { kind: "failed", reason: "save", revokeFailed };
    }
    return { kind: "not_answering", baseUrl, revokeFailed };
  };

  return {
    start: session.start,
    startPending: session.startPending,
    isReturn: session.isReturn,
    ...(profile.calls === undefined ? {} : { asksForCalls: true }),
    ...(profile.storage === undefined ? {} : { asksForStorage: true }),
    choose: (choice) => { remember({ choice, at: Date.now(), ...(found === undefined ? {} : { target: found }) }); },
    chosen,
    forgetChoice,
    decline: async () => ({ kind: "failed", reason: "not_confirmed", revokeFailed: await giveBack() }),
    async finish(progress, accountId, scriptName, confirmed, deleteAll) {
      if (!session.held() && accountId !== undefined) return { kind: "failed", reason: "expired", revokeFailed: false };
      const token = await session.permission(progress);
      if (typeof token !== "string") return token;
      if (release === undefined) {
        progress("release");
        const v = await fetchVerifiedRelease(profile, input.fetch, input.trustRoot);
        if (!v.ok) return { kind: "failed", reason: "release", revokeFailed: await giveBack() };
        release = v.release;
      }
      let hex: string;
      try { hex = await input.prepare(); } catch { return { kind: "failed", reason: "save", revokeFailed: await giveBack() }; }
      progress("deploying");
      let pick = picked();
      // "Delete all and start new", pressed on the list of this account's Beacons: that is what this sign-in does now.
      if (deleteAll !== undefined && accountId !== undefined) {
        const accountName = names.get(accountId);
        pick = { choice: "start_over", at: Date.now(), target: { accountId, ...(accountName === undefined ? {} : { accountName }) }, all: deleteAll };
        remember(pick);
      }
      // The person was shown this account and this Beacon by name and said yes: from here on the choice is for it and nothing else.
      if (confirmed === true && pick !== undefined && accountId !== undefined && scriptName !== undefined && (pick.target?.accountId !== accountId || pick.target.script !== scriptName)) {
        const accountName = names.get(accountId);
        pick = { choice: pick.choice, at: pick.at, target: { accountId, script: scriptName, ...(accountName === undefined ? {} : { accountName }) } };
        remember(pick);
      }
      // Only "someone else uses this account" (and a guest finishing) makes a second Beacon.
      const ask = pick?.choice === "separate" || pick?.choice === "recover" || pick?.choice === "start_over" ? undefined : input.checkExisting?.();
      // Once "start over" has made the new Beacon, another try must not delete it: it is only given this device's setup value again.
      const mode: ReplaceBeacon["mode"] | undefined = pick?.choice === "recover" || (pick?.choice === "start_over" && pick.done === true) ? "new_secret" : pick?.choice === "start_over" ? "start_over" : undefined;
      const script = scriptName ?? (pick?.deleted === true ? pick.target?.script : undefined);
      let deleted = pick?.choice === "start_over" && pick.done !== true && pick.deleted === true;
      const target = pick?.target;
      // Pressing one of several Beacons, on a button that says what happens to it, is the yes for that one; the account must match all the same.
      const yes = target === undefined ? undefined : { accountId: target.accountId, ...((scriptName ?? target.script) === undefined ? {} : { script: scriptName ?? target.script }) };
      const replace: ReplaceBeacon | undefined = mode === undefined ? undefined : {
        mode, ...(script === undefined ? {} : { script }), ...(yes === undefined ? {} : { confirmed: yes }), ...(mode === "start_over" && pick?.all !== undefined ? { all: pick.all } : {}),
        deleting: (name) => { deleted = true; if (pick !== undefined && target !== undefined) remember({ ...pick, target: { ...target, script: name }, deleted: true }); },
      };
      const otherThan = input.otherThan?.();
      const d = await deployRelay({ apiBase: profile.apiBase, token, fetch: input.fetch }, release, hex, { ...(accountId === undefined ? {} : { accountId }), stopIfPresent: ask !== undefined, madeHere, ...(replace === undefined ? {} : { replace }), ...(otherThan === undefined ? {} : { otherThan }), ...(profile.calls === undefined ? {} : { calls: profile.calls }), ...(profile.storage === undefined ? {} : { storage: true }) });
      // A choice of account or Beacon keeps the permission for the next step; every other answer ends it.
      if (d.kind === "choose_account") {
        for (const a of d.accounts) names.set(a.id, a.name);
        return { kind: "choose_account", accounts: d.accounts };
      }
      const action = pick?.choice === "start_over" ? "start_over" : "recover";
      if (d.kind === "choose_beacon") return { kind: "choose_beacon", action, accountId: d.accountId, scripts: d.scripts, ...(d.changedAt === undefined ? {} : { changedAt: d.changedAt }) };
      if (d.kind === "confirm") {
        const accountName = d.account.name ?? names.get(d.account.id);
        if (accountName !== undefined) names.set(d.account.id, accountName);
        const here: Target = { accountId: d.account.id, script: d.script, ...(accountName === undefined ? {} : { accountName }) };
        return { kind: "confirm_other", action, accountId: here.accountId, script: d.script, here: { ...named(here, target), script: d.script }, ...(target === undefined ? {} : { before: named(target, here) }) };
      }
      const revokeFailed = await giveBack();
      if (pick?.choice === "start_over" && d.kind === "deployed") remember({ ...pick, ...(target === undefined ? {} : { target: { ...target, script: d.scriptName } }), deleted: true, done: true });
      if (d.kind === "existing") {
        const accountName = d.account.name ?? names.get(d.account.id);
        found = { accountId: d.account.id, ...(accountName === undefined ? {} : { accountName }), ...(d.scripts.length === 1 ? { script: d.scripts[0] as string } : {}) };
      }
      switch (d.kind) {
        case "existing": return { kind: "existing", guest: ask === "guest", revokeFailed };
        case "deployed": callsOff = d.callsOff === true; return check(d.baseUrl, progress, revokeFailed);
        case "no_account": return { kind: "failed", reason: "no_account", revokeFailed };
        case "no_free_name": return { kind: "failed", reason: "no_free_name", revokeFailed };
        case "no_beacon": return { kind: "failed", reason: "wrong_account", revokeFailed };
        case "cannot_update": return { kind: "failed", reason: "cannot_update", revokeFailed };
        case "same_account": return { kind: "failed", reason: "same_account", revokeFailed };
        case "failed": {
          // Status 0 on the first call: the browser never got an answer (a page that may not call the vendor's API directly).
          if (d.status === 0 && d.step === "accounts") return { kind: "failed", reason: "blocked", revokeFailed };
          const lost = d.status === 0 || d.status >= 500;
          // "Nothing you already had was changed" must stay true.
          const reason = d.partly === true || (deleted && (d.step === "upload" || d.step === "enable")) ? "deleted_not_made"
            : (mode === "new_secret" && (d.step === "enable" || (d.step === "upload" && lost))) || (d.step === "delete" && lost) ? "maybe_changed" : "deploy";
          return { kind: "failed", reason, revokeFailed };
        }
      }
    },
    check: (baseUrl, progress) => check(baseUrl, progress, false),
  };
}

/** The profile for this page, or `undefined` (the sign-in is then not offered and only the deploy button is). */
export function installProfile(env: CloudflareInstallEnv, pageUrl: string): CloudflareInstallProfile | undefined {
  try { return readInstallProfile(env, new URL("/", pageUrl).href); } catch { return undefined; }
}

/**
 * Cloudflare sends the person back to this app's root page. When the sign-in was started in Settings, the address is moved to
 * Settings > Your Beacon before the app reads it, so the add steps or the update card reopen there. "Remove my Beacon too" is a page of its
 * own after the profile is gone, so it stays at the root. Call once, before the app first renders.
 */
export function routeSignInReturn(store: PendingStore, loc: { readonly href: string; readonly pathname: string; readonly search: string }, replace: (url: string) => void): void {
  try {
    if (!isSignInReturn(loc.href) || ["first_run", "beacon_remove"].includes(pendingOrigin(store) ?? "first_run") || loc.pathname !== "/") return;
    // Cards among the page's less used settings are on its second screen.
    const second = ["beacon_calls", "beacon_storage", "beacon_list"].includes(pendingOrigin(store) ?? "") ? "/more" : "";
    replace(`/settings/beacon${second}${loc.search}`); // the page's own address: an old one would be rewritten and lose the query
  } catch { /* storage refused: the return is handled where it lands */ }
}

/**
 * Where a browser keeps the pending sign-in: localStorage, so the return still finds it when an installed app on a phone comes back
 * from the sign-in page in another window (sessionStorage is per window). Falls back to sessionStorage, else `undefined`.
 */
export function browserSignInStore(): PendingStore | undefined {
  const g = globalThis as Partial<Pick<typeof globalThis, "localStorage" | "sessionStorage">>;
  try { if (g.localStorage !== undefined) return g.localStorage; } catch { /* storage refused (private mode, settings) */ }
  try { return g.sessionStorage; } catch { return undefined; }
}

/** The page-wide pieces of the sign-in setup in a browser tab, or `undefined` when this build carries no complete profile. */
export type SignInHost = Pick<CloudflareSetupInput, "profile" | "store" | "fetch" | "trustRoot" | "pageUrl" | "go" | "clearReturn" | "freshen" | "statePrefix">;
export function browserSignInHost(env: CloudflareInstallEnv, trustRoot: TrustRoot, freshen?: () => Promise<boolean>): SignInHost | undefined {
  const g = globalThis as Partial<Pick<typeof globalThis, "location" | "history">> & Pick<typeof globalThis, "fetch">;
  const store = browserSignInStore();
  if (g.location === undefined || store === undefined || g.history === undefined) return undefined;
  const profile = installProfile(env, g.location.href);
  if (profile === undefined) return undefined;
  const loc = g.location;
  const hist = g.history;
  const host = hostBridge();
  return {
    profile, store, fetch: g.fetch.bind(g), trustRoot,
    pageUrl: () => loc.href,
    ...(host === undefined
      ? { go: (url: string) => { loc.assign(url); } }
      // In the Android app the sign-in page opens over it; the pending sign-in stays in this page's storage either way.
      : { statePrefix: APP_STATE_PREFIX, go: (url: string) => { void host.request("signIn.open", { url }).catch(() => { loc.assign(url); }); } }),
    clearReturn: () => { hist.replaceState(hist.state, "", loc.pathname + loc.hash); },
    ...(freshen === undefined ? {} : { freshen }),
  };
}
