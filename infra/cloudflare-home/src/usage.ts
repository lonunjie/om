// SPDX-License-Identifier: AGPL-3.0-or-later
// The Home's own usage counter (personal profile, OM_PROFILE=personal). One SQLite Durable Object counts what the Worker serves
// per UTC day, so the figure is the Home's accounting and needs no Cloudflare analytics token (which the Home must not hold).
// What is counted: every request the Worker front door receives (shed ones too) is one Worker request; the Durable Object
// calls made for it are counted too (the meter's own call, plus the one routed call; the usage read adds its admin check).
// A key fetch is the one request that fans out: the front door counts it as one Worker request and the meter's own call, and the
// per-device Durable Object calls it then really makes are charged after the fact (`charge`, plus the charge call itself), so a
// 64-device fetch is not metered as a 1-device one and a fetch that fails on its first device is charged for that one call only.
// A charge that cannot be recorded is dropped (fail open, like `unknown`): the free plan's own hard stop is the backstop.
// Public GET /healthz and OPTIONS preflights are counted on purpose: the plan bills them, and the meter reports the plan's own accounting (operator ruling 2026-11-18, Q-R2-1). Probing to push a Home to soft is a separate concern for a separate rate limit.
// Not counted: WebSocket messages after the upgrade. (Decision D3 of the limits report charged a fixed two calls per request and
// so undercounted batched key fetches; superseded by the above, see the limits report.)
import { mediaBudgetWith, parseMediaSettings, type MediaSettings, type MediaSettingsState } from "@om/home-wire";
import { DurableObject } from "cloudflare:workers";
import type { UsageMetric, UsageStateName } from "@om/home-wire";
import type { Env } from "./env";
import { DAY, LIMITS, USAGE_CONFIG, profileOf } from "./limits";
import { all, one, run } from "./sql";
import type { UsageEntry, UsageSnapshot } from "./usage-batch";
import { nowSeconds } from "./util";

export type { UsageSnapshot } from "./usage-batch";

/** True when the deployment names at least one owner admission hash (the same reading as `admissionHashes` in capabilities.ts). */
const hasOwner = (env: Env): boolean => (env.OM_ADMISSION ?? "").split(",").some((h) => /^[0-9a-f]{64}$/.test(h.trim().toLowerCase()));

/**
 * The counter runs where the meter is bound, the owner did not switch it off (`OM_USAGE=0`), and the Home is a personal one: the personal
 * profile, or a Beacon with owner admission (what the sign-in setup and the template deploy, ADR-0356). An open shared Home is not counted.
 */
export const usageOn = (env: Env): boolean => env.USAGE !== undefined && env.OM_USAGE !== "0" && (profileOf(env) === "personal" || hasOwner(env));

const ceilingOf = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return raw !== undefined && Number.isSafeInteger(n) && n > 0 ? n : fallback;
};

export const ceilings = (env: Env): Ceilings => ({
  worker: ceilingOf(env.OM_USAGE_CEILING_WORKER, USAGE_CONFIG.workerRequestsPerDay),
  durable: ceilingOf(env.OM_USAGE_CEILING_DO, USAGE_CONFIG.durableObjectRequestsPerDay),
});

type Ceilings = { readonly worker: number; readonly durable: number };

/** The worse metric's share of its ceiling. */
const ratioOf = (s: UsageSnapshot, c: Ceilings): number => Math.max(s.worker / c.worker, s.durable / c.durable);

/** The worst of the two metrics decides. */
export function classify(s: UsageSnapshot, c: Ceilings): Exclude<UsageStateName, "unknown"> {
  const ratio = ratioOf(s, c);
  return ratio >= USAGE_CONFIG.hardRatio ? "hard" : ratio >= USAGE_CONFIG.softRatio ? "soft" : "healthy";
}

/**
 * How much the Beacon holds back today (ADR-0356 as amended): 0 nothing; 1 (from 80%, `soft`) extras; 2 (from 90%) also photo and file
 * uploads and new queues that are not a guest's; 3 (from 97%, `hard`) also new incoming messages, introduction requests and every new
 * queue. The owner's own drains, acks and reads are never held: the last 3% is kept for them.
 */
export type ShedLevel = 0 | 1 | 2 | 3;
export function shedLevel(s: UsageSnapshot, c: Ceilings): ShedLevel {
  const ratio = ratioOf(s, c);
  return ratio >= USAGE_CONFIG.hardRatio ? 3 : ratio >= USAGE_CONFIG.uploadRatio ? 2 : ratio >= USAGE_CONFIG.softRatio ? 1 : 0;
}

