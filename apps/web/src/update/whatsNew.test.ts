// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { WHATS_NEW, notesFor, useWhatsNewOnce } from "./whatsNew";

describe("What's new (ADR-UIUX-0019 job 2)", () => {
  beforeEach(() => { globalThis.localStorage.clear(); });

  it("has plain notes for the version in package.json, each a whole sentence", () => {
    const { version } = JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf8")) as { version: string };
    expect(notesFor(version).length, `add What's new lines for ${version} in src/update/whatsNew.ts`).toBeGreaterThan(0);
    for (const line of Object.values(WHATS_NEW).flat()) {
      expect(line.endsWith("."), line).toBe(true);
      expect(line).not.toMatch(/\b(?:relay|Worker|Home|ADR|commit)\b/);
    }
  });

  it("shows nothing on a first install, then once after an update until put away", () => {
    const first = renderHook(() => useWhatsNewOnce("0.3.3"));
    expect(first.result.current.notes).toEqual([]);
    first.unmount();
    const later = renderHook(() => useWhatsNewOnce("9.9.9"));
    expect(later.result.current.notes).toEqual([]);
    later.unmount();
    globalThis.localStorage.setItem("om.whatsNew.seen", "0.3.2");
    const updated = renderHook(() => useWhatsNewOnce("0.3.3"));
    expect(updated.result.current.notes).toEqual(notesFor("0.3.3"));
    act(() => { updated.result.current.dismiss(); });
    expect(updated.result.current.notes).toEqual([]);
    expect(globalThis.localStorage.getItem("om.whatsNew.seen")).toBe("0.3.3");
  });
});
