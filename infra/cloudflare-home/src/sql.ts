// SPDX-License-Identifier: AGPL-3.0-or-later
// Thin typed helpers over the Durable Object SQLite API. Every statement is parameterised; nothing is concatenated.
import type { Env } from "./env";
import { usageOn } from "./limits";

type Bind = string | number | Uint8Array | null;

/** Rows written that make an object report, unless OM_USAGE_ROWS_BATCH says otherwise; also the most a lost (evicted) object's tally can hold. */
export const ROWS_BATCH_DEFAULT = 64;
/** A database that grew or shrank this much since the last report is reported too. */
export const SIZE_STEP_BYTES = 64 * 1024;

export interface Metered {
  readonly sql: SqlStorage;
  /** `setAlarm`, counted: the platform bills it as one row written. */
  setAlarm(at: number): Promise<void>;
  /** After `deleteAll`: the object holds nothing, and says so. */
  emptied(): Promise<void>;
}

/**
 * The storage of one Durable Object, with its rows written tallied for the usage meter (ADR-0356). Every object but the meter uses it. A report
 * goes when the tally reaches a batch, when the database size moved by SIZE_STEP_BYTES, or when the object empties itself; it carries the rows,
 * the size and an opaque hash of the object's id, nothing else. No timer: an idle object stays asleep, and an evicted one loses at most one batch.
 * Where the Home does not count (`usageOn`), this is the plain storage.
 */
export function metered(ctx: DurableObjectState, env: Env): Metered {
  const raw = ctx.storage.sql;
  const usage = env.USAGE;
  if (usage === undefined || !usageOn(env)) return { sql: raw, setAlarm: (at) => ctx.storage.setAlarm(at), emptied: () => Promise.resolve() };
  const n = Number(env.OM_USAGE_ROWS_BATCH);
  const batch = Number.isSafeInteger(n) && n >= 1 ? n : ROWS_BATCH_DEFAULT;
  let pending = 0;
  let reported = 0;
  let queued = false;
  let key: string | undefined;
  const report = async (size: number): Promise<void> => {
    const rows = pending;
    pending = 0;
    queued = false;
    const before = reported;
    reported = size; // at once, so the writes that happen while this is on its way do not send it again
    try {
      key ??= Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ctx.id.toString()))).slice(0, 16), (x) => x.toString(16).padStart(2, "0")).join("");
      await usage.get(usage.idFromName("meter")).noteStorage(key, rows, size);
    } catch { pending += rows; reported = before; } // goes with the next one; a counter fault never fails the object's own work
  };
  const note = (rows: number): void => {
    if (rows <= 0) return;
    pending += rows;
    if (queued || (pending < batch && Math.abs(raw.databaseSize - reported) < SIZE_STEP_BYTES)) return;
    queued = true;
    ctx.waitUntil(Promise.resolve().then(() => report(raw.databaseSize))); // after the current synchronous work (a transaction included)
  };
  const sql = {
    exec: (query: string, ...binds: unknown[]) => { const cursor = raw.exec(query, ...binds); note(cursor.rowsWritten); return cursor; },
    get databaseSize() { return raw.databaseSize; },
  } as unknown as SqlStorage;
  return {
    sql,
    setAlarm: async (at) => { await ctx.storage.setAlarm(at); note(1); },
    emptied: () => report(0),
  };
}

/* eslint-disable @typescript-eslint/no-unnecessary-type-parameters -- the row type is the caller's assertion about its own query */
export function all<T>(sql: SqlStorage, query: string, ...binds: Bind[]): T[] {
  return sql.exec(query, ...binds).toArray() as unknown as T[];
}

export function one<T>(sql: SqlStorage, query: string, ...binds: Bind[]): T | undefined {
  return all<T>(sql, query, ...binds)[0];
}

export function run(sql: SqlStorage, query: string, ...binds: Bind[]): void {
  sql.exec(query, ...binds);
}

export function getMeta(sql: SqlStorage, key: string): string | number | Uint8Array | null | undefined {
  return one<{ v: string | number | Uint8Array | null }>(sql, "SELECT v FROM meta WHERE k = ?", key)?.v;
}

export function setMeta(sql: SqlStorage, key: string, value: string | number | Uint8Array | null): void {
  run(sql, "INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", key, value);
}

export function metaNumber(sql: SqlStorage, key: string, fallback = 0): number {
  const v = getMeta(sql, key);
  return typeof v === "number" ? v : fallback;
}

export function metaString(sql: SqlStorage, key: string): string | undefined {
  const v = getMeta(sql, key);
  return typeof v === "string" ? v : undefined;
}
