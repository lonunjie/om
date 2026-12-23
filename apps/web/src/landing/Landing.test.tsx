// SPDX-License-Identifier: MPL-2.0
// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { landingCopy as c } from "../copy/en.ts";
import { Landing } from "./Landing";

afterEach(cleanup);

describe("landing page for a screen reader", () => {
  it("has one main page, headings in order, named controls and no axe violations", async () => {
    render(<Landing />);
    expect(screen.getByRole("main")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: c.taglines[0] ?? "" })).toBeTruthy();
    const levels = screen.getAllByRole("heading").map((h) => Number(h.tagName.slice(1)));
    expect(levels[0]).toBe(1);
    levels.slice(1).forEach((level, i) => { expect(level - (levels[i] ?? 0)).toBeLessThanOrEqual(1); });
    expect(screen.getAllByRole("button", { name: c.buttons[0] ?? "" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("img", { name: c.chat.label })).toBeTruthy();
    expect((await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations).toEqual([]);
  });
});
