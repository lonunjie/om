// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { arrivals, shouldPlay, useMessageSound, writeMessageSound } from "./messageSound";

const d = (...incomingAt: number[]) => ({ lastText: null, lastFromMe: false, lastDelivery: null, lastSentAt: null, incomingAt });

describe("the message sound (ADR-0398)", () => {
  it("counts only what is new: a chat first met, a removal or an older message is not", () => {
    let seen = arrivals(new Map(), new Map([["a", d(1, 2)]]));
    expect(seen.ids).toEqual([]);
    seen = arrivals(seen.next, new Map([["a", d(1, 2, 3)]]));
    expect(seen.ids).toEqual(["a"]);
    seen = arrivals(seen.next, new Map([["a", d(1, 3)]]));
    expect(seen.ids).toEqual([]);
    seen = arrivals(seen.next, new Map([["a", d(1, 3, 3)]]));
    expect(seen.ids).toEqual(["a"]);
  });

  it("follows the notifications switch until the person chooses, and leaves a hidden OM to its notice", () => {
    expect(shouldPlay({ choice: null, alertsOn: false, visible: true })).toBe(false);
    expect(shouldPlay({ choice: null, alertsOn: true, visible: true })).toBe(true);
    expect(shouldPlay({ choice: true, alertsOn: true, visible: false })).toBe(false);
    expect(shouldPlay({ choice: true, alertsOn: false, visible: false })).toBe(true);
    expect(shouldPlay({ choice: false, alertsOn: true, visible: true })).toBe(false);
  });

  it("plays for a new message elsewhere, and not for a muted chat or the one on screen", () => {
    writeMessageSound(true);
    const play = vi.fn();
    let now = 10_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const quiet = new Set(["muted"]);
    const { rerender } = renderHook(({ at }) => useMessageSound({ digests: new Map(Object.entries(at).map(([k, v]) => [k, d(...v)])), quiet, openChat: "open", alerts: undefined, play }), {
      initialProps: { at: { muted: [1], open: [1], other: [1] } },
    });
    rerender({ at: { muted: [1, 2], open: [1, 2], other: [1] } });
    expect(play).not.toHaveBeenCalled();
    now += 5000;
    rerender({ at: { muted: [1, 2], open: [1, 2], other: [1, 2] } });
    expect(play).toHaveBeenCalledTimes(1);
    clock.mockRestore();
    window.localStorage.clear();
  });
});
