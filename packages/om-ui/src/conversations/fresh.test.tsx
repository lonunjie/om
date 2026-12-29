// @vitest-environment jsdom
// Feel: Playful pops only what turns up while you watch, so opening a chat stays still (ADR-0159).
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ThemeProvider } from "../shell/theme/ThemeProvider";
import { ReactionChips } from "./chatContext";
import { isFresh } from "./fresh";

afterEach(cleanup);
const copy = { list: "Reactions", chip: (key: string) => key } as unknown as Parameters<typeof ReactionChips>[0]["copy"];
const chip = (key: string) => ({ key, count: 1, mine: false });

describe("what may pop", () => {
  it("is a message written a moment ago, never an older one", () => {
    expect(isFresh(10_000, 10_500)).toBe(true);
    expect(isFresh(10_000, 12_000)).toBe(false);
  });
  it("is a reaction added after the message was shown", () => {
    const view = render(<ReactionChips copy={copy} reactions={[chip("👍")]} />);
    view.rerender(<ReactionChips copy={copy} reactions={[chip("👍"), chip("🎉")]} />);
    expect([...view.container.querySelectorAll("li")].map((li) => li.dataset.fresh)).toEqual([undefined, "true"]);
  });
  it("marks the page with the chosen feel, and nothing for Balanced", () => {
    const view = render(<ThemeProvider feel="focus"><span /></ThemeProvider>);
    expect(document.documentElement.getAttribute("data-feel")).toBe("focus");
    view.rerender(<ThemeProvider feel="balanced"><span /></ThemeProvider>);
    expect(document.documentElement.hasAttribute("data-feel")).toBe(false);
  });
});
