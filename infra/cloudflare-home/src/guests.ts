// SPDX-License-Identifier: AGPL-3.0-or-later
// Guest passes and hosted guests (om.sponsorship.v1, ADR-0354, home-api.md section 3.4). One SQLite Durable Object for the whole Home.
// It holds hashes and counters only: the hash of each pass, the hash of each guest's admission secret, the day's redemption count and, per
// guest, which resources the guest has made. It never learns an account, a device or a name.
import { DurableObject } from "cloudflare:workers";
import { HomeError, type HomeErrorName } from "@om/home-wire";
import type { Env } from "./env";
import { GUEST_LIMITS } from "./limits";
import { all, one, run } from "./sql";

const DAY = 86_400;

export interface GuestRow { readonly guest_id: string; readonly redeemed_at: number; readonly expires_at: number; readonly state: "live" | "removed" | "expired" }
/** A refusal crosses the Durable Object boundary as data: a thrown HomeError would lose its type on the way. */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: HomeErrorName };
const attempt = <T>(f: () => T): Outcome<T> => {
  try { return { ok: true, value: f() }; } catch (e) { if (e instanceof HomeError) return { ok: false, error: e.errorName }; throw e; }
};

export interface RedeemResult { readonly guest_id: string; readonly expires_at: number }

const hex = (n: number): string => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

export class GuestRegistry extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS passes (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, minted_at INTEGER NOT NULL, adm TEXT, guest_id TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, adm TEXT NOT NULL UNIQUE, redeemed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, removed_at INTEGER)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS resources (guest_id TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (guest_id, key))");
    this.sql.exec("CREATE TABLE IF NOT EXISTS days (day INTEGER PRIMARY KEY, redeemed INTEGER NOT NULL)");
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
  redeem(passHash: string, admHash: string, now: number): Outcome<RedeemResult> {
    return attempt(() => this.redeemNow(passHash, admHash, now));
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

  /** The owner removes a guest (or the guest leaves). Nothing the guest already holds is closed: deposits and drains continue (R-266). */
  remove(guestId: string, now: number): void {
    run(this.sql, "UPDATE guests SET removed_at = ? WHERE id = ? AND removed_at IS NULL", now, guestId);
  }

  removeByAdmission(admHash: string, now: number): void {
    run(this.sql, "UPDATE guests SET removed_at = ? WHERE adm = ? AND removed_at IS NULL", now, admHash);
  }

  /** May this admission secret create this resource? Counts a new resource against the guest's budget; the same resource again is free. */
  admit(admHash: string, key: string, now: number): boolean {
    const g = one<{ id: string; expires_at: number; removed_at: number | null }>(this.sql, "SELECT id, expires_at, removed_at FROM guests WHERE adm = ?", admHash);
    if (g === undefined || g.removed_at !== null || g.expires_at < now) return false;
    if (one(this.sql, "SELECT 1 AS x FROM resources WHERE guest_id = ? AND key = ?", g.id, key) !== undefined) return true;
    const n = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM resources WHERE guest_id = ?", g.id)?.n ?? 0;
    if (n >= GUEST_LIMITS.resources) return false;
    run(this.sql, "INSERT INTO resources (guest_id, key) VALUES (?, ?)", g.id, key);
    return true;
  }
}
