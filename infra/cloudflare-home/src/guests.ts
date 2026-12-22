// SPDX-License-Identifier: AGPL-3.0-or-later
// Guest passes and hosted guests (om.sponsorship.v1, ADR-0354, home-api.md section 3.4). One SQLite Durable Object for the whole Home.
// It holds hashes and counters only: the hash of each pass, the hash of each guest's admission secret, the day's redemption count and, per
// guest, which resources the guest has made. It never learns an account, a device or a name.
import { DurableObject } from "cloudflare:workers";
import { HomeError, type HomeErrorName } from "@om/home-wire";
import type { Env } from "./env";
import { GUEST_LIMITS } from "./limits";
import { all, one, run, metered, type Metered } from "./sql";

const DAY = 86_400;

export interface GuestRow { readonly guest_id: string; readonly redeemed_at: number; readonly expires_at: number; readonly state: "live" | "removed" | "expired" }
/** A refusal crosses the Durable Object boundary as data: a thrown HomeError would lose its type on the way. */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: HomeErrorName };
const attempt = <T>(f: () => T): Outcome<T> => {
  try { return { ok: true, value: f() }; } catch (e) { if (e instanceof HomeError) return { ok: false, error: e.errorName }; throw e; }
};

interface Ending { readonly guest_id: string; readonly ended_at: number; readonly moved: number }

export interface RedeemResult { readonly guest_id: string; readonly expires_at: number }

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
    // After an upgrade nothing else may set an alarm for endings an older version already finished.
    if (one(this.sql, "SELECT 1 AS x FROM endings WHERE told = 1") !== undefined) void this.store.setAlarm(Date.now() + 1000);
  }

  /** Owner: one new single-use pass. Only its hash is kept. */
  mint(passHash: string, expiresAt: number, now: number): Outcome<null> {
    return attempt(() => { this.mintNow(passHash, expiresAt, now); return null; });
  }

  private mintNow(passHash: string, expiresAt: number, now: number): void {
    this.sql.exec("DELETE FROM passes WHERE expires_at + ? < ? AND adm IS NULL", DAY, now);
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
    const live = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM guests WHERE removed_at IS NULL AND expires_at >= ?", now)?.n ?? 0;
    if (today >= GUEST_LIMITS.passesPerDay || live >= GUEST_LIMITS.maxGuests) throw new HomeError("quota");
    const id = hex(16);
    const expiresAt = now + GUEST_LIMITS.grantSeconds;
    run(this.sql, "INSERT INTO guests (id, adm, redeemed_at, expires_at) VALUES (?, ?, ?, ?)", id, admHash, now, expiresAt);
    run(this.sql, "UPDATE passes SET adm = ?, guest_id = ? WHERE hash = ?", admHash, id, passHash);
    run(this.sql, "INSERT INTO days (day, redeemed) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET redeemed = redeemed + 1", day);
    run(this.sql, "DELETE FROM days WHERE day < ?", day - 2);
    return { guest_id: id, expires_at: expiresAt };
  }

  list(now: number): GuestRow[] {
    return all<{ id: string; redeemed_at: number; expires_at: number; removed_at: number | null }>(this.sql, "SELECT id, redeemed_at, expires_at, removed_at FROM guests ORDER BY redeemed_at DESC LIMIT 64")
      .map((g) => ({ guest_id: g.id, redeemed_at: g.redeemed_at, expires_at: g.expires_at, state: g.removed_at !== null ? "removed" : g.expires_at < now ? "expired" : "live" }));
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
    for (const g of all<{ id: string; expires_at: number }>(this.sql, "SELECT id, expires_at FROM guests WHERE expires_at <= ? AND id NOT IN (SELECT guest_id FROM endings)", now)) this.ended(g.id, g.expires_at, false);
    let failed = false;
    for (const e of all<Ending>(this.sql, "SELECT guest_id, ended_at, moved FROM endings WHERE told < 2 LIMIT 16")) {
      try {
        for (const r of all<{ key: string }>(this.sql, "SELECT key FROM resources WHERE guest_id = ?", e.guest_id)) await this.tellOne(r.key, e);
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
    const next = one<{ t: number | null }>(this.sql, "SELECT MIN(expires_at) AS t FROM guests WHERE expires_at > ? AND id NOT IN (SELECT guest_id FROM endings)", now)?.t ?? undefined;
    const due = retry || waiting ? now + 60 : next;
    if (due === undefined) { await this.ctx.storage.deleteAlarm(); return; }
    await this.store.setAlarm(due * 1000 + 1000);
  }

  override async alarm(): Promise<void> {
    await this.tell(Math.floor(Date.now() / 1000));
  }

  /** May this admission secret create this resource? Answers the guest's id if so. A new resource counts against the guest's budget; the same one again is free. */
  admit(admHash: string, key: string, now: number): string | false {
    const g = one<{ id: string; expires_at: number; removed_at: number | null }>(this.sql, "SELECT id, expires_at, removed_at FROM guests WHERE adm = ?", admHash);
    if (g === undefined || g.removed_at !== null || g.expires_at < now) return false;
    if (one(this.sql, "SELECT 1 AS x FROM resources WHERE guest_id = ? AND key = ?", g.id, key) !== undefined) return g.id;
    const n = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM resources WHERE guest_id = ?", g.id)?.n ?? 0;
    if (n >= GUEST_LIMITS.resources) return false;
    run(this.sql, "INSERT INTO resources (guest_id, key) VALUES (?, ?)", g.id, key);
    return g.id;
  }
}
