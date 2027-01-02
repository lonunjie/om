// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { offersPlay } from "./PlayOffer";

const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

describe("offersPlay", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const as = (ua: string): boolean => { vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua); return offersPlay(); };

  it("offers the store in an Android browser", () => { expect(as(ANDROID)).toBe(true); });
  it("stays away inside a WebView, which the OM app is", () => { expect(as(ANDROID.replace("K)", "K; wv)"))).toBe(false); });
  it("stays away on iPhone and desktop", () => {
    expect(as("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1")).toBe(false);
    expect(as("Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0 Safari/537.36")).toBe(false);
  });
});
