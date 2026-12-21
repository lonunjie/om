import { describe, expect, it } from "vitest";
import { compareReleases, isReleaseVersion, parseRelease, releaseBody } from "./release";

describe("the release a Home runs", () => {
  it("round-trips, and reads anything else as unknown", () => {
    expect(parseRelease(JSON.parse(JSON.stringify(releaseBody("0.5.0"))))).toBe("0.5.0");
    for (const bad of [null, [], "0.5.0", {}, { version: 5 }, { version: "0.5" }, { version: "0.5.0-rc1" }, { version: "00.5.0" }, { version: "0.5.0\n" }]) expect(parseRelease(bad)).toBeUndefined();
    expect(isReleaseVersion("1234567.0.0")).toBe(false);
  });

  it("orders by number, not by text", () => {
    expect(compareReleases("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareReleases("0.5.0", "1.0.0")).toBeLessThan(0);
    expect(compareReleases("0.5.0", "0.5.0")).toBe(0);
    expect(() => compareReleases("0.5", "0.5.0")).toThrow();
  });
});
