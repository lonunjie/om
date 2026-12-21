// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCopy } from "./__fixtures__/copy";
import { HomeScreenFirst, type HomeScreenFirstCopy } from "./HomeScreenFirst";

afterEach(() => { cleanup(); });

const copy: HomeScreenFirstCopy = {
  heading: "Add OM to your Home Screen first",
  steps: ["Tap Share", "Choose Add to Home Screen", "Open OM from your Home Screen"],
  why: ["The browser and the Home Screen app keep separate chats."],
  whyLabel: "Why the Home Screen",
  continueAnyway: "Continue in the browser anyway",
};

describe("HomeScreenFirst (ADR-UIUX-0020)", () => {
  it("shows the heading and the three steps in order, keeps the reason behind the info button, and lets the person carry on in the browser", async () => {
    const onContinueAnyway = vi.fn();
    render(<HomeScreenFirst copy={copy} frame={testCopy.frame} onContinueAnyway={onContinueAnyway} />);
    expect(screen.getByRole("heading", { name: copy.heading })).toBeTruthy();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([...copy.steps]);
    const why = screen.getByText(copy.why[0] ?? "");
    expect(why.closest("[hidden]")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: copy.whyLabel }));
    expect(why.closest("[hidden]")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: copy.continueAnyway }));
    expect(onContinueAnyway).toHaveBeenCalledOnce();
  });

  it("has no full stop on its one-line text (operator, 2026-12-21)", () => {
    for (const line of [copy.heading, ...copy.steps, copy.continueAnyway]) expect(line.endsWith(".")).toBe(false);
  });
});
