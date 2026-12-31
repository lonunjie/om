// Guest passes and hosted guests on the web (ADR-0354, home-api.md section 3.4).
// Inviter side: keep a few single-use passes minted on the owner's own Beacon and put one in each invite link (a link without one still works:
// the person just goes to normal setup). Invitee side: read the Beacon out of the invite, redeem the pass with the hash of an admission secret made
// on this device, and remember that this install is a guest until it finishes setting up (the bar after 1 hour, sending waits after 24 hours).
import { decode, fromBase64Url, toBase64Url, type CborValue } from "@om/home-wire";
import { adoptAdmission, checkProviderUrl, createIndexedDbSecretStore, pendingAdmissionHash, readAdmission } from "@om/provider-http";
import { hostBridge } from "@om/web-platform";

export const GUEST_BAR_AFTER_MS = 60 * 60 * 1000;
export const GUEST_SEND_WAITS_AFTER_MS = 24 * 60 * 60 * 1000;

interface Store { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
const local = (): Store | null => { try { return globalThis.localStorage; } catch { return null; } };

// ---------------------------------------------------------------------------------------------- reading the Beacon out of an invite

/** The delivery service the invite names (its first introduction service), as an https address, or null when it names none this build can use. */
export function inviteBeacon(token: string, allowLoopbackHttp = false): string | null {
  try {
    const raw = fromBase64Url(token);
    if (raw.length <= 48) return null;
    const list: CborValue = decode(raw.slice(48));
    if (!Array.isArray(list)) return null;
    const first: CborValue | undefined = (list as readonly CborValue[])[0];
    const uri: unknown = first instanceof Map ? (first as ReadonlyMap<number | string, CborValue>).get(0) : undefined;
    if (typeof uri !== "string") return null;
    const r = checkProviderUrl(uri, { allowLoopbackHttp });
    return r.ok ? r.config.baseUrl : null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------- the invitee

export type RedeemOutcome = "ok" | "full" | "unavailable";

/** Asks the inviter's Beacon for a guest place with this device's own admission secret. `full` also covers a pass that is spent or out of date: the person goes to normal setup either way. */
export async function redeemPass(baseUrl: string, pass: string, admissionHashHex: string, doFetch: typeof fetch): Promise<RedeemOutcome> {
  let r: Response;
  try {
    r = await doFetch(`${baseUrl}/v1/sponsorship/redeem`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pass, admission_hash: admissionHashHex }) });
  } catch { return "unavailable"; }
  if (r.status === 200) return "ok";
  if (r.status >= 500 && r.status !== 507) return "unavailable"; // 507 is the Home's "quota": a full service, not a broken one
  return "full";
}

/**
 * `replyAt`: when the inviter first wrote back. The bar waits for both an hour of use and that first reply (ADR-0354 decision 7).
 * `closesAt` (unix seconds): the inviter's service said this guest place ended and new messages stop reaching it then (R-266).
 */
export interface GuestRecord { readonly beacon: string; readonly since: number; readonly name: string; readonly replyAt?: number; readonly closesAt?: number }
const GUEST_KEY = "om.guest-v1";

export function readGuest(store: Store | null = local()): GuestRecord | null {
  try {
    const v: unknown = JSON.parse(store?.getItem(GUEST_KEY) ?? "null");
    if (typeof v !== "object" || v === null) return null;
    const { beacon, since, name, replyAt, closesAt } = v as { beacon?: unknown; since?: unknown; name?: unknown; replyAt?: unknown; closesAt?: unknown };
    return typeof beacon === "string" && typeof since === "number" && typeof name === "string"
      ? { beacon, since, name, ...(typeof replyAt === "number" ? { replyAt } : {}), ...(typeof closesAt === "number" ? { closesAt } : {}) } : null;
  } catch { return null; }
}

/**
 * A guest in a browser may turn on message alerts, never channel alerts: those would show the inviter's Beacon which channels the guest
 * follows (ADR-0354 decision 5, amended 2026-12-31). The Android app looks for itself.
 */
