// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "./Sheet";

afterEach(() => { cleanup(); });

/** Presses Escape at the first moment the sheet is in the page: before the browser can draw it, and before passive effects run. */
function PressAtOnce({ onClose }: { readonly onClose: () => void }) {
  useLayoutEffect(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }, []);
  return <Sheet title="New group" closeLabel="Close" onClose={onClose}>x</Sheet>;
}

describe("Sheet", () => {
  it("closes with Escape as soon as it is on screen", () => {
    const onClose = vi.fn();
    render(<PressAtOnce onClose={onClose} />);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps its height while pressed, so content changing under a finger cannot move the close control", () => {
    const onClose = vi.fn();
    const sheet = (body: string) => <Sheet title="People" closeLabel="Close" onClose={onClose}>{body}</Sheet>;
    const view = render(sheet("one page"));
    const panel = screen.getByRole("dialog");
    Object.defineProperty(panel, "offsetHeight", { configurable: true, value: 300 });
    const close = screen.getByRole("button", { name: "Close" });

    fireEvent.pointerDown(close);
    view.rerender(sheet("a much taller page"));
    expect(panel.style.blockSize).toBe("300px");

    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(panel.style.blockSize).toBe("");

    fireEvent.pointerDown(close);
    fireEvent.pointerCancel(close); // the press became a scroll
    expect(panel.style.blockSize).toBe("");
  });
});
