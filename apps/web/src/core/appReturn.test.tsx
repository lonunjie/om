// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppReturnScreen } from "./AppReturnScreen";
import { APP_STATE_PREFIX, appReturnUrl } from "./appReturn";

afterEach(cleanup);

describe("a sign-in coming back outside the app (ADR-0364)", () => {
  const back = `https://om.example/?code=c1&state=${APP_STATE_PREFIX}s1`;
  it("offers the app only for a sign-in the app began, and only outside it", () => {
    expect(appReturnUrl(back, false)).toBe(`intent://om.example/?code=c1&state=${APP_STATE_PREFIX}s1#Intent;scheme=https;package=app.omchat;end`);
    expect(appReturnUrl(back, true)).toBeUndefined();
    expect(appReturnUrl("https://om.example/?code=c1&state=s1", false)).toBeUndefined();
    expect(appReturnUrl("https://om.example/", false)).toBeUndefined();
  });
  it("goes back by itself once, and keeps one button for when the browser refuses", async () => {
    const open = vi.fn();
    const { container } = render(<AppReturnScreen href="intent://x" open={open} />);
    expect(open.mock.calls).toEqual([["intent://x"]]);
    expect(screen.getByRole("link", { name: "Back to OM" }).getAttribute("href")).toBe("intent://x");
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });
  it("opens nothing by itself without an app address", () => {
    const open = vi.fn();
    render(<AppReturnScreen href="" open={open} />);
    expect(open).not.toHaveBeenCalled();
  });
});
