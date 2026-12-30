// @vitest-environment jsdom
// Pin a chat and mark it unread on this device (ADR-0384): the row menu by right click, press and hold and keyboard.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asPersonId, type ConversationId, type ConversationSummary } from "@om/platform-api";
import { testCopy } from "./__fixtures__/copy";
import { ConversationList, OrganizeRow, pinnedFirst } from "./index";

afterEach(cleanup);

const row = (id: string, displayName: string): ConversationSummary => ({ id: asConversationId(id), personId: asPersonId(id), displayName, lastMessageAt: null, notices: [], relationship: "active" });
const rows = [row("ann", "Ann"), row("bob", "Bob"), row("cy", "Cy")];
const names = (): string[] => screen.getAllByRole("option").map((o) => o.querySelector("bdi")?.textContent ?? "");
const onSelect = vi.fn();

function List({ unread }: { readonly unread?: ReadonlyMap<ConversationId, number> }) {
  const [pinned, setPinned] = useState<ReadonlySet<ConversationId>>(new Set());
  const [marked, setMarked] = useState<ReadonlySet<ConversationId>>(new Set());
  const flag = (set: typeof setPinned, id: ConversationId, on: boolean): void => { set((p) => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n; }); };
  return (
    <ConversationList conversations={pinnedFirst(rows, pinned)} selectedId={null} onSelect={onSelect} copy={testCopy} pinned={pinned} markedUnread={marked} {...(unread ? { unread } : {})}
      organizeFor={(id) => ({ pinned: pinned.has(id), setPinned: (on) => { flag(setPinned, id, on); }, markedUnread: marked.has(id), setMarkedUnread: (on) => { flag(setMarked, id, on); } })} />
  );
}
const menuOf = (name: string) => screen.getByRole("dialog", { name });
const axeRules = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };

