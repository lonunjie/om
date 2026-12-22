// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppReturnScreen } from "./AppReturnScreen";
import { APP_STATE_PREFIX, appReturnUrl } from "./appReturn";

afterEach(cleanup);

describe("a sign-in coming back outside the app (ADR-0364)", () => {
  const back = `https://om.example/?code=c1&state=${APP_STATE_PREFIX}s1`;
  it("offers the app only for a sign-in the app began, and only outside it", () => {
    expect(appReturnUrl(back, false)).toBe(`intent://om.example/?code=c1&state=${APP_STATE_PREFIX}s1#Intent;scheme=https;package=org.lonunjie.om;end`);
    expect(appReturnUrl(back, true)).toBeUndefined();
    expect(appReturnUrl("https://om.example/?code=c1&state=s1", false)).toBeUndefined();
    expect(appReturnUrl("https://om.example/", false)).toBeUndefined();
  });
  it("says what happened and links back", () => {
    render(<AppReturnScreen href="intent://x" />);
    expect(screen.getByRole("link", { name: "Open the OM app" }).getAttribute("href")).toBe("intent://x");
  });
});
