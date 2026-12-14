import { afterEach, describe, expect, it } from "vitest";
import { readLinkPreviews, writeLinkPreviews } from "./linkPreviewPrefs";

const mem = new Map<string, string>();
(globalThis as { localStorage?: Storage }).localStorage ??= { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } } as Storage;
afterEach(() => { globalThis.localStorage.removeItem("om.link-previews"); });

describe("link preview switch (ADR-0327)", () => {
  it("is off unless exactly on is stored, and off is stored as nothing", () => {
    expect(readLinkPreviews()).toBe(false);
    globalThis.localStorage.setItem("om.link-previews", "true");
    expect(readLinkPreviews()).toBe(false);
    writeLinkPreviews(true);
    expect(readLinkPreviews()).toBe(true);
    writeLinkPreviews(false);
    expect(globalThis.localStorage.getItem("om.link-previews")).toBeNull();
  });
});