export const browserGuest = (): boolean => hostBridge() === undefined && readGuest() !== null;
export function writeGuest(g: GuestRecord, store: Store | null = local()): void { try { store?.setItem(GUEST_KEY, JSON.stringify(g)); } catch { /* blocked storage: the guest limits then simply do not show */ } }
/**
 * The inviter's service announced, on a drain of this install's own mailbox, that the guest place closes at `closesAt` (R-266). Kept only for
 * the service this install is a guest of; the earliest announced time counts. Returns whether anything changed.
 */
export function noteGuestClosing(beacon: string, closesAt: number, store: Store | null = local()): boolean {
  const g = readGuest(store);
  if (g === null || g.beacon !== beacon || !Number.isSafeInteger(closesAt) || closesAt <= 0) return false;
  if (g.closesAt !== undefined && g.closesAt <= closesAt) return false;
  writeGuest({ ...g, closesAt }, store);
  return true;
}

export function clearGuest(store: Store | null = local()): void { try { store?.removeItem(GUEST_KEY); } catch { /* nothing to clear */ } }

/** Where a guest stands: nothing to say, a gentle bar (the later of 1 hour of use and the inviter's first reply), or sending waits (24 hours on). Reading always works. */
export type GuestStage = "none" | "bar" | "send_waits";
export function guestStage(g: GuestRecord | null, now: number): GuestStage {
  if (g === null) return "none";
  const age = now - g.since;
  return age >= GUEST_SEND_WAITS_AFTER_MS ? "send_waits" : age >= GUEST_BAR_AFTER_MS && g.replyAt !== undefined ? "bar" : "none";
}

/** A name kept across the restart that follows joining (the restart reloads the page). */
const NAME_KEY = "om.guest-join-v1";
export function rememberJoin(name: string, beacon: string, store: Store | null = local()): void { try { store?.setItem(NAME_KEY, JSON.stringify({ name, beacon })); } catch { /* see writeGuest */ } }
export function takeJoin(store: Store | null = local()): { readonly name: string; readonly beacon: string } | null {
  try {
    const v: unknown = JSON.parse(store?.getItem(NAME_KEY) ?? "null");
    if (typeof v !== "object" || v === null) return null;
    const { name, beacon } = v as { name?: unknown; beacon?: unknown };
    return typeof name === "string" && typeof beacon === "string" ? { name, beacon } : null;
  } catch { return null; }
}
export function forgetJoin(store: Store | null = local()): void { try { store?.removeItem(NAME_KEY); } catch { /* nothing */ } }

/**
 * "Use my existing OM instead" (ADR-0377 decision 4): set once the new account is closed, so that after the wipe and its reload this device
 * opens on the page that links it to the other one. Kept until it is linked or the person goes back.
 */
const EXISTING_KEY = "om.use-existing-v1";
export const markUseExisting = (): void => { try { local()?.setItem(EXISTING_KEY, "1"); } catch { /* first run then opens as usual */ } };
export const wantsExisting = (): boolean => { try { return local()?.getItem(EXISTING_KEY) === "1"; } catch { return false; } };
export const clearUseExisting = (): void => { try { local()?.removeItem(EXISTING_KEY); } catch { /* nothing */ } };

/**
 * "Set up on my own instead" (ADR-0354). Kept for this tab, against the pass it was chosen for: a reload (a phone drops a tab left in the
 * background) then stays on their own setup instead of showing the Join screen again.
 */
const OWN_KEY = "om.guest-own-setup-v1";
export const markOwnSetup = (pass: string): void => { try { globalThis.sessionStorage.setItem(OWN_KEY, pass); } catch { /* a reload then shows the Join screen */ } };
export const choseOwnSetup = (pass: string): boolean => { try { return globalThis.sessionStorage.getItem(OWN_KEY) === pass; } catch { return false; } };

export interface JoinEnv { readonly indexedDB: IDBFactory; readonly fetch?: typeof fetch; readonly allowLoopbackHttp?: boolean }

