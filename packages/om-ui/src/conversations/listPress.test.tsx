// @vitest-environment jsdom
// A message arriving while a row is pressed must not move another row under the pointer: the tap would be lost or open the wrong chat.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asPersonId, type ConversationSummary } from "@om/platform-api";
import { testCopy } from "./__fixtures__/copy";
import { ConversationList } from "./index";

afterEach(cleanup);

const row = (id: string, displayName: string, lastMessageAt: number | null): ConversationSummary => ({ id: asConversationId(id), personId: asPersonId(id), displayName, lastMessageAt, notices: [], relationship: "active" });
const bob = row("bob", "Bob", null);
const club = row("club", "Chess club", null);
const names = (): string[] => screen.getAllByRole("option").map((o) => o.querySelector("bdi")?.textContent ?? "");

/** The list before a message arrives, and after it has moved the group to the top. */
function setup() {
  const onSelect = vi.fn();
  const list = (conversations: readonly ConversationSummary[]) => <ConversationList conversations={conversations} selectedId={null} onSelect={onSelect} copy={testCopy} />;
  const view = render(list([bob, club]));
  const arrive = (extra: readonly ConversationSummary[] = []) => { view.rerender(list([...extra, { ...club, lastMessageAt: 1 }, bob])); };
  return { onSelect, arrive, pressed: screen.getByRole("option", { name: /Chess club/ }) };
}

describe("a press on a chat row", () => {
  it("keeps the rows where they are until the tap is done, then shows the new order", () => {
    const { onSelect, arrive, pressed } = setup();
    fireEvent.pointerDown(pressed, { button: 0 });
    arrive([row("new", "Dana", 2)]);
    expect(names()).toEqual(["Bob", "Chess club", "Dana"]);
    fireEvent.pointerUp(pressed);
    expect(names()).toEqual(["Bob", "Chess club", "Dana"]);
    fireEvent.click(pressed);
    expect(onSelect).toHaveBeenCalledWith("club");
    expect(names()).toEqual(["Dana", "Chess club", "Bob"]);
  });

  it("is over when it turns into a scroll, or when no click follows the lift", () => {
    vi.useFakeTimers();
    try {
      const { arrive, pressed } = setup();
      fireEvent.pointerDown(pressed, { button: 0 });
      arrive();
      act(() => { fireEvent.pointerCancel(pressed); });
      expect(names()).toEqual(["Chess club", "Bob"]);
      fireEvent.pointerDown(screen.getByRole("option", { name: /Bob/ }), { button: 0 });
      arrive([row("new", "Dana", 2)]);
      fireEvent.pointerUp(document.body);
      expect(names()).toEqual(["Chess club", "Bob", "Dana"]);
      act(() => { vi.runAllTimers(); });
      expect(names()).toEqual(["Dana", "Chess club", "Bob"]);
    } finally { vi.useRealTimers(); }
  });
});
