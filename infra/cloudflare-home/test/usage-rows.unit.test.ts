// SPDX-License-Identifier: AGPL-3.0-or-later
// The per-object rows tally (sql.ts, ADR-0356): when an object reports to the meter, what it says, and what it does when the meter cannot answer.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface Store { readonly sql: { exec(query: string, rows: number): unknown }; setAlarm(at: number): Promise<void>; emptied(): Promise<void> }
// Imported by path, as the other unit tests of the object modules do: the test's types do not carry the Workers runtime's.
const { metered } = await import(/* @vite-ignore */ fileURLToPath(new URL("../src/sql.ts", import.meta.url))) as { metered: (ctx: unknown, env: unknown) => Store };

function world(vars: Record<string, string> = {}, bound = true) {
  const sent: { h: string; rows: number; bytes: number }[] = [];
  const state = { size: 4096, fail: false, waits: [] as Promise<unknown>[] };
  const ctx = {
    id: { toString: () => "an-object-id" },
    waitUntil: (p: Promise<unknown>) => { state.waits.push(p); },
    storage: { sql: { exec: (_q: string, rows: number) => ({ rowsWritten: rows }), get databaseSize() { return state.size; } }, setAlarm: () => Promise.resolve() },
  };
  const meter = { noteStorage: (h: string, rows: number, bytes: number) => { if (state.fail) return Promise.reject(new Error("down")); sent.push({ h, rows, bytes }); return Promise.resolve(); } };
  const env = { OM_PROFILE: "personal", ...(bound ? { USAGE: { idFromName: (n: string) => n, get: () => meter } } : {}), ...vars };
  const store = metered(ctx, env);
  const write = async (rows: number) => { store.sql.exec("x", rows); await Promise.all(state.waits.splice(0)); };
  return { store, sent, state, write };
}

describe("the rows tally", () => {
  it("reports at a batch of 64 rows, with an opaque hash of the object id; an alarm counts as a row", async () => {
    const w = world();
    await w.write(62);
    await w.write(0);
    expect(w.sent).toEqual([]);
    await w.store.setAlarm(1);
    await w.write(1);
    expect(w.sent).toEqual([{ h: expect.stringMatching(/^[0-9a-f]{32}$/) as string, rows: 64, bytes: 4096 }]);
    expect(w.sent[0]?.h).not.toContain("an-object-id");
    await w.write(5);
    expect(w.sent).toHaveLength(1);
  });

  it("reports when the database size moved by 64 KiB since the last report", async () => {
    const w = world();
    w.state.size = 64 * 1024;
    await w.write(1);
    w.state.size += 64 * 1024 - 1;
    await w.write(1);
    expect(w.sent).toHaveLength(1);
    w.state.size += 1;
    await w.write(1);
    expect(w.sent.map((s) => [s.rows, s.bytes])).toEqual([[1, 65_536], [2, 131_072]]);
  });

  it("says it is empty after deleteAll, and keeps the tally of a report that failed", async () => {
    const w = world({ OM_USAGE_ROWS_BATCH: "10" });
    w.state.fail = true;
    await w.write(12);
    w.state.fail = false;
    await w.write(1);
    await w.store.emptied();
    expect(w.sent.map((s) => [s.rows, s.bytes])).toEqual([[13, 4096], [0, 0]]);
  });

  it("reports nothing without the meter or with the counter switched off", async () => {
    for (const w of [world({ OM_USAGE_ROWS_BATCH: "1" }, false), world({ OM_USAGE_ROWS_BATCH: "1", OM_USAGE: "0" })]) {
      await w.write(500);
      await w.store.emptied();
      expect(w.sent).toEqual([]);
    }
  });
});
