// SPDX-License-Identifier: AGPL-3.0-or-later
// Batched counting for the usage meter (ADR-0356). Calling the meter on every request would itself spend one Durable Object
// request and one SQLite row write per request, which halves the free daily allowance it is there to watch. So each running copy
// of the Worker keeps its own small tally and sends it in one call: every `size` requests, after `maxAgeSeconds`, whenever the last
// known state is not healthy (from 80% every request is sent at once), on a UTC day change, and when the owner reads the figure.
// Kept apart from the Worker's runtime modules so it can be tested on its own.
import { DAY } from "./limits";

/** One day's tally as sent to the meter. `durable` counts Durable Object calls besides the meter's own call that carries it. */
export interface UsageEntry { readonly day: number; readonly worker: number; readonly durable: number }
/** What the meter answers: the whole Home's count for one day, every running copy included, with rows written today and bytes stored now. */
export interface UsageSnapshot { readonly day: number; readonly worker: number; readonly durable: number; readonly rows: number; readonly stored: number }

export const USAGE_BATCH_DEFAULT = 16;
export const USAGE_BATCH_MAX_AGE_SECONDS = 30;

/** `OM_USAGE_BATCH`: a whole number from 1 (count every request at once) to 256; anything else is the default. */
export function batchSizeOf(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isSafeInteger(n) && n >= 1 && n <= 256 ? n : USAGE_BATCH_DEFAULT;
}

export class UsageBatch {
  private pending: UsageEntry[] = [];
  private last: UsageSnapshot | undefined;
  private sentAt = 0;

  constructor(readonly size: number, readonly maxAgeSeconds: number = USAGE_BATCH_MAX_AGE_SECONDS) {}

  /**
   * Counts one request (one Worker request and `durable` routed calls). Returns the entries to send now, already taken out of the
   * tally, or undefined when the request stays in the tally. `near` is true when the last known state is soft or hard.
   */
  add(nowSeconds: number, durable: number, force: boolean, near: boolean): UsageEntry[] | undefined {
    const day = Math.floor(nowSeconds / DAY);
    const open = this.pending.find((e) => e.day === day);
    const today: UsageEntry = { day, worker: (open?.worker ?? 0) + 1, durable: (open?.durable ?? 0) + durable };
    this.pending = [...this.pending.filter((e) => e.day !== day), today];
    const send = force || near || this.size <= 1 || this.last === undefined || this.last.day !== day
      || today.worker >= this.size || nowSeconds - this.sentAt >= this.maxAgeSeconds || this.pending.length > 1;
    if (!send) return undefined;
    const out = this.pending;
    this.pending = [];
    this.sentAt = nowSeconds;
    return out;
  }

  /** The meter's answer to a send. */
  settle(snapshot: UsageSnapshot): void {
    this.last = snapshot;
  }

  /** A send that failed: its counts go back into the tally, to be sent with the next one. */
  restore(entries: readonly UsageEntry[]): void {
    for (const e of entries) {
      const open = this.pending.find((p) => p.day === e.day);
      this.pending = [...this.pending.filter((p) => p.day !== e.day), { day: e.day, worker: e.worker + (open?.worker ?? 0), durable: e.durable + (open?.durable ?? 0) }];
    }
  }

  /** The best figure this copy has for `day`: the meter's last answer plus what is still in the tally. Undefined before any answer for that day. */
  view(day: number): UsageSnapshot | undefined {
    if (this.last === undefined || this.last.day !== day) return undefined;
    const open = this.pending.find((e) => e.day === day);
    return { day, worker: this.last.worker + (open?.worker ?? 0), durable: this.last.durable + (open?.durable ?? 0), rows: this.last.rows, stored: this.last.stored };
  }
}
