// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JumpToNewest, useStickToEnd } from "./stickToEnd";

const jumps = vi.fn();
beforeEach(() => { Element.prototype.scrollIntoView = jumps; jumps.mockClear(); });
afterEach(cleanup);

function Chat({ count, mine = false, view }: { readonly count: number; readonly mine?: boolean; readonly view?: string }) {
  const stick = useStickToEnd(count, mine, view);
  return (
    <div data-testid="pane" style={{ overflowY: "auto" }}>
      <div><div ref={stick.end} /></div>
      <JumpToNewest state={stick} copy={{ newest: "Newest message", fresh: "New messages" }} />
    </div>
  );
}

/** The pane says it is this far from its end. */
function scrolled(fromEnd: number): void {
  const pane = screen.getByTestId("pane");
  for (const [key, value] of [["scrollHeight", 2000], ["clientHeight", 500], ["scrollTop", 1500 - fromEnd]] as const) Object.defineProperty(pane, key, { configurable: true, value });
  act(() => { fireEvent.scroll(pane); });
}

describe("staying at the newest message", () => {
  it("opens at the end and follows new messages there", () => {
    const view = render(<Chat count={3} />);
    expect(jumps).toHaveBeenCalledTimes(1);
    view.rerender(<Chat count={4} />);
    expect(jumps).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays where someone is reading, offers the way down, and says when something arrived", () => {
    const view = render(<Chat count={3} />);
    jumps.mockClear();
    scrolled(900);
    expect(screen.getByRole("button", { name: "Newest message" })).toBeTruthy();
    view.rerender(<Chat count={4} />);
    expect(jumps).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "New messages" });
    fireEvent.click(button);
    expect(jumps).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("notices someone scrolling up when a new message gave nothing to scroll", () => {
    const view = render(<Chat count={3} />);
    scrolled(0);
    view.rerender(<Chat count={4} />); // followed, but the pane was already at the end: no scroll is reported
    scrolled(900);
    expect(screen.getByRole("button", { name: "Newest message" })).toBeTruthy();
  });

  it("follows your own message from anywhere", () => {
    const view = render(<Chat count={3} />);
    scrolled(900);
    jumps.mockClear();
    view.rerender(<Chat count={4} mine />);
    expect(jumps).toHaveBeenCalledTimes(1);
  });

  it("opens another part of the chat at its end, and calls nothing in it new", () => {
    const view = render(<Chat count={9} view="" />);
    scrolled(900);
    jumps.mockClear();
    view.rerender(<Chat count={3} view="t1" />);
    expect(jumps).toHaveBeenCalledTimes(1);
    scrolled(900);
    view.rerender(<Chat count={9} view="" />);
    expect(jumps).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "New messages" })).toBeNull();
  });
});