describe("pinned chats and marked unread", () => {
  it("puts pinned chats first and keeps the order within each part", () => {
    expect(pinnedFirst(rows, new Set([asConversationId("cy"), asConversationId("bob")])).map((r) => r.displayName)).toEqual(["Bob", "Cy", "Ann"]);
    expect(pinnedFirst(rows, new Set())).toBe(rows);
  });

  it("opens the row menu by right click, pins and unpins, and opens no chat", async () => {
    onSelect.mockClear();
    const user = userEvent.setup();
    const { container } = render(<List />);
    fireEvent.contextMenu(screen.getByRole("option", { name: /Cy/ }));
    expect((await axe.run(container, axeRules)).violations).toEqual([]);
    await user.click(within(menuOf("Cy")).getByRole("button", { name: "Pin" }));
    expect(names()).toEqual(["Cy", "Ann", "Bob"]);
    expect(screen.getByRole("option", { name: /Cy.*Pinned/ })).toBeTruthy();
    fireEvent.contextMenu(screen.getByRole("option", { name: /Cy/ }));
    await user.click(within(menuOf("Cy")).getByRole("button", { name: "Unpin" }));
    expect(names()).toEqual(["Ann", "Bob", "Cy"]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("is reached by keyboard, and the keyboard stays on the chat that moved", async () => {
    const user = userEvent.setup();
    render(<List />);
    screen.getByRole("listbox").focus();
    await user.keyboard("{ArrowDown}{Shift>}{F10}{/Shift}");
    await user.click(within(menuOf("Bob")).getByRole("button", { name: "Pin" }));
    expect(names()).toEqual(["Bob", "Ann", "Cy"]);
    expect(screen.getByRole("listbox").getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { name: /Bob/ }).id);
    await user.keyboard("{ContextMenu}");
    await user.click(within(menuOf("Bob")).getByRole("button", { name: "Mark as unread" }));
    expect(screen.getByRole("option", { name: /Bob.*Marked as unread/ }).getAttribute("data-unread")).toBe("true");
    await user.keyboard("{ContextMenu}");
    await user.click(within(menuOf("Bob")).getByRole("button", { name: "Mark as read" }));
    expect(screen.queryByText("Marked as unread")).toBeNull();
  });

  it("offers no Mark as unread for a chat with new messages", () => {
    render(<List unread={new Map([[asConversationId("ann"), 2]])} />);
    fireEvent.contextMenu(screen.getByRole("option", { name: /Ann/ }));
    expect(within(menuOf("Ann")).queryByRole("button", { name: /Mark as/ })).toBeNull();
  });

  it("opens the menu on press and hold, and the lift does not open the chat; a scroll opens nothing", () => {
    vi.useFakeTimers();
    try {
      onSelect.mockClear();
      render(<List />);
      const ann = screen.getByRole("option", { name: /Ann/ });
      const touch = { button: 0, pointerType: "touch", isPrimary: true, clientX: 10, clientY: 10 };
      fireEvent.pointerDown(ann, touch);
      fireEvent.pointerMove(ann, { ...touch, clientY: 60 });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.pointerDown(ann, touch);
      act(() => { vi.advanceTimersByTime(1000); });
      expect(menuOf("Ann")).toBeTruthy();
      fireEvent.pointerUp(ann, touch);
      fireEvent.click(ann);
      expect(onSelect).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("the chat's details offer the same two, and leave the chat after marking it unread", async () => {
    const done: string[] = [];
    const organize = { pinned: false, setPinned: (on: boolean) => { done.push(`pin ${String(on)}`); }, markedUnread: false, setMarkedUnread: (on: boolean) => { done.push(`unread ${String(on)}`); } };
    render(<OrganizeRow organize={organize} copy={testCopy.contact.organize} onMarkedUnread={() => { done.push("left"); }} />);
    await userEvent.click(screen.getByRole("button", { name: "Pin to top" }));
    await userEvent.click(screen.getByRole("button", { name: "Mark as unread" }));
    expect(done).toEqual(["pin true", "unread true", "left"]);
  });
});

describe("mention mark (ADR-0393)", () => {
  it("shows on a muted group's row, and only there", () => {
    const ann = asConversationId("ann");
    render(<ConversationList conversations={rows} selectedId={null} onSelect={onSelect} copy={testCopy} muted={new Set([ann])} mentioned={new Set([ann])} />);
    expect(screen.getAllByRole("option").map((o) => o.textContent.includes("You were mentioned"))).toEqual([true, false, false]);
  });
});

describe("a chat in the list is swiped", () => {
  /** jsdom may have no PointerEvent: without one the events carry no pointer type or position. */
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number; readonly pointerType: string; readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.pointerType = init.pointerType ?? "touch"; this.isPrimary = init.isPrimary ?? true; }
  }
  beforeEach(() => { vi.stubGlobal("PointerEvent", TestPointerEvent); });
  afterEach(() => { vi.unstubAllGlobals(); });

  const swipe = (name: RegExp, dx: number, pointerType = "touch"): void => {
    const el = screen.getByRole("option", { name });
    const at = (x: number) => ({ button: 0, pointerId: 1, pointerType, isPrimary: true, clientX: x, clientY: 100 });
    fireEvent.pointerDown(el, at(200));
    fireEvent.pointerMove(el, at(200 + dx / 2));
    fireEvent.pointerMove(el, at(200 + dx));
    fireEvent.pointerUp(el, at(200 + dx));
    fireEvent.click(el);
  };

  it("toward the end of the line pins, without opening the chat; a mouse drag does nothing", () => {
    onSelect.mockClear();
    render(<List />);
    swipe(/Cy/, 90);
    expect(names()).toEqual(["Cy", "Ann", "Bob"]);
    expect(onSelect).not.toHaveBeenCalled();
    swipe(/Bob/, 90, "mouse");
    expect(names()).toEqual(["Cy", "Ann", "Bob"]);
  });

  it("toward the start archives, and the row menu offers the same", async () => {
    const set = vi.fn();
    const user = userEvent.setup();
    render(<ConversationList conversations={rows} selectedId={null} onSelect={onSelect} copy={testCopy}
      organizeFor={() => ({ pinned: false, setPinned: () => undefined, markedUnread: false, setMarkedUnread: () => undefined, archive: { archived: false, set } })} />);
    swipe(/Ann/, -90);
    expect(set).toHaveBeenCalledWith(true);
    fireEvent.contextMenu(screen.getByRole("option", { name: /Bob/ }));
    await user.click(within(menuOf("Bob")).getByRole("button", { name: "Archive" }));
    expect(set).toHaveBeenCalledTimes(2);
  });
});
