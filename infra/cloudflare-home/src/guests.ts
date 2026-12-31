// SPDX-License-Identifier: AGPL-3.0-or-later
// Guest passes and hosted guests (om.sponsorship.v1, ADR-0354, home-api.md section 3.4). One SQLite Durable Object for the whole Home.
// It holds hashes and counters only: the hash of each pass, the hash of each guest's admission secret, the day's redemption count and, per
// guest, which resources the guest has made. It never learns an account, a device or a name.
// The same object keeps the owner's device admissions (om.devices.v1, ADR-0377, section 3.7): the hash of each linked device's own secret
// and which resources that device made, so that ending an admission also ends what it made. Guests and devices share `resources` and `endings`.
import { DurableObject } from "cloudflare:workers";
import { HomeError, MAX_DEVICE_ADMISSIONS, type HomeErrorName } from "@om/home-wire";
import type { Env } from "./env";
import { GUEST_LIMITS, TESTER_LIMITS } from "./limits";
import { all, one, run, metered, type Metered } from "./sql";

const DAY = 86_400;

export interface GuestRow { readonly guest_id: string; readonly redeemed_at: number; readonly expires_at: number; readonly state: "live" | "removed" | "expired" }
/** A refusal crosses the Durable Object boundary as data: a thrown HomeError would lose its type on the way. */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: HomeErrorName };
const attempt = <T>(f: () => T): Outcome<T> => {
  try { return { ok: true, value: f() }; } catch (e) { if (e instanceof HomeError) return { ok: false, error: e.errorName }; throw e; }
};

/** Who an admission secret belongs to, other than the owner: a guest (small limits) or one of the owner's devices. `id` is random and local to this Home. */
export interface Admitted { readonly id: string; readonly guest: boolean }
export interface DeviceRow { readonly admission_hash: string; readonly admitted_at: number; readonly state: "live" | "removed" }

/** Resources of a removed device told in one go; the alarm goes on with the rest (one invocation may make only so many calls). */
const TELL_BATCH = 200;
/** An ended device admission is remembered this long after everything it made has closed, so that a late repeat cannot bring it back. */
const ENDED_DEVICE_SECONDS = 2 * GUEST_LIMITS.closureFloorSeconds;

/** A review link as the owner sees it (om.review.links.v1, ADR-0461). The token itself is never kept, only its hash. */
export interface ReviewLinkRow { readonly id: string; readonly label: string; readonly created_at: number; readonly expires_at: number | null; readonly limit: number; readonly live: number; readonly state: "live" | "expired" | "revoked" }
export interface TesterResult { readonly tester_id: string; readonly expires_at: number }

interface Ending { readonly guest_id: string; readonly ended_at: number; readonly moved: number }

export interface RedeemResult { readonly guest_id: string; readonly expires_at: number }

/** How long a tester account lasts: `OM_REVIEW_ACCOUNT_DAYS` (1 to 30), 7 where unset. */
const testerSeconds = (env: Env): number => {
  const d = Number(env.OM_REVIEW_ACCOUNT_DAYS);
  return (Number.isInteger(d) && d >= 1 && d <= 30 ? d : TESTER_LIMITS.accountDays) * DAY;
};

const hex = (n: number): string => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

