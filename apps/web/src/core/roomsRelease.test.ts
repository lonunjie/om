// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { ROOMS_IN_RELEASE, ROOMS_OFFERED, roomsOffered } from "./roomsRelease";

describe("Rooms in signed releases (ADR-0301)", () => {
  it("keeps Rooms out of a signed release until they are released, and in every other build", () => {
    expect(ROOMS_IN_RELEASE).toBe(false);
    expect(roomsOffered(true)).toBe(false);
    expect(roomsOffered(true, true)).toBe(true);
    expect(roomsOffered(false)).toBe(true);
    expect(ROOMS_OFFERED).toBe(true); // tests are not a release build
  });
});
