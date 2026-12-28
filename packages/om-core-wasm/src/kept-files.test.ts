import { describe, expect, it } from "vitest";
import { dropKept, KEPT_MAX_BYTES, KEPT_MAX_FILES, keepSealed, keptIds, keptSealed, RECEIVED_MAX_FILES } from "./kept-files";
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

  it("keeps received files apart, so that they never push out sent ones (ADR-0416)", async () => {
    const kv = createMemoryKv();
    await keepSealed(kv, id(1), new Uint8Array([1]));
    await Promise.all(Array.from({ length: RECEIVED_MAX_FILES + 1 }, (_, n) => keepSealed(kv, id(1000 + n), new Uint8Array([2]), "received")));
    expect(await keptSealed(kv, id(1))).toBeDefined();
    expect(await keptSealed(kv, id(1000))).toBeUndefined();
    expect(await keptSealed(kv, id(1001))).toBeDefined();
    // Kept at once or not, every copy is in the index, so every one can still be evicted.
    expect(await keptIds(kv)).toHaveLength(RECEIVED_MAX_FILES + 1);
  });

  it("drops the copies of files that are gone, from either store", async () => {
    const kv = createMemoryKv();
    await keepSealed(kv, id(1), new Uint8Array([1]));
    await keepSealed(kv, id(2), new Uint8Array([2]), "received");
    await keepSealed(kv, id(3), new Uint8Array([3]), "received");
    await dropKept(kv, [id(1), id(2)]);
    expect(await keptSealed(kv, id(1))).toBeUndefined();
    expect(await keptSealed(kv, id(2))).toBeUndefined();
    expect(await keptIds(kv)).toEqual([id(3)]);
  });
});
