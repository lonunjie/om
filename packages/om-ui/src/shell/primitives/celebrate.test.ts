// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { celebrate, useCelebrateNew } from "./celebrate";

const bursts = (): number => document.querySelectorAll(".om-burst").length;
afterEach(() => {
  document.querySelectorAll(".om-burst").forEach((e) => { e.remove(); });
  document.documentElement.removeAttribute("data-feel");
  document.documentElement.removeAttribute("data-motion");
  vi.useRealTimers();
});

describe("celebrate (ADR-UIUX-0028)", () => {
  it("pops once, hidden from screen readers, and clears itself", () => {
    vi.useFakeTimers();
    celebrate();
    celebrate();
    expect(bursts()).toBe(1);
    expect(document.querySelector(".om-burst")?.getAttribute("aria-hidden")).toBe("true");
    vi.runAllTimers();
    expect(bursts()).toBe(0);
  });

  it("stays still under the Focus feel and under Less motion", () => {
    document.documentElement.setAttribute("data-feel", "focus");
    celebrate();
    document.documentElement.removeAttribute("data-feel");
    document.documentElement.setAttribute("data-motion", "reduced");
    celebrate();
    expect(bursts()).toBe(0);
  });

  it("pops for one new friend, never for the list first seen or many at once", () => {
    const { rerender } = renderHook(({ ids }: { ids: readonly string[] | null }) => { useCelebrateNew("me", ids); }, { initialProps: { ids: null as readonly string[] | null } });
    rerender({ ids: ["a"] });
    rerender({ ids: ["a", "b", "c"] });
    expect(bursts()).toBe(0);
    rerender({ ids: ["a", "b", "c", "d"] });
    expect(bursts()).toBe(1);
  });
});