/** The wire form read by `parseUsageState` (snake_case JSON). */
export function usageDocument(env: Env, s: UsageSnapshot | undefined): Record<string, unknown> {
  const profile = profileOf(env);
  if (s === undefined) return { state: "unknown", profile };
  const c = ceilings(env);
  const metrics: UsageMetric[] = [
    { name: "worker_requests", used: s.worker, ceiling: c.worker },
    { name: "durable_object_requests", used: s.durable, ceiling: c.durable },
  ];
  return { state: classify(s, c), billable_overage: "never", budget_remaining: 0, window_starts_at: s.day * DAY, resets_at: (s.day + 1) * DAY, metrics, profile };
}

/** Recent media lease attempts the Home keeps, so an exact retry finds its reservation without the budget gate (ADR-0228 s4). */
export const LEASE_TABLE_MAX = 64;
export const LEASE_TABLE_SECONDS = 600;
export type LeaseOutcome = "pending" | "issued" | "quota" | "expired";
export interface LeaseRecord { readonly outcome: LeaseOutcome; readonly expires_at: number }

/**
 * The one object that counts. Named "meter" by the Worker; it holds counts and, for exact media-lease retries, a bounded table of random
 * attempt identifiers with their determined outcome, plus the Cloudflare TURN credential issued for a reserved attempt until its 10-minute
 * window passes (never a call or account identifier). It also holds the owner's media setting. It learns nothing about who asked.
 */
