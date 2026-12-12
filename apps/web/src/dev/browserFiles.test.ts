// @vitest-environment jsdom
// SPDX-License-Identifier: MPL-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { asProfileGeneration, asProfileId, captureProfileContext } from "@om/platform-api";
import { MAX_PICKED_BYTES, createBrowserFileHost } from "./browserFiles";

const ctx = captureProfileContext(asProfileId("p"), asProfileGeneration("g"));

function nextInput(): Promise<HTMLInputElement> {
  return new Promise((resolve) => {
    const now = document.querySelector<HTMLInputElement>("input[type=file]");
    if (now !== null) { resolve(now); return; }
    const seen = new MutationObserver(() => {
      const input = document.querySelector<HTMLInputElement>("input[type=file]");
      if (input !== null) { seen.disconnect(); resolve(input); }
    });
    seen.observe(document.body, { childList: true });
  });
}

function choose(input: HTMLInputElement, file: File | null): void {
  Object.defineProperty(input, "files", { value: file === null ? [] : [file] });
  input.dispatchEvent(new Event(file === null ? "cancel" : "change"));
}

describe("browser file host (engineering build)", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("reads a picked file, answers null on cancel or an oversized file, and removes its input", async () => {
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => undefined);
    const host = createBrowserFileHost();
    const picked = host.pick(ctx);
    choose(await nextInput(), new File([new Uint8Array([1, 2, 3])], "history.zip"));
    expect(await picked).toEqual({ name: "history.zip", bytes: new Uint8Array([1, 2, 3]) });
    expect(document.querySelector("input[type=file]")).toBeNull();

    const cancelled = host.pick(ctx);
    choose(await nextInput(), null);
    expect(await cancelled).toBeNull();

    const big = host.pick(ctx);
    const huge = new File([], "big.zip");
    Object.defineProperty(huge, "size", { value: MAX_PICKED_BYTES + 1 });
    choose(await nextInput(), huge);
    expect(await big).toBeNull();
  });

  it("hands each saved file to the browser's download", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() }));
    const clicks = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const host = createBrowserFileHost();
    expect(await host.save(ctx, "archive", [{ name: "a.zip", bytes: new Uint8Array([1]) }, { name: "b.txt", bytes: new Uint8Array([2]) }])).toBe("saved");
    expect(clicks).toHaveBeenCalledTimes(2);
    expect(await host.save(ctx, "archive", [])).toBe("cancelled");
  });
});