export class GuestRegistry extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly store: Metered;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = metered(ctx, env);
    this.sql = this.store.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS passes (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, minted_at INTEGER NOT NULL, adm TEXT, guest_id TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, adm TEXT NOT NULL UNIQUE, redeemed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, removed_at INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS resources (guest_id TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (guest_id, key))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS days (day INTEGER PRIMARY KEY, redeemed INTEGER NOT NULL)");
    // R-266: a guest's place ended (removed, left, or the grant ran out). `told` is 2 once everything the guest made has been told (1: an older
    // version told only the queues, so the rest still has to hear); `moved` once the
    // guest said it finished setting up elsewhere (its new route is published to its contacts, so its queues answer deposits with `moved`).
    this.sql.exec("CREATE TABLE IF NOT EXISTS endings (guest_id TEXT PRIMARY KEY, ended_at INTEGER NOT NULL, moved INTEGER NOT NULL DEFAULT 0, told INTEGER NOT NULL DEFAULT 0)");
    // ADR-0377: the owner's linked devices, and which device made a pass (its unused passes end with it).
    this.sql.exec("CREATE TABLE IF NOT EXISTS devices (adm TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, admitted_at INTEGER NOT NULL, removed_at INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS pass_makers (hash TEXT PRIMARY KEY, device_id TEXT NOT NULL)");
    // ADR-0453: passes from group links, and the places made with one that nobody has approved yet. Past `keep_by` such a place is
    // lapsed: not counted and able to make nothing new. Nothing is closed, so an approval later on brings it back.
    this.sql.exec("CREATE TABLE IF NOT EXISTS unapproved_passes (hash TEXT PRIMARY KEY)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS unapproved (guest_id TEXT PRIMARY KEY, keep_by INTEGER NOT NULL)");
    // ADR-0461: review links and the throwaway tester accounts made from them. Used only on a Home with OM_REVIEW=1.
    this.sql.exec("CREATE TABLE IF NOT EXISTS review_links (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER, max_live INTEGER NOT NULL, revoked_at INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS testers (id TEXT PRIMARY KEY, adm TEXT NOT NULL UNIQUE, link_id TEXT NOT NULL, made_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ended_at INTEGER)");
    // After an upgrade nothing else may set an alarm for endings an older version already finished.
    if (one(this.sql, "SELECT 1 AS x FROM endings WHERE told = 1") !== undefined) void this.store.setAlarm(Date.now() + 1000);
  }

  /** Owner, or one of the owner's devices (`maker`): one new single-use pass. Only its hash is kept. */
  mint(passHash: string, expiresAt: number, now: number, maker = "", unapproved = false): Outcome<null> {
    return attempt(() => {
      this.mintNow(passHash, expiresAt, now);
      if (unapproved) run(this.sql, "INSERT OR IGNORE INTO unapproved_passes (hash) VALUES (?)", passHash);
      if (maker !== "") run(this.sql, "INSERT OR IGNORE INTO pass_makers (hash, device_id) VALUES (?, ?)", passHash, maker);
      return null;
    });
  }

  private mintNow(passHash: string, expiresAt: number, now: number): void {
    this.sql.exec("DELETE FROM passes WHERE expires_at + ? < ? AND adm IS NULL", DAY, now);
    run(this.sql, "DELETE FROM pass_makers WHERE hash NOT IN (SELECT hash FROM passes WHERE adm IS NULL)");
    run(this.sql, "DELETE FROM unapproved_passes WHERE hash NOT IN (SELECT hash FROM passes WHERE adm IS NULL)");
    const open = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM passes WHERE adm IS NULL AND expires_at >= ?", now)?.n ?? 0;
    if (open >= GUEST_LIMITS.maxOpenPasses) throw new HomeError("quota");
    if (expiresAt <= now) throw new HomeError("expired");
    run(this.sql, "INSERT OR IGNORE INTO passes (hash, expires_at, minted_at) VALUES (?, ?, ?)", passHash, Math.min(expiresAt, now + GUEST_LIMITS.maxPassSeconds), now);
  }

  /** A guest redeems a pass with the hash of an admission secret it made itself. A repeat with the same hash answers the same guest. */
  async redeem(passHash: string, admHash: string, now: number): Promise<Outcome<RedeemResult>> {
    const out = attempt(() => this.redeemNow(passHash, admHash, now));
    if (out.ok) await this.schedule(now, false); // the grant's end has to be announced to its queues (R-266)
    return out;
  }

  private redeemNow(passHash: string, admHash: string, now: number): RedeemResult {
    const pass = one<{ expires_at: number; adm: string | null; guest_id: string | null }>(this.sql, "SELECT expires_at, adm, guest_id FROM passes WHERE hash = ?", passHash);
    if (pass === undefined) throw new HomeError("unauthorized");
    if (pass.adm !== null) {
      if (pass.adm === admHash && pass.guest_id !== null) {
        const g = one<{ expires_at: number }>(this.sql, "SELECT expires_at FROM guests WHERE id = ?", pass.guest_id);
        if (g !== undefined) return { guest_id: pass.guest_id, expires_at: g.expires_at };
      }
      throw new HomeError("spent_token");
    }
    if (pass.expires_at < now) throw new HomeError("expired");
    const day = Math.floor(now / DAY);
    const today = one<{ redeemed: number }>(this.sql, "SELECT redeemed FROM days WHERE day = ?", day)?.redeemed ?? 0;
    const live = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM guests WHERE removed_at IS NULL AND expires_at >= ? AND id NOT IN (SELECT guest_id FROM unapproved WHERE keep_by < ?)", now, now)?.n ?? 0;
    if (today >= GUEST_LIMITS.passesPerDay || live >= GUEST_LIMITS.maxGuests) throw new HomeError("quota");
    const id = hex(16);
    const expiresAt = now + GUEST_LIMITS.grantSeconds;
    run(this.sql, "INSERT INTO guests (id, adm, redeemed_at, expires_at) VALUES (?, ?, ?, ?)", id, admHash, now, expiresAt);
    run(this.sql, "UPDATE passes SET adm = ?, guest_id = ? WHERE hash = ?", admHash, id, passHash);
    if (one(this.sql, "SELECT 1 AS x FROM unapproved_passes WHERE hash = ?", passHash) !== undefined) run(this.sql, "INSERT INTO unapproved (guest_id, keep_by) VALUES (?, ?)", id, now + GUEST_LIMITS.unapprovedSeconds);
    run(this.sql, "INSERT INTO days (day, redeemed) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET redeemed = redeemed + 1", day);
    run(this.sql, "DELETE FROM days WHERE day < ?", day - 2);
    return { guest_id: id, expires_at: expiresAt };
  }

  list(now: number): GuestRow[] {
    return all<{ id: string; redeemed_at: number; expires_at: number; removed_at: number | null }>(this.sql, "SELECT id, redeemed_at, expires_at, removed_at FROM guests ORDER BY redeemed_at DESC LIMIT 64")
      .map((g) => ({ guest_id: g.id, redeemed_at: g.redeemed_at, expires_at: g.expires_at, state: g.removed_at !== null ? "removed" : g.expires_at < now || this.lapsed(g.id, now) ? "expired" : "live" }));
  }

  private lapsed(guestId: string, now: number): boolean {
    return one(this.sql, "SELECT 1 AS x FROM unapproved WHERE guest_id = ? AND keep_by < ?", guestId, now) !== undefined;
  }

  /**
   * The owner let the person behind this place into a group (`keep`), or turned their request down (ADR-0453). Turning down only ends
   * a place nobody has approved yet, and closes nothing: the person is not told, and someone else's yes later still brings it back.
   */
  async settle(guestId: string, keep: boolean, now: number): Promise<void> {
    if (keep) { run(this.sql, "DELETE FROM unapproved WHERE guest_id = ?", guestId); return; }
    run(this.sql, "UPDATE unapproved SET keep_by = MIN(keep_by, ?) WHERE guest_id = ?", now - 1, guestId);
    if (this.lapsed(guestId, now)) await this.dropPush(guestId);
  }

  /** The live guest this admission secret's hash belongs to: it may register push for its own mailboxes until `expires_at`. */
  guestOf(admHash: string, now: number): RedeemResult | false {
    const id = one<{ id: string }>(this.sql, "SELECT id FROM guests WHERE adm = ?", admHash)?.id;
    const until = id === undefined ? 0 : this.liveUntil(id, now);
    return id === undefined || until === 0 ? false : { guest_id: id, expires_at: until };
  }

  /** When this guest's place ends, or 0 if it is not live now (removed, left, run out, turned down or unapproved too long). */
  liveUntil(guestId: string, now: number): number {
    const g = one<{ expires_at: number; removed_at: number | null }>(this.sql, "SELECT expires_at, removed_at FROM guests WHERE id = ?", guestId);
    return g === undefined || g.removed_at !== null || g.expires_at <= now || this.lapsed(guestId, now) ? 0 : g.expires_at;
  }

  /**
   * A guest's push registrations end with its place, not with the 30-day floor its mailboxes keep. A failure holds nothing up: the hub asks
   * whether the place is live before each send, and no registration outlasts the grant.
   */
  private async dropPush(guestId: string): Promise<void> {
    const { PUSH } = this.env;
    try { if (PUSH !== undefined) await PUSH.get(PUSH.idFromName("hub")).dropGuest(guestId); } catch { /* see above */ }
  }

  /** The owner removes a guest. Nothing the guest already holds is closed: deposits and drains continue for the 30-day floor (R-266). */
  async remove(guestId: string, now: number): Promise<void> {
    run(this.sql, "UPDATE guests SET removed_at = ? WHERE id = ? AND removed_at IS NULL", now, guestId);
    if (one(this.sql, "SELECT 1 AS x FROM guests WHERE id = ?", guestId) !== undefined) this.ended(guestId, now, false);
    await this.tell(now);
  }

  /**
   * The guest leaves with its own secret. `moved`: it finished setting up elsewhere and its new route is already published to its contacts
   * (ADR-0354 decision 8), so its queues answer deposits with a typed `moved` from now on. A guest whose place already ended may still say so.
   */
  async release(admHash: string, now: number, moved = false): Promise<void> {
    const g = one<{ id: string }>(this.sql, "SELECT id FROM guests WHERE adm = ?", admHash);
    if (g === undefined) return;
    run(this.sql, "UPDATE guests SET removed_at = ? WHERE id = ? AND removed_at IS NULL", now, g.id);
    this.ended(g.id, now, moved);
    await this.tell(now);
  }

  /** Records that a guest's place ended: the earliest end counts, and `moved` only ever turns on. Either change has to be told again. */
  private ended(guestId: string, at: number, moved: boolean): void {
    run(this.sql, `INSERT INTO endings (guest_id, ended_at, moved, told) VALUES (?, ?, ?, 0) ON CONFLICT(guest_id) DO UPDATE SET
      told = CASE WHEN excluded.ended_at < endings.ended_at OR excluded.moved > endings.moved THEN 0 ELSE endings.told END,
      ended_at = MIN(endings.ended_at, excluded.ended_at), moved = MAX(endings.moved, excluded.moved)`, guestId, at, moved ? 1 : 0);
  }

  /**
   * Tells everything made by every guest whose place ended (and that has not been told) when it closes, and its queues whether the guest
   * moved. Grants that ran out are noticed here too. What cannot be reached now is tried again by the alarm, so the floor never depends on one call.
   */
  private async tell(now: number): Promise<void> {
    for (const g of all<{ id: string; expires_at: number }>(this.sql, "SELECT id, expires_at FROM (SELECT id, expires_at FROM guests UNION ALL SELECT id, expires_at FROM testers) WHERE expires_at <= ? AND id NOT IN (SELECT guest_id FROM endings)", now)) this.ended(g.id, g.expires_at, false);
    let failed = false;
    for (const e of all<Ending>(this.sql, "SELECT guest_id, ended_at, moved FROM endings WHERE told < 2 LIMIT 16")) {
      try {
        if (one(this.sql, "SELECT 1 AS x FROM devices WHERE id = ?", e.guest_id) !== undefined) {
          // A device may have made many; each is forgotten once told, so a retry goes on instead of starting over.
          for (const r of all<{ key: string }>(this.sql, "SELECT key FROM resources WHERE guest_id = ? LIMIT ?", e.guest_id, TELL_BATCH)) {
            await this.tellOne(r.key, e);
            run(this.sql, "DELETE FROM resources WHERE guest_id = ? AND key = ?", e.guest_id, r.key);
          }
          if (one(this.sql, "SELECT 1 AS x FROM resources WHERE guest_id = ?", e.guest_id) !== undefined) { failed = true; continue; }
        } else {
          await this.dropPush(e.guest_id);
          for (const r of all<{ key: string }>(this.sql, "SELECT key FROM resources WHERE guest_id = ?", e.guest_id)) await this.tellOne(r.key, e);
        }
        run(this.sql, "UPDATE endings SET told = 2 WHERE guest_id = ? AND ended_at = ? AND moved = ?", e.guest_id, e.ended_at, e.moved);
      } catch { failed = true; }
    }
    await this.schedule(now, failed);
  }

  /** A resource key names its kind: `q:` queue, `k:` key pool, `d:` descriptor, `i:` introduction service. */
  private async tellOne(key: string, e: Ending): Promise<void> {
    const { QUEUES, KEYS, DESCRIPTORS, INTRO } = this.env;
    if (key.startsWith("q:")) await QUEUES.get(QUEUES.idFromName(key)).guestEnded(e.ended_at, e.moved === 1, e.guest_id);
    else if (key.startsWith("k:")) await KEYS.get(KEYS.idFromName(key)).guestEnded(e.ended_at, e.guest_id);
    else if (key.startsWith("d:")) await DESCRIPTORS.get(DESCRIPTORS.idFromName(key)).guestEnded(e.ended_at, e.guest_id);
    else if (key.startsWith("i:")) await INTRO.get(INTRO.idFromName(key)).guestEnded(e.ended_at, e.guest_id);
  }

  /** The next moment something has to be told: a grant running out, or a retry of something that could not be reached. */
  private async schedule(now: number, retry: boolean): Promise<void> {
    const waiting = one(this.sql, "SELECT 1 AS x FROM endings WHERE told < 2") !== undefined;
    const next = one<{ t: number | null }>(this.sql, "SELECT MIN(expires_at) AS t FROM (SELECT id, expires_at FROM guests UNION ALL SELECT id, expires_at FROM testers) WHERE expires_at > ? AND id NOT IN (SELECT guest_id FROM endings)", now)?.t ?? undefined;
    const due = retry || waiting ? now + 60 : next;
    if (due === undefined) { await this.ctx.storage.deleteAlarm(); return; }
    await this.store.setAlarm(due * 1000 + 1000);
  }

  override async alarm(): Promise<void> {
    await this.tell(Math.floor(Date.now() / 1000));
  }

  // ------------------------------------------------------------------------------------------------ the owner's devices (ADR-0377)

  /** The holder of the main secret admits one linked device by the hash of a secret that device made. A repeat is answered alike; an ended one stays ended. */
  admitDevice(admHash: string, now: number): Outcome<null> {
    return attempt(() => {
      run(this.sql, "DELETE FROM endings WHERE told = 2 AND guest_id IN (SELECT id FROM devices WHERE removed_at < ?)", now - ENDED_DEVICE_SECONDS);
      run(this.sql, "DELETE FROM devices WHERE removed_at < ? AND id NOT IN (SELECT guest_id FROM endings)", now - ENDED_DEVICE_SECONDS);
      const known = one<{ removed_at: number | null }>(this.sql, "SELECT removed_at FROM devices WHERE adm = ?", admHash);
      if (known !== undefined) {
        if (known.removed_at !== null) throw new HomeError("revoked");
        return null;
      }
      const live = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM devices WHERE removed_at IS NULL")?.n ?? 0;
      if (live >= MAX_DEVICE_ADMISSIONS) throw new HomeError("quota");
      run(this.sql, "INSERT INTO devices (adm, id, admitted_at) VALUES (?, ?, ?)", admHash, hex(16), now);
      return null;
    });
  }

  devices(): DeviceRow[] {
    return all<{ adm: string; admitted_at: number; removed_at: number | null }>(this.sql, "SELECT adm, admitted_at, removed_at FROM devices ORDER BY admitted_at DESC LIMIT 64")
      .map((d) => ({ admission_hash: d.adm, admitted_at: d.admitted_at, state: d.removed_at === null ? "live" : "removed" }));
  }

  /** Ends a device's admission: nothing new from now on, its unused passes are void, its queues take no more deposits and close after the 30-day floor. Unknown or already ended: nothing to do. */
  async removeDevice(admHash: string, now: number): Promise<void> {
    const d = one<{ id: string; removed_at: number | null }>(this.sql, "SELECT id, removed_at FROM devices WHERE adm = ?", admHash);
    if (d === undefined) return;
    if (d.removed_at === null) {
      run(this.sql, "UPDATE devices SET removed_at = ? WHERE adm = ?", now, admHash);
      run(this.sql, "DELETE FROM passes WHERE adm IS NULL AND hash IN (SELECT hash FROM pass_makers WHERE device_id = ?)", d.id);
      run(this.sql, "DELETE FROM pass_makers WHERE device_id = ?", d.id);
      this.ended(d.id, now, true);
    }
    await this.tell(now);
  }

  /** The id of the live device this secret's hash belongs to. */
  deviceOf(admHash: string): string | false {
    return one<{ id: string }>(this.sql, "SELECT id FROM devices WHERE adm = ? AND removed_at IS NULL", admHash)?.id ?? false;
  }

  // ------------------------------------------------------------------------------------------------ review links and testers (ADR-0461)

  /** The owner makes a link. Only the hash of its token is kept. */
  makeLink(tokenHash: string, label: string, expiresAt: number | null, limit: number, now: number): Outcome<{ id: string }> {
    return attempt(() => {
      if (expiresAt !== null && expiresAt <= now) throw new HomeError("expired");
      // Revoked and long-expired links are forgotten once nothing they made is left to close.
      run(this.sql, "DELETE FROM review_links WHERE COALESCE(revoked_at, expires_at) < ? AND id NOT IN (SELECT link_id FROM testers)", now - GUEST_LIMITS.closureFloorSeconds);
      if ((one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM review_links WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)", now)?.n ?? 0) >= TESTER_LIMITS.maxLinks) throw new HomeError("quota");
      const id = hex(16);
      run(this.sql, "INSERT INTO review_links (id, hash, label, created_at, expires_at, max_live) VALUES (?, ?, ?, ?, ?, ?)", id, tokenHash, label, now, expiresAt, limit);
      return { id };
    });
  }

  links(now: number): ReviewLinkRow[] {
    return all<{ id: string; label: string; created_at: number; expires_at: number | null; max_live: number; revoked_at: number | null; live: number }>(this.sql,
      "SELECT l.id, l.label, l.created_at, l.expires_at, l.max_live, l.revoked_at, (SELECT COUNT(*) FROM testers t WHERE t.link_id = l.id AND t.ended_at IS NULL AND t.expires_at > ?) AS live FROM review_links l ORDER BY l.created_at DESC LIMIT 64", now)
      .map((l) => ({ id: l.id, label: l.label, created_at: l.created_at, expires_at: l.expires_at, limit: l.max_live, live: l.live, state: l.revoked_at !== null ? "revoked" : l.expires_at !== null && l.expires_at <= now ? "expired" : "live" }));
  }

  /**
   * Revoking a link: no new accounts, and every account it made ends at once (creates nothing more). Their mailboxes close after the
   * same 30-day floor as a guest's (R-266): the floor is not skipped for testers.
   */
  async revokeLink(id: string, now: number): Promise<void> {
    run(this.sql, "UPDATE review_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", now, id);
    for (const t of all<{ id: string }>(this.sql, "SELECT id FROM testers WHERE link_id = ? AND ended_at IS NULL", id)) this.endTester(t.id, now);
    await this.tell(now);
  }

  private endTester(id: string, now: number): void {
    run(this.sql, "UPDATE testers SET ended_at = ? WHERE id = ? AND ended_at IS NULL", now, id);
    this.ended(id, now, false);
  }

  /** One tester account from a link's token. A repeat with the same hash answers the same account; at the link's limit the oldest ends. */
  async redeemReview(tokenHash: string, admHash: string, now: number): Promise<Outcome<TesterResult>> {
    const out = attempt(() => this.redeemReviewNow(tokenHash, admHash, now));
    if (out.ok) await this.tell(now); // ends what was dropped and sets the alarm for this account's end
    return out;
  }

  private redeemReviewNow(tokenHash: string, admHash: string, now: number): TesterResult {
    const link = one<{ id: string; expires_at: number | null; max_live: number; revoked_at: number | null }>(this.sql, "SELECT id, expires_at, max_live, revoked_at FROM review_links WHERE hash = ?", tokenHash);
    if (link === undefined) throw new HomeError("unauthorized");
    if (link.revoked_at !== null) throw new HomeError("revoked");
    if (link.expires_at !== null && link.expires_at <= now) throw new HomeError("expired");
    const known = one<{ id: string; link_id: string; expires_at: number; ended_at: number | null }>(this.sql, "SELECT id, link_id, expires_at, ended_at FROM testers WHERE adm = ?", admHash);
    if (known !== undefined) {
      if (known.link_id !== link.id || known.ended_at !== null || known.expires_at <= now) throw new HomeError("revoked");
      return { tester_id: known.id, expires_at: known.expires_at };
    }
    // Long-closed accounts are forgotten.
    run(this.sql, "DELETE FROM resources WHERE guest_id IN (SELECT id FROM testers WHERE COALESCE(ended_at, expires_at) < ?)", now - ENDED_DEVICE_SECONDS);
    run(this.sql, "DELETE FROM endings WHERE told = 2 AND guest_id IN (SELECT id FROM testers WHERE COALESCE(ended_at, expires_at) < ?)", now - ENDED_DEVICE_SECONDS);
    run(this.sql, "DELETE FROM testers WHERE COALESCE(ended_at, expires_at) < ? AND id NOT IN (SELECT guest_id FROM endings)", now - ENDED_DEVICE_SECONDS);
    const live = all<{ id: string }>(this.sql, "SELECT id FROM testers WHERE link_id = ? AND ended_at IS NULL AND expires_at > ? ORDER BY made_at, rowid", link.id, now);
    for (const t of live.slice(0, Math.max(0, live.length - link.max_live + 1))) this.endTester(t.id, now);
    const id = hex(16);
    const own = now + testerSeconds(this.env);
    const expiresAt = link.expires_at === null ? own : Math.min(own, link.expires_at);
    run(this.sql, "INSERT INTO testers (id, adm, link_id, made_at, expires_at) VALUES (?, ?, ?, ?, ?)", id, admHash, link.id, now, expiresAt);
    return { tester_id: id, expires_at: expiresAt };
  }

  /** The id of the live tester account this secret's hash belongs to. */
  testerOf(admHash: string, now: number): string | false {
    return one<{ id: string }>(this.sql, "SELECT id FROM testers WHERE adm = ? AND ended_at IS NULL AND expires_at > ?", admHash, now)?.id ?? false;
  }

  /** What a tester account is told about itself, so the app can say it ended. Undefined: not a tester's secret. */
  testerState(admHash: string, now: number): { state: "live" | "ended"; expires_at: number } | undefined {
    const t = one<{ expires_at: number; ended_at: number | null }>(this.sql, "SELECT expires_at, ended_at FROM testers WHERE adm = ?", admHash);
    return t === undefined ? undefined : { state: t.ended_at === null && t.expires_at > now ? "live" : "ended", expires_at: t.expires_at };
  }

  /**
   * May this admission secret create this resource, as one of the owner's devices (the owner's ordinary limits), as a tester where
   * `testers` (a guest's small limits), or where `guests`, as a guest?
   */
  admit(admHash: string, key: string, now: number, guests = true, testers = false): Admitted | false {
    const device = this.deviceOf(admHash);
    if (device !== false) {
      run(this.sql, "INSERT OR IGNORE INTO resources (guest_id, key) VALUES (?, ?)", device, key);
      return { id: device, guest: false };
    }
    const tester = testers ? this.testerOf(admHash, now) : false;
    if (tester !== false) return this.count(tester, key, TESTER_LIMITS.resources) ? { id: tester, guest: true } : false;
    const id = guests ? this.admitGuest(admHash, key, now) : false;
    return id === false ? false : { id, guest: true };
  }

  /** Answers the guest's id if it may. A new resource counts against the guest's budget; the same one again is free. */
  private admitGuest(admHash: string, key: string, now: number): string | false {
    const g = one<{ id: string; expires_at: number; removed_at: number | null }>(this.sql, "SELECT id, expires_at, removed_at FROM guests WHERE adm = ?", admHash);
    if (g === undefined || g.removed_at !== null || g.expires_at < now || this.lapsed(g.id, now)) return false;
    return this.count(g.id, key, GUEST_LIMITS.resources) ? g.id : false;
  }

  /** Counts a new resource against a budget; the same one again is free. */
  private count(id: string, key: string, budget: number): boolean {
    if (one(this.sql, "SELECT 1 AS x FROM resources WHERE guest_id = ? AND key = ?", id, key) !== undefined) return true;
    if ((one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM resources WHERE guest_id = ?", id)?.n ?? 0) >= budget) return false;
    run(this.sql, "INSERT INTO resources (guest_id, key) VALUES (?, ?)", id, key);
    return true;
  }
}