/** Redeems the pass and binds this device's admission secret to the inviter's Beacon. `joined` means the address can be saved as this install's service. */
export async function joinOnBeacon(env: JoinEnv, beacon: string, pass: string): Promise<"joined" | RedeemOutcome> {
  const store = createIndexedDbSecretStore(env.indexedDB);
  // The pending secret is kept apart for each inviter's service. The ordinary one may already be the main secret of a Beacon this person is setting
  // up, and must never be sent to the address in a link. It is stored, so asking again after a lost answer still gets the same single-use place.
  const slot = (name: string): string => (name.endsWith(`:${beacon}`) ? name : `guest-${name}:${beacon}`);
  const secrets = { get: (name: string) => store.get(slot(name)), put: (name: string, value: Uint8Array) => store.put(slot(name), value) };
  const hash = await pendingAdmissionHash(secrets);
  const out = await redeemPass(beacon, pass, hash, env.fetch ?? globalThis.fetch.bind(globalThis));
  if (out !== "ok") return out;
  return (await adoptAdmission(secrets, beacon)) ? "joined" : "unavailable";
}

// ---------------------------------------------------------------------------------------------- the inviter

const POOL_KEY = "om.guest-passes-v1";
const POOL_SIZE = 3;
const PASS_SECONDS = 7 * 24 * 60 * 60;

interface PooledPass { readonly pass: string; readonly expires: number }
const readPool = (store: Store | null, now: number): PooledPass[] => {
  try {
    const v: unknown = JSON.parse(store?.getItem(POOL_KEY) ?? "[]");
    return Array.isArray(v) ? (v as PooledPass[]).filter((p) => typeof p.pass === "string" && typeof p.expires === "number" && p.expires > now + 3600) : [];
  } catch { return []; }
};
const writePool = (store: Store | null, list: readonly PooledPass[]): void => { try { store?.setItem(POOL_KEY, JSON.stringify(list)); } catch { /* the pool is only a convenience */ } };

let linkPasses = new Map<string, string>();
let nameHint: string | null = null;
export const setInviterName = (name: string | undefined): void => { nameHint = name === undefined || name.trim() === "" ? null : name.trim(); };

export interface PoolEnv extends JoinEnv { readonly baseUrl: string; readonly now?: () => number; readonly store?: Store | null }

/** Tops the pool up on the owner's Beacon. Silent when this install is not the owner (a guest holds no owner secret) or the Beacon has no guest passes. */
export async function topUpPasses(env: PoolEnv): Promise<void> {
  const store = env.store === undefined ? local() : env.store;
  const now = (env.now ?? Date.now)();
  const have = readPool(store, now);
  if (have.length >= POOL_SIZE || readGuest(store) !== null) return;
  const secrets = createIndexedDbSecretStore(env.indexedDB);
  const secret = await readAdmission(secrets, env.baseUrl);
  if (secret === undefined) return;
  const doFetch = env.fetch ?? globalThis.fetch.bind(globalThis);
  const next = [...have];
  for (let i = have.length; i < POOL_SIZE; i++) {
    let r: Response;
    try {
      r = await doFetch(`${env.baseUrl}/v1/sponsorship/passes`, {
        method: "POST", headers: { "content-type": "application/json", "om-admission": toBase64Url(secret) },
        body: JSON.stringify({ request_id: toBase64Url(crypto.getRandomValues(new Uint8Array(16))), expires_at: Math.floor(now / 1000) + PASS_SECONDS }),
      });
    } catch { break; }
    if (r.status !== 200) break; // not offered here, or the Beacon is full of open passes: invites then carry none
    const body = (await r.json().catch(() => null)) as { pass?: unknown } | null;
    if (typeof body?.pass !== "string") break;
    next.push({ pass: body.pass, expires: now + PASS_SECONDS * 1000 });
  }
  writePool(store, next);
}

/** The pass that goes with this invite link (the same one every time the link is shown), or null. Each pass is given to one link only. */
export function passFor(coreLink: string, store: Store | null = local(), now: number = Date.now()): { readonly pass: string | null; readonly name: string | null } {
  const known = linkPasses.get(coreLink);
  if (known !== undefined) return { pass: known, name: nameHint };
  const pool = readPool(store, now);
  const taken = pool.shift();
  if (taken === undefined) return { pass: null, name: nameHint };
  writePool(store, pool);
  linkPasses.set(coreLink, taken.pass);
  return { pass: taken.pass, name: nameHint };
}