export class UsageMeter extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS usage_day (day INTEGER PRIMARY KEY, worker INTEGER NOT NULL, durable INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS media_month (month INTEGER PRIMARY KEY, bytes INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS media_lease (id TEXT PRIMARY KEY, outcome TEXT NOT NULL, expires_at INTEGER NOT NULL, at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS media_turn_charge (id TEXT PRIMARY KEY, at INTEGER NOT NULL, lease TEXT)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS media_setting (k INTEGER PRIMARY KEY CHECK (k = 0), choice TEXT NOT NULL, limit_usd INTEGER NOT NULL)");
  }

  /** The owner's choice past the free allowance (ADR-0304 rule 4); `end` until the owner changes it. */
  mediaSettings(): MediaSettings {
    const row = one<{ choice: string; limit_usd: number }>(this.sql, "SELECT choice, limit_usd FROM media_setting WHERE k = 0");
    return parseMediaSettings(row === undefined ? { past_allowance: "end" } : row.choice === "pay" ? { past_allowance: "pay", monthly_limit_usd: row.limit_usd } : { past_allowance: "end" })
      ?? { pastAllowance: "end", monthlyLimitUsd: 0 };
  }

  setMediaSettings(s: MediaSettings): void {
    run(this.sql, "INSERT INTO media_setting (k, choice, limit_usd) VALUES (0, ?, ?) ON CONFLICT(k) DO UPDATE SET choice = excluded.choice, limit_usd = excluded.limit_usd", s.pastAllowance, s.monthlyLimitUsd);
  }

  /** The setting with this month's charge and budget, for the owner's settings page. */
  mediaState(baseBytes: number): MediaSettingsState {
    const s = this.mediaSettings();
    const d = new Date(nowSeconds() * 1000);
    return { ...s, usedBytes: this.mediaUsed(), budgetBytes: mediaBudgetWith(baseBytes, s), resetsAt: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000 };
  }

  /**
   * Reserves one Cloudflare TURN lease against the media budget (ADR-0304 rule 6), once per request id. A retry finds its
   * reservation, is not charged again, and gets the lease already issued for it (ADR-0228 s4). Rows, and the short-lived
   * credential kept for that retry, go once the lease table's window has passed. Returns whether the lease may be issued.
   */
  turnCharge(id: string, bytes: number, budgetBytes: number): { readonly ok: boolean; readonly lease?: string } {
    const now = nowSeconds();
    run(this.sql, "DELETE FROM media_turn_charge WHERE at + ? < ?", LEASE_TABLE_SECONDS + LIMITS.skewSeconds, now);
    const row = one<{ lease: string | null }>(this.sql, "SELECT lease FROM media_turn_charge WHERE id = ?", id);
    if (row !== undefined) return row.lease === null ? { ok: true } : { ok: true, lease: row.lease };
    if (!this.mediaCharge(bytes, budgetBytes)) return { ok: false };
    run(this.sql, "INSERT INTO media_turn_charge (id, at, lease) VALUES (?, ?, NULL)", id, now);
    return { ok: true };
  }

  /** Keeps the lease issued for a reserved request id, for its exact retry. */
  turnKeep(id: string, lease: string): void {
    run(this.sql, "UPDATE media_turn_charge SET lease = ? WHERE id = ?", lease, id);
  }

  /** The recorded outcome of an attempt seen within the last 600 seconds plus the envelope skew, or null. Reads no budget. */
  leaseSeen(id: string): LeaseRecord | null {
    const row = one<{ outcome: LeaseOutcome; expires_at: number }>(this.sql, "SELECT outcome, expires_at FROM media_lease WHERE id = ? AND at + ? >= ?", id, LEASE_TABLE_SECONDS + LIMITS.skewSeconds, nowSeconds());
    return row === undefined ? null : { outcome: row.outcome, expires_at: row.expires_at };
  }

  /** Records or updates an attempt's outcome. The table holds at most 64 entries; the oldest leaves first. */
  leaseNote(id: string, outcome: LeaseOutcome, expiresAt: number): void {
    const now = nowSeconds();
    run(this.sql, "DELETE FROM media_lease WHERE at + ? < ?", LEASE_TABLE_SECONDS + LIMITS.skewSeconds, now);
    run(this.sql, "INSERT INTO media_lease (id, outcome, expires_at, at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET outcome = excluded.outcome, expires_at = excluded.expires_at", id, outcome, expiresAt, now);
    run(this.sql, "DELETE FROM media_lease WHERE id IN (SELECT id FROM media_lease ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)", LEASE_TABLE_MAX);
  }

  private today(): number {
    return Math.floor(nowSeconds() / DAY);
  }

  private snapshot(day: number): UsageSnapshot {
    const r = all<{ worker: number; durable: number }>(this.sql, "SELECT worker, durable FROM usage_day WHERE day = ?", day)[0];
    return { day, worker: r?.worker ?? 0, durable: r?.durable ?? 0 };
  }

  /**
   * Adds a running copy's tally (usage-batch.ts: one entry per UTC day, at most a few) and returns today's count including it. Entries for
   * a day more than a week old, or with counts that are not whole numbers, are ignored.
   */
  noteBatch(entries: readonly UsageEntry[]): UsageSnapshot {
    const day = this.today();
    for (const e of entries.slice(0, 4)) {
      if (!Number.isSafeInteger(e.day) || e.day < day - 7 || e.day > day + 1 || !Number.isSafeInteger(e.worker) || e.worker < 0 || !Number.isSafeInteger(e.durable) || e.durable < 0) continue;
      run(this.sql, "INSERT INTO usage_day (day, worker, durable) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET worker = worker + excluded.worker, durable = durable + excluded.durable", e.day, e.worker, e.durable);
    }
    run(this.sql, "DELETE FROM usage_day WHERE day < ?", day - 7);
    return this.snapshot(day);
  }

  /** Adds Durable Object calls a request made after it was noted (the per-device fan-out of a key fetch). Counts no Worker request. */
  charge(durableCalls: number): void {
    if (!Number.isSafeInteger(durableCalls) || durableCalls <= 0) return;
    const day = this.today();
    run(this.sql, "INSERT INTO usage_day (day, worker, durable) VALUES (?, 0, ?) ON CONFLICT(day) DO UPDATE SET durable = durable + excluded.durable", day, durableCalls);
  }

  /**
   * Charges group-call media sent through the forwarder against this UTC month's budget (ADR-0304 rule 3, ADR-0305 rule 8). `budgetBytes` is the free
   * budget; the owner's paid limit (rule 4) is added here. All or nothing: a charge that would pass the budget is refused and adds nothing. Returns whether it was charged. Months a year old or more are dropped.
   */
  mediaCharge(bytes: number, budgetBytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes <= 0) return true;
    const d = new Date(nowSeconds() * 1000);
    const month = d.getUTCFullYear() * 100 + d.getUTCMonth() + 1;
    const used = one<{ bytes: number }>(this.sql, "SELECT bytes FROM media_month WHERE month = ?", month)?.bytes ?? 0;
    if (used + bytes > mediaBudgetWith(budgetBytes, this.mediaSettings())) return false;
    run(this.sql, "INSERT INTO media_month (month, bytes) VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET bytes = bytes + excluded.bytes", month, bytes);
    run(this.sql, "DELETE FROM media_month WHERE month < ?", month - 100);
    return true;
  }

  /** Bytes charged to media this UTC month. */
  mediaUsed(): number {
    const d = new Date(nowSeconds() * 1000);
    return one<{ bytes: number }>(this.sql, "SELECT bytes FROM media_month WHERE month = ?", d.getUTCFullYear() * 100 + d.getUTCMonth() + 1)?.bytes ?? 0;
  }
}
