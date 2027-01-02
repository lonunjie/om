import { describe, expect, it } from "vitest";
import { toneFor } from "./callTone";

describe("call tones", () => {
  it("rings for a call coming in, rings back while ours is ringing, and is silent otherwise", () => {
    expect(toneFor({ state: "incoming", outgoing: false })).toBe("incoming");
    expect(toneFor({ state: "ringing", outgoing: true })).toBe("ringback");
    for (const state of ["connecting", "active", "ended", "failed"] as const) expect(toneFor({ state, outgoing: true })).toBeNull();
    expect(toneFor(null)).toBeNull();
  });
});
