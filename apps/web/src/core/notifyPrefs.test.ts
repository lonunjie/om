import { describe, expect, it } from "vitest";
import { quietSet } from "./notifyPrefs";

describe("which chats may notify this device", () => {
  it("quiets the muted chats, plus every chat of a kind turned off", () => {
    const muted = new Set(["m"]);
    expect(quietSet(muted, ["a", "m"], ["g"], { chats: true, rooms: true })).toBe(muted);
    expect([...quietSet(muted, ["a", "m"], ["g"], { chats: false, rooms: true })].sort()).toEqual(["a", "m"]);
    expect([...quietSet(muted, ["a"], ["g", "h"], { chats: true, rooms: false })].sort()).toEqual(["g", "h", "m"]);
  });
});
