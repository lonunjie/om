// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { displayCopy } from "../copy/en";
import { DisplayScreen } from "./DisplayScreen";
import { DEFAULT_DISPLAY } from "./displayPrefs";

afterEach(cleanup);

describe("Settings > Display", () => {
  it("shows the current choice in each group and passes axe", async () => {
    const { container } = render(<DisplayScreen services={{ value: { ...DEFAULT_DISPLAY, density: "compact" }, set: vi.fn() }} />);
    expect(screen.getAllByRole("radio")).toHaveLength(4 + 3 + 4 + 2 + 2 + 3 + 5);
    expect(within(screen.getByRole("group", { name: displayCopy.appearance.heading })).getByRole<HTMLInputElement>("radio", { name: displayCopy.appearance.auto }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("radio", { name: displayCopy.density.compact }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("radio", { name: displayCopy.textSize.default }).checked).toBe(true);
    const v = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(v.violations.map((x) => x.id)).toEqual([]);
  });
  it("changes one setting at a time and keeps the rest", async () => {
    const set = vi.fn();
    render(<DisplayScreen services={{ value: DEFAULT_DISPLAY, set }} />);
    await userEvent.click(screen.getByRole("radio", { name: displayCopy.textSize.largest }));
    expect(set).toHaveBeenLastCalledWith({ ...DEFAULT_DISPLAY, textSize: "largest" });
    await userEvent.click(screen.getByRole("radio", { name: displayCopy.motion.reduced }));
    expect(set).toHaveBeenLastCalledWith({ ...DEFAULT_DISPLAY, motion: "reduced" });
    expect(screen.getByRole<HTMLInputElement>("radio", { name: displayCopy.feel.balanced }).checked).toBe(true);
    await userEvent.click(screen.getByRole("radio", { name: displayCopy.feel.focus }));
    expect(set).toHaveBeenLastCalledWith({ ...DEFAULT_DISPLAY, feel: "focus" });
  });
});
