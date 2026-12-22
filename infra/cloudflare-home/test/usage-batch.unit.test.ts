// SPDX-License-Identifier: AGPL-3.0-or-later
// The batched tally of the usage meter (usage-batch.ts, ADR-0356), on its own.
import { describe, expect, it } from "vitest";
import { USAGE_BATCH_DEFAULT, UsageBatch, batchSizeOf } from "../src/usage-batch";

const DAY = 86_400;
const t0 = 20_000 * DAY + 3600;

describe("UsageBatch", () => {
  it("sends the first request of a running copy, then every `size` requests", () => {
    const b = new UsageBatch(4);
    const first = b.add(t0, 1, false, false);
    expect(first).toEqual([{ day: 20_000, worker: 1, durable: 1 }]);
    b.settle({ day: 20_000, worker: 1, durable: 2, rows: 5, stored: 7 });
    expect(b.add(t0 + 1, 1, false, false)).toBeUndefined();
    expect(b.add(t0 + 2, 0, false, false)).toBeUndefined();
    expect(b.view(20_000)).toEqual({ day: 20_000, worker: 3, durable: 3, rows: 5, stored: 7 });
    expect(b.add(t0 + 3, 1, false, false)).toBeUndefined();
    expect(b.add(t0 + 4, 1, false, false)).toEqual([{ day: 20_000, worker: 4, durable: 3 }]);
  });

  it("sends at once when forced (the owner's read), near the limit, or after the age limit", () => {
    const b = new UsageBatch(16, 30);
    b.add(t0, 0, false, false);
    b.settle({ day: 20_000, worker: 1, durable: 1, rows: 5, stored: 7 });
    expect(b.add(t0 + 1, 0, true, false)).toEqual([{ day: 20_000, worker: 1, durable: 0 }]);
    expect(b.add(t0 + 2, 0, false, true)).toEqual([{ day: 20_000, worker: 1, durable: 0 }]);
    expect(b.add(t0 + 3, 0, false, false)).toBeUndefined();
    expect(b.add(t0 + 40, 0, false, false)).toEqual([{ day: 20_000, worker: 2, durable: 0 }]);
  });

  it("keeps each UTC day apart and sends when the day changes", () => {
    const b = new UsageBatch(16);
    b.add(t0, 1, false, false);
    b.settle({ day: 20_000, worker: 1, durable: 2, rows: 5, stored: 7 });
    b.add(t0 + 5, 1, false, false);
    const next = 20_001 * DAY + 1;
    expect(b.add(next, 1, false, false)).toEqual([{ day: 20_000, worker: 1, durable: 1 }, { day: 20_001, worker: 1, durable: 1 }]);
    expect(b.view(20_001)).toBeUndefined(); // no answer for the new day yet
  });

  it("puts a failed send back into the tally", () => {
    const b = new UsageBatch(16);
    const sent = b.add(t0, 1, false, false) ?? [];
    b.restore(sent);
    expect(b.add(t0 + 1, 1, false, false)).toEqual([{ day: 20_000, worker: 2, durable: 2 }]);
  });

  it("reads OM_USAGE_BATCH strictly", () => {
    expect(batchSizeOf(undefined)).toBe(USAGE_BATCH_DEFAULT);
    expect(batchSizeOf("")).toBe(USAGE_BATCH_DEFAULT);
    expect(batchSizeOf("1")).toBe(1);
    expect(batchSizeOf("256")).toBe(256);
    for (const bad of ["0", "257", "2.5", "-1", "x"]) expect(batchSizeOf(bad)).toBe(USAGE_BATCH_DEFAULT);
  });
});
