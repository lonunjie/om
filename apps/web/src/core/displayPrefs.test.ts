// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_DISPLAY, parseDisplay, readDisplay, writeDisplay } from "./displayPrefs";

afterEach(() => { globalThis.localStorage.clear(); });

describe("display preference", () => {
  it("starts at the defaults, keeps a valid choice, and stores the defaults as nothing", () => {
    expect(readDisplay()).toEqual(DEFAULT_DISPLAY);
    const chosen = { appearance: "dark", textSize: "larger", density: "compact", motion: "reduced", feel: "playful", wallpaper: "dots", tabs: ["files", "calls"] } as const;
    writeDisplay(chosen);
    expect(readDisplay()).toEqual(chosen);
    writeDisplay(DEFAULT_DISPLAY);
    expect(globalThis.localStorage.getItem("om.display")).toBeNull();
  });
  it("drops anything it did not write itself, field by field", () => {
    for (const junk of [null, "", "{", "[]", "null", "7", "\"dark\"", "x".repeat(600)]) expect(parseDisplay(junk), String(junk)).toEqual(DEFAULT_DISPLAY);
    expect(parseDisplay(JSON.stringify({ appearance: "dark", textSize: "huge", density: 1, motion: "full", wallpaper: "url(x)", extra: "x" })))
      .toEqual({ ...DEFAULT_DISPLAY, appearance: "dark" });
    // Only the known tabs, once each, in the order they were kept.
    expect(parseDisplay(JSON.stringify({ tabs: ["files", "chats", "files", 3, "people"] })).tabs).toEqual(["files", "people"]);
    expect(parseDisplay(JSON.stringify({ tabs: "calls" })).tabs).toEqual(["calls", "people", "files"]);
    // All three until the person takes one off; none is a choice that is kept.
    expect(parseDisplay(JSON.stringify({})).tabs).toEqual(["calls", "people", "files"]);
    expect(parseDisplay(JSON.stringify({ tabs: [] })).tabs).toEqual([]);
  });
});
