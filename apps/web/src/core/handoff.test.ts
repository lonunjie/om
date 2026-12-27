import { describe, expect, it, vi } from "vitest";
import { available, unavailable } from "@om/platform-api";
import { clearNoticesWhenShown, mapsOf } from "./handoff";

describe("what OM hands to the phone", () => {
  it("clears its own notice when OM is on screen, and not while it is hidden", () => {
    const remove = vi.fn(() => Promise.resolve(1));
    const listeners = new Set<() => void>();
    const doc = { visibilityState: "hidden" as DocumentVisibilityState, addEventListener: (_: string, f: () => void) => { listeners.add(f); }, removeEventListener: (_: string, f: () => void) => { listeners.delete(f); } };
    const stop = clearNoticesWhenShown({ notificationRemoval: () => available({ remove }) }, doc as never);
    expect(remove).not.toHaveBeenCalled();
    doc.visibilityState = "visible";
    for (const f of listeners) f();
    expect(remove.mock.calls).toEqual([["om-wake"]]);
    stop();
    expect(listeners.size).toBe(0);
  });

  it("does nothing where the browser cannot remove a notice", () => {
    expect(() => { clearNoticesWhenShown({ notificationRemoval: () => unavailable("no_get_notifications") })(); }).not.toThrow();
  });

  it("offers the maps app on a phone only", () => {
    expect(mapsOf({ userAgent: "Mozilla/5.0 (Windows NT 10.0)", maxTouchPoints: 0 })).toEqual({});
    expect(mapsOf({ userAgent: "Mozilla/5.0 (Linux; Android 16)", maxTouchPoints: 5 }).mapHref?.(10_000_000, 0)).toBe("geo:1.0000000,0.0000000?q=1.0000000,0.0000000");
  });
});
