import { describe, expect, it } from "vitest";
import { CHATS, LEGACY_SETTINGS, parsePlace, placeTitle, placeUrl, samePlace, type Place } from "./place";

describe("places and addresses", () => {
  const places: readonly Place[] = [
    CHATS,
    { kind: "chats", chat: "c-1" },
    { kind: "chats", chat: "a b/ü?#x" },
    { kind: "settings", page: "menu" },
    { kind: "settings", page: "profile" },
    { kind: "settings", page: "notifications" },
    { kind: "settings", page: "privacy" },
    { kind: "settings", page: "storage" },
    { kind: "settings", page: "devices" },
    { kind: "settings", page: "appearance" },
    { kind: "settings", page: "beacon" },
    { kind: "settings", page: "help" },
    { kind: "settings", page: "advanced" },
    { kind: "safety-code" },
    { kind: "requests" },
    { kind: "communities" },
    { kind: "status" },
    { kind: "calls" },
    { kind: "people" },
    { kind: "files" },
    { kind: "settings", page: "privacy", more: true },
    { kind: "settings", page: "profile", more: true },
    { kind: "qr" },
  ];
  it("every place round-trips through its address", () => {
    for (const p of places) {
      const url = placeUrl(p);
      const at = url.indexOf("#");
      expect(parsePlace(at < 0 ? url : url.slice(0, at), at < 0 ? "" : url.slice(at))).toEqual(p);
    }
  });
  it("opens every old Settings address on its new page and section, and shows the new address (ADR-UIUX-0019)", () => {
    const old = ["/settings/alerts", "/settings/lock", "/settings/protection", "/settings/recovery", "/settings/backup", "/settings/history", "/settings/display", "/settings/delivery", "/settings/plugins", "/settings/delete"];
    expect(Object.keys(LEGACY_SETTINGS).sort()).toEqual([...old].sort());
    expect(parsePlace("/settings/lock", "")).toEqual({ kind: "settings", page: "privacy", section: "lock" });
    expect(parsePlace("/settings/delivery/", "")).toEqual({ kind: "settings", page: "beacon", section: "delivery" });
    for (const path of old) {
      const place = parsePlace(path, "");
      expect(place.kind).toBe("settings");
      expect(placeUrl(place)).not.toBe(path);
      expect(parsePlace(placeUrl(place), "")).toEqual({ kind: "settings", page: place.kind === "settings" ? place.page : "menu" });
    }
  });
  it("keeps a chat's id out of the path", () => {
    expect(placeUrl({ kind: "chats", chat: "secret-id" })).toBe("/chats#secret-id");
  });
  it("sends unknown and old addresses to the root, never to an error", () => {
    for (const path of ["/", "/index.html", "/nope", "/settings/nope", "/chats/extra"]) expect(parsePlace(path, "")).toEqual(CHATS);
  });
  it("tolerates a trailing slash, a bare /chats, a bad fragment and an invitation fragment", () => {
    expect(parsePlace("/settings/", "")).toEqual({ kind: "settings", page: "menu" });
    expect(parsePlace("/chats", "")).toEqual(CHATS);
    expect(parsePlace("/chats", "#%E0%A4%A")).toEqual(CHATS);
    expect(parsePlace("/", "#invite/abc")).toEqual(CHATS);
    expect(parsePlace("/chats", "#invite/abc")).toEqual(CHATS);
  });
  it("compares by address and titles a tab without naming a chat", () => {
    expect(samePlace({ kind: "chats", chat: "x" }, { kind: "chats", chat: "x" })).toBe(true);
    expect(samePlace(CHATS, { kind: "settings", page: "menu" })).toBe(false);
    const names = { app: "OM", chats: "Chats", settings: "Settings", safetyCode: "Safety code" };
    expect(placeTitle({ kind: "chats", chat: "Alice" }, names)).toBe("Chats · OM");
    expect(placeTitle({ kind: "settings", page: "devices" }, names)).toBe("Settings · OM");
  });
});
