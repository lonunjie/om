// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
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
});