export const resetGuestPassesForTest = (): void => { linkPasses = new Map(); nameHint = null; };

// ---------------------------------------------------------------------------------------------- group links (ADR-0453)

/** A group link's first delivery service (its sharer's) and the group's name, or null when this build cannot use it. */
export function groupLinkHost(link: string, allowLoopbackHttp = false): { readonly beacon: string; readonly name: string | null } | null {
  try {
    const value: CborValue = decode(fromBase64Url(link.slice("om:group/".length)));
    if (!(value instanceof Map)) return null;
    const map = value as ReadonlyMap<number | string, CborValue>;
    const services = map.get(3);
    const first: unknown = Array.isArray(services) ? services[0] : undefined;
    if (typeof first !== "string") return null;
    const r = checkProviderUrl(first, { allowLoopbackHttp });
    if (!r.ok) return null;
    const raw = map.get(4);
    // Shown before Core has read the link, so cleaned the same way: no control or direction characters, not too long.
    const name = typeof raw === "string" ? Array.from(raw.replace(/[\p{Cc}\p{Cf}]/gu, "").trim()).slice(0, 40).join("") : "";
    return { beacon: r.config.baseUrl, name: name === "" ? null : name };
  } catch { return null; }
}

const GROUP_POOL_KEY = "om.group-passes-v1";
/** How many places one shared group link offers. */
export const GROUP_POOL_SIZE = 5;
const GROUP_PASS_SECONDS = 14 * 24 * 60 * 60 - 60 * 60; // a Beacon takes 14 days at most
/** A pass with less than this left is not put in a link: whoever gets it needs time to open it. */
const GROUP_PASS_LEFT_MS = 7 * 24 * 60 * 60 * 1000;

interface GroupPool { readonly beacon: string; readonly mintedAt: number; readonly passes: readonly PooledPass[] }
const readGroupPool = (store: Store | null): GroupPool | null => {
  try {
    const v = JSON.parse(store?.getItem(GROUP_POOL_KEY) ?? "null") as Partial<GroupPool> | null;
    return typeof v?.beacon === "string" && typeof v.mintedAt === "number" && Array.isArray(v.passes) ? (v as GroupPool) : null;
  } catch { return null; }
};

/** Mints one pass on the owner's Beacon, or null when it gives none (not offered, too many open, offline). */
async function mintPass(env: PoolEnv, secret: Uint8Array, expiresAt: number): Promise<string | null> {
  try {
    const r = await (env.fetch ?? globalThis.fetch.bind(globalThis))(`${env.baseUrl}/v1/sponsorship/passes`, {
      method: "POST", headers: { "content-type": "application/json", "om-admission": toBase64Url(secret) },
      // `unapproved`: the place ends after a day unless the person is let into a group (ADR-0453).
      body: JSON.stringify({ request_id: toBase64Url(crypto.getRandomValues(new Uint8Array(16))), expires_at: expiresAt, unapproved: true }),
    });
    const body = r.status === 200 ? ((await r.json().catch(() => null)) as { pass?: unknown } | null) : null;
    return typeof body?.pass === "string" ? body.pass : null;
  } catch { return null; }
}

/**
 * Keeps the passes that go in shared group links. A Beacon does not say which pass a guest used, so for every guest who has
 * joined since the last look, one new pass goes first and the oldest drops off the end.
 */
