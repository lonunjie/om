import { describe, expect, it } from "vitest";
import { KEPT_MAX_BYTES, KEPT_MAX_FILES, keepSealed, keptSealed } from "./kept-files";
import { createMemoryKv } from "./test-support";

const id = (n: number) => String(n).padStart(64, "0");

describe("sealed copies kept for the person's other devices (ADR-0407)", () => {
  it("returns what it kept, and nothing for what it never had", async () => {
    const kv = createMemoryKv();
    await keepSealed(kv, id(1), new Uint8Array([1, 2, 3]));
    expect(Array.from((await keptSealed(kv, id(1))) ?? [])).toEqual([1, 2, 3]);
    expect(await keptSealed(kv, id(2))).toBeUndefined();
  });

  it("drops the oldest past the count and the size, and never keeps one bigger than the whole bound", async () => {
    const kv = createMemoryKv();
    for (let n = 0; n <= KEPT_MAX_FILES; n++) await keepSealed(kv, id(n), new Uint8Array([n]));
    expect(await keptSealed(kv, id(0))).toBeUndefined();
    expect(await keptSealed(kv, id(1))).toBeDefined();
    await keepSealed(kv, id(900), new Uint8Array(KEPT_MAX_BYTES));
    expect(await keptSealed(kv, id(KEPT_MAX_FILES))).toBeUndefined();
    expect((await keptSealed(kv, id(900)))?.length).toBe(KEPT_MAX_BYTES);
    await keepSealed(kv, id(901), new Uint8Array(KEPT_MAX_BYTES + 1));
    expect(await keptSealed(kv, id(901))).toBeUndefined();
  });
});
