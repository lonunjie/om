import { describe, expect, it } from "vitest";
import { MAX_PARTS, PART_CHARS, PartCollector, readPart, splitCode, SPLIT_ABOVE, type Part } from "./nearbyParts";

function part(text: string | undefined): Part {
  const p = readPart(text ?? "");
  if (p === null) throw new Error("not a part");
  return p;
}

const code = (n: number): string => "OMWIFI1:" + "ab-_Z9".repeat(Math.ceil(n / 6)).slice(0, n - 8);

describe("long Connect now codes as several QR codes", () => {
  it("keeps a usual code whole and splits a long one into ordered, tagged parts", () => {
    expect(splitCode(code(SPLIT_ABOVE))).toEqual([code(SPLIT_ABOVE)]);
    const long = code(2500);
    const parts = splitCode(long);
    expect(parts).toHaveLength(Math.ceil(2500 / PART_CHARS));
    expect(parts.every((p) => p.startsWith("OMPART1:") && p.length < 1000)).toBe(true);
    expect(splitCode(code(PART_CHARS * MAX_PARTS + 1))).toEqual([]);
  });

  it("joins parts read in any order, and only when they belong to one code", () => {
    const long = code(2500);
    const parts = splitCode(long);
    const c = new PartCollector();
    expect(c.add(part(parts[2]))).toBeNull();
    expect(c.progress()).toEqual({ have: 1, total: 3 });
    expect(c.add(part(parts[0]))).toBeNull();
    expect(c.add(part(parts[0]))).toBeNull();
    expect(c.add(part(parts[1]))).toBe(long);
    expect(c.progress()).toBeNull();

    const other = splitCode(code(2600));
    c.add(part(parts[0]));
    c.add(part(other[1]));
    expect(c.progress()).toEqual({ have: 1, total: 3 });
  });

  it("does not take a whole code, a damaged part or one out of range as a part", () => {
    expect(readPart(code(100))).toBeNull();
    expect(readPart("OMPART1:4/3/0123abcd:xyz")).toBeNull();
    expect(readPart("OMPART1:1/3/0123abc:xyz")).toBeNull();
    expect(readPart("OMPART1: 1/3/0123abcd:x\nyz")).not.toBeNull();
    const parts = splitCode(code(2500));
    const c = new PartCollector();
    const bad = part(parts[0]);
    c.add({ ...bad, body: bad.body.slice(1) });
    c.add(part(parts[1]));
    expect(c.add(part(parts[2]))).toBeNull();
  });
});