export async function topUpGroupPasses(env: PoolEnv): Promise<void> {
  const store = env.store === undefined ? local() : env.store;
  const now = (env.now ?? Date.now)();
  if (readGuest(store) !== null) return;
  const secret = await readAdmission(createIndexedDbSecretStore(env.indexedDB), env.baseUrl);
  if (secret === undefined) return;
  let pool = readGroupPool(store);
  if (pool !== null && pool.beacon !== env.baseUrl) pool = null;
  let used = 0;
  if (pool !== null) {
    let guests: unknown;
    try {
      const r = await (env.fetch ?? globalThis.fetch.bind(globalThis))(`${env.baseUrl}/v1/sponsorship/guests`, { headers: { "om-admission": toBase64Url(secret) } });
      guests = r.status === 200 ? await r.json() : null;
    } catch { return; }
    const since = Math.floor(pool.mintedAt / 1000);
    if (Array.isArray(guests)) used = (guests as readonly { redeemed_at?: unknown }[]).filter((g) => typeof g.redeemed_at === "number" && g.redeemed_at >= since).length;
  }
  const kept = (pool?.passes ?? []).filter((p) => p.expires > now + GROUP_PASS_LEFT_MS);
  const wanted = Math.min(GROUP_POOL_SIZE, Math.max(used, GROUP_POOL_SIZE - kept.length));
  const fresh: PooledPass[] = [];
  while (fresh.length < wanted) {
    const pass = await mintPass(env, secret, Math.floor(now / 1000) + GROUP_PASS_SECONDS);
    if (pass === null) break;
    fresh.push({ pass, expires: now + GROUP_PASS_SECONDS * 1000 });
  }
  if (fresh.length === 0) return;
  const passes = [...fresh, ...kept].slice(0, GROUP_POOL_SIZE);
  try { store?.setItem(GROUP_POOL_KEY, JSON.stringify({ beacon: env.baseUrl, mintedAt: now, passes } satisfies GroupPool)); } catch { /* links then carry none */ }
}

// Passes count against the Beacon's limit on open ones (which invites share), so they are made only once a group link is
// shared from this device, and kept up from then on.
let groupEnv: PoolEnv | null = null;
let groupAsked = false;
let groupVersion = 0;
const groupWatchers = new Set<() => void>();
export const watchGroupPasses = (w: () => void): (() => void) => { groupWatchers.add(w); return () => { groupWatchers.delete(w); }; };
export const groupPassesVersion = (): number => groupVersion;

/** At load: where passes are made; renews them if this device has shared a group link before. */
export async function setGroupPassEnv(env: PoolEnv | null): Promise<void> {
  groupEnv = env;
  groupAsked = false;
  if (env !== null && readGroupPool(env.store === undefined ? local() : env.store) !== null) await topUpGroupPasses(env);
}

/** A group link is on screen: makes this device's first passes, once, if the link's first service is its own. */
export function askGroupPasses(link: string, allowLoopbackHttp = false): void {
  const env = groupEnv;
  if (env === null || groupAsked || groupLinkHost(link, allowLoopbackHttp)?.beacon !== env.baseUrl) return;
  groupAsked = true;
  void topUpGroupPasses(env).then(() => { groupVersion += 1; for (const w of groupWatchers) w(); }, () => undefined);
}

/** The passes to share with this group link: only for a link whose first service is the Beacon they were made on. */
export function groupPassesFor(link: string, allowLoopbackHttp = false, store: Store | null = local(), now: number = Date.now()): readonly string[] {
  const pool = readGroupPool(store);
  if (pool === null || groupLinkHost(link, allowLoopbackHttp)?.beacon !== pool.beacon) return [];
  return pool.passes.filter((p) => p.expires > now + 60 * 60 * 1000).map((p) => p.pass);
}

/**
 * Tells the inviter's service this person has left (their own secret, nothing else), after their routes moved to their own service: `moved=1`
 * makes the old mailbox answer a typed `moved`, so contacts that missed the new route send there instead (R-266, PC-D06). A failure is
 * harmless: the place ends by itself after 30 days. `moved` is false when the profile was deleted: there is no new route to send to then.
 * Resolves to whether the service said yes.
 */
export async function releaseGuestPlace(env: JoinEnv, secrets: Pick<ReturnType<typeof createIndexedDbSecretStore>, "get" | "put">, beacon: string, moved = true): Promise<boolean> {
  try {
    const secret = await readAdmission(secrets, beacon);
    if (secret === undefined) return false;
    const r = await (env.fetch ?? globalThis.fetch.bind(globalThis))(`${beacon}/v1/sponsorship/self${moved ? "?moved=1" : ""}`, { method: "DELETE", headers: { "om-admission": toBase64Url(secret) } });
    return r.ok;
  } catch { return false; }
}
