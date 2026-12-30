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

  it("closes when a finger drags a bottom sheet down by its header, not for a short drag or a mouse", () => {
    class TestPointerEvent extends MouseEvent {
      readonly pointerId = 1; readonly isPrimary = true; readonly pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerType = init.pointerType ?? "touch"; }
    }
    vi.stubGlobal("PointerEvent", TestPointerEvent);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    const onClose = vi.fn();
    render(<Sheet title="People" closeLabel="Close" onClose={onClose}>x</Sheet>);
    const head = screen.getByRole("heading", { name: "People" });
    const drag = (by: number, pointerType: string): void => {
      fireEvent.pointerDown(head, { button: 0, pointerType, clientY: 100 });
      fireEvent.pointerMove(head, { pointerType, clientY: 100 + by });
      fireEvent.pointerUp(head, { pointerType, clientY: 100 + by });
    };
    drag(40, "touch");
    drag(200, "mouse");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").style.transform).toBe("");
    drag(120, "touch");
    expect(onClose).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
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
