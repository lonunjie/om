// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { Composer, ConversationView, type ConversationServices, type ReplyTarget } from "./index";
import { EmojiUseContext } from "./emojiUse";
import { DEFAULT_REACTIONS } from "./reactions";
import { HOLD_MS, SWIPE_COMMIT_PX } from "./touchActions";

/** jsdom has no PointerEvent: without this the events carry no pointer type, id or position. */
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "touch";
    this.isPrimary = init.isPrimary ?? true;
  }
}

const screenKind = (touch: boolean): void => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: touch && query === "(hover: none)", addEventListener: () => {}, removeEventListener: () => {} }));
};

beforeEach(() => { vi.stubGlobal("PointerEvent", TestPointerEvent); screenKind(true); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const ME = asProfileId("me");
const CONV = asConversationId("conv-1");

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({
    profileId: ME, label: "Me",
    conversations: [{
      id: CONV, personId: asPersonId("maria"), displayName: "Maria",
      messages: [
        { text: "Dinner at seven?", direction: "incoming" },
        { text: "Sounds good", direction: "incoming", replyTo: 0 },
      ],
    }],
  });
  const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
  return { h, services };
}

function Screen({ services, onCopyText }: { readonly services: ConversationServices; readonly onCopyText?: (text: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState("");
  const [reply, setReply] = useState<ReplyTarget | null>(null);
  return (
    <ConversationView
      services={services} conversationId={CONV} copy={testCopy} onReply={setReply} replyingTo={reply?.messageId ?? null} onCopyText={onCopyText}
      footer={<Composer services={services} conversationId={CONV} copy={testCopy} peerName="Maria" draft={draft} onDraftChange={setDraft} replyTo={reply} onCancelReply={() => { setReply(null); }} />}
    />
  );
}

/** The bubble that holds this text (the quote of a reply repeats the original's text, so the first match is the original). */
const bubble = async (text: string): Promise<HTMLElement> => {
  const found = (await screen.findAllByText(text))[0] as HTMLElement;
  return found.closest(".om-conv-view__bubble") as HTMLElement;
};
const tap = (el: HTMLElement): void => {
  fireEvent.pointerDown(el, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(el, { clientX: 100, clientY: 100 });
  fireEvent.click(el);
};
const swipe = (el: HTMLElement, dx: number, dy = 0, from = 100): void => {
  fireEvent.pointerDown(el, { clientX: from, clientY: 100 });
  fireEvent.pointerMove(el, { clientX: from + dx / 2, clientY: 100 + dy / 2 });
  fireEvent.pointerMove(el, { clientX: from + dx, clientY: 100 + dy });
  fireEvent.pointerUp(el, { clientX: from + dx, clientY: 100 + dy });
};
const menu = (): HTMLElement | null => screen.queryByRole("dialog", { name: "Message options" });
const rows = (dialog: HTMLElement): readonly string[] => within(within(dialog).getByRole("list")).getAllByRole("button").map((b) => b.textContent);

describe("message actions on a touch screen (ADR-UIUX-0021)", () => {
  it("a mouse click or drag opens nothing from the message itself", async () => {
    screenKind(false);
    const { services } = setup();
    render(<Screen services={services} />);
    const el = await bubble("Dinner at seven?");
    fireEvent.pointerDown(el, { clientX: 100, clientY: 100, pointerType: "mouse" });
    fireEvent.pointerMove(el, { clientX: 100 + SWIPE_COMMIT_PX + 10, clientY: 100, pointerType: "mouse" });
    fireEvent.pointerUp(el, { clientX: 100 + SWIPE_COMMIT_PX + 10, clientY: 100, pointerType: "mouse" });
    fireEvent.click(el);
    expect(menu()).toBeNull();
    expect(screen.queryByText("Replying to Maria")).toBeNull();
    expect(el.hasAttribute("data-finger")).toBe(false);
  });

  it("a finger on a screen that can hover (a touch laptop) gets the same gestures", async () => {
    screenKind(false);
    const { services } = setup();
    render(<Screen services={services} />);
    const el = await bubble("Dinner at seven?");
    swipe(el, SWIPE_COMMIT_PX + 10);
    expect(screen.getByText("Replying to Maria")).toBeTruthy();
    tap(el);
    expect(menu()).not.toBeNull();
    expect(el.hasAttribute("data-finger")).toBe(true);
  });

  it("a right click opens the same menu, with its shortcuts, and Shift keeps the browser's", async () => {
    screenKind(false);
    const { services } = setup();
    render(<Screen services={services} onCopyText={() => Promise.resolve(true)} />);
    const el = await bubble("Dinner at seven?");
    fireEvent.pointerDown(el, { button: 2, pointerType: "mouse" });
    expect(fireEvent.contextMenu(el, { shiftKey: true })).toBe(true);
    expect(menu()).toBeNull();
    expect(fireEvent.contextMenu(el)).toBe(false);
    const dialog = menu() as HTMLElement;
    expect(within(dialog).getByRole("button", { name: "Reply" }).getAttribute("aria-keyshortcuts")).toBe("R");
    expect(await axeViolations(dialog)).toEqual([]);
  });

  it("the keyboard moves between messages, opens the menu and runs an action by its letter", async () => {
    screenKind(false);
    const { services } = setup();
    render(<Screen services={services} />);
    const first = (await bubble("Dinner at seven?")).closest("li") as HTMLElement;
    const last = (await bubble("Sounds good")).closest("li") as HTMLElement;
    // One Tab stop: the newest message.
    expect([first.tabIndex, last.tabIndex]).toEqual([-1, 0]);
    act(() => { last.focus(); });
    fireEvent.keyDown(last, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Enter" });
    expect(document.activeElement).toBe(within(menu() as HTMLElement).getByRole("button", { name: "Reply" }));
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "r" });
    expect(screen.getByText("Replying to Maria")).toBeTruthy();
    // Typing the same letter in the writing box is only typing.
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });

  it("Up in an empty writing box edits your last message", async () => {
    screenKind(false);
    const { services } = setup();
    render(<Screen services={services} />);
    const box = await screen.findByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "See you there" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("button", { name: "Edit: See you there" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect((screen.getByRole("textbox", { name: testCopy.change.editLabel }) as HTMLTextAreaElement).value).toBe("See you there");
  });

  it("a tap opens the message's menu, the same actions as its buttons, and Reply starts a quote", async () => {
    const { services } = setup();
    render(<Screen services={services} onCopyText={() => Promise.resolve(true)} />);
    tap(await bubble("Dinner at seven?"));
    const dialog = menu() as HTMLElement;
    expect(rows(dialog)).toEqual(["Reply", "Forward", "Copy text", "Info", "Select", "Report", "Delete"]);
    expect(within(dialog).getByRole("group", { name: testCopy.react.picker })).toBeTruthy();
    expect(await axeViolations(dialog)).toEqual([]);
    // The buttons are still in the page for screen readers and keyboards.
    expect(screen.getAllByRole("button", { name: "Reply: Dinner at seven?" })).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Reply" }));
    expect(menu()).toBeNull();
    expect(screen.getByText("Replying to Maria")).toBeTruthy();
  });

  it("your own message also offers Edit and Delete, and Delete still asks first", async () => {
    const { services } = setup();
    render(<Screen services={services} />);
    // Sent through the composer, so it is really ours (a seeded message has no send behind it).
    fireEvent.change(await screen.findByRole("textbox", { name: "Message" }), { target: { value: "See you there" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const remove = await screen.findByRole("button", { name: "Delete: See you there" });
    tap(remove.closest(".om-conv-view__row")?.querySelector(".om-conv-view__bubble") as HTMLElement);
    const dialog = menu() as HTMLElement;
    expect(rows(dialog)).toEqual(["Reply", "Forward", "Edit", "Info", "Select", "Delete"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("group", { name: testCopy.change.deleteTitle })).toBeTruthy();
    expect(screen.getByText("See you there")).toBeTruthy();
  });

  it("a reaction picked in the menu lands on the message", async () => {
    const { services } = setup();
    render(<Screen services={services} />);
    tap(await bubble("Dinner at seven?"));
    fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: testCopy.react.set("👍") }));
    expect(menu()).toBeNull();
    expect(await screen.findByRole("button", { name: testCopy.react.chip("👍", 1, true) })).toBeTruthy();
  });

  it("press and hold opens the menu without clicking through, and puts the keyboard away", async () => {
    const { services } = setup();
    render(<Screen services={services} />);
    const el = await bubble("Dinner at seven?");
    const box = screen.getByRole("textbox", { name: "Message" });
    box.focus();
    vi.useFakeTimers();
    fireEvent.pointerDown(el, { clientX: 100, clientY: 100 });
    await act(async () => { await vi.advanceTimersByTimeAsync(HOLD_MS - 50); });
    expect(menu()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(60); });
    expect(menu()).not.toBeNull();
    expect(document.activeElement).not.toBe(box);
    // Lifting the finger is cancelled, so the browser draws no click onto whatever the menu put there.
    expect(fireEvent.touchEnd(el)).toBe(false);
  });

  it("a finger that moves before the hold time is scrolling, not holding", async () => {
    const { services } = setup();
    render(<Screen services={services} />);
    const el = await bubble("Dinner at seven?");
    vi.useFakeTimers();
    fireEvent.pointerDown(el, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(el, { clientX: 101, clientY: 140 });
    await act(async () => { await vi.advanceTimersByTimeAsync(HOLD_MS * 2); });
    fireEvent.pointerUp(el, { clientX: 101, clientY: 140 });
    fireEvent.click(el);
    expect(menu()).toBeNull();
    expect(screen.queryByText("Replying to Maria")).toBeNull();
  });

  it("a swipe past the mark replies; the bubble follows the finger and settles back", async () => {
    const { services } = setup();
    render(<Screen services={services} />);
    const el = await bubble("Dinner at seven?");
    fireEvent.pointerDown(el, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(el, { clientX: 100 + SWIPE_COMMIT_PX, clientY: 102 });
    expect(el.style.transform).toBe(`translateX(${String(SWIPE_COMMIT_PX)}px)`);
    expect(el.hasAttribute("data-armed")).toBe(true);
    fireEvent.pointerUp(el, { clientX: 100 + SWIPE_COMMIT_PX, clientY: 102 });
    fireEvent.click(el);
    expect(el.style.transform).toBe("");
    expect(screen.getByText("Replying to Maria")).toBeTruthy();
    expect(menu()).toBeNull();
  });

  it.each([
    ["too short", SWIPE_COMMIT_PX - 10, 0, 100],
    ["too short toward the start", -(SWIPE_COMMIT_PX - 10), 0, 100],
    ["mostly up or down", SWIPE_COMMIT_PX, SWIPE_COMMIT_PX + 40, 100],
    ["from the screen edge, which belongs to Back", SWIPE_COMMIT_PX + 20, 0, 5],
  ])("a swipe that is %s does nothing", async (_why, dx, dy, from) => {
    const { services } = setup();
    render(<Screen services={services} />);
    const el = await bubble("Dinner at seven?");
    swipe(el, dx, dy, from);
    fireEvent.click(el);
    expect(screen.queryByText("Replying to Maria")).toBeNull();
    expect(menu()).toBeNull();
    expect(el.style.transform).toBe("");
  });

  it("a tap on something inside the message does its own job, and a tap while typing only puts the keyboard away", async () => {
    const { services } = setup();
    render(<Screen services={services} />);
    tap(await screen.findByRole("button", { name: /Go to the original message/ }));
    expect(menu()).toBeNull();
    const el = await bubble("Dinner at seven?");
    screen.getByRole("textbox", { name: "Message" }).focus();
    fireEvent.pointerDown(el, { clientX: 100, clientY: 100 });
    fireEvent.pointerUp(el, { clientX: 100, clientY: 100 });
    fireEvent.click(el);
    expect(menu()).toBeNull();
  });

  it("Copy text hands over the message and says whether it worked", async () => {
    const { services } = setup();
    const copy = vi.fn<(text: string) => Promise<boolean>>(() => Promise.resolve(true));
    const view = render(<Screen services={services} onCopyText={copy} />);
    tap(await bubble("Dinner at seven?"));
    fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: "Copy text" }));
    expect(copy).toHaveBeenCalledWith("Dinner at seven?");
    await waitFor(() => { expect(screen.getByText(testCopy.messageActions.copied)).toBeTruthy(); });
    view.rerender(<Screen services={services} onCopyText={() => Promise.resolve(false)} />);
    tap(await bubble("Dinner at seven?"));
    fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: "Copy text" }));
    await waitFor(() => { expect(screen.getByText(testCopy.messageActions.copyFailed)).toBeTruthy(); });
  });

  it("a swipe toward the start of the line shows the message's details", async () => {
    const { services } = setup();
    render(<Screen services={services} />);
    const el = await bubble("Dinner at seven?");
    fireEvent.pointerDown(el, { clientX: 200, clientY: 100 });
    fireEvent.pointerMove(el, { clientX: 200 - SWIPE_COMMIT_PX, clientY: 102 });
    expect(el.style.transform).toBe(`translateX(-${String(SWIPE_COMMIT_PX)}px)`);
    expect(el.getAttribute("data-swiping")).toBe("details");
    fireEvent.pointerUp(el, { clientX: 200 - SWIPE_COMMIT_PX, clientY: 102 });
    fireEvent.click(el);
    expect(el.style.transform).toBe("");
    const info = screen.getByRole("dialog", { name: testCopy.info.title });
    expect(info.textContent).toContain("Maria");
    expect(menu()).toBeNull();
    expect(screen.queryByText("Replying to Maria")).toBeNull();
  });

  it("the lifted message cannot be pressed, the one under it is hidden, and Escape puts it back", async () => {
    const { services } = setup();
    render(<Screen services={services} />);
    const el = await bubble("Dinner at seven?");
    tap(el);
    const lifted = (menu() as HTMLElement).querySelector(".om-conv-view__bubble") as HTMLElement;
    expect(lifted.textContent).toContain("Dinner at seven?");
    expect(lifted.id).toBe("");
    expect(lifted.hasAttribute("data-touch")).toBe(false);
    expect(el.style.visibility).toBe("hidden");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menu()).toBeNull();
    expect(el.style.visibility).toBe("");
  });

  it("holding a word selects it, a tap on another stretches the selection, and Copy selected copies only that", async () => {
    // jsdom lays nothing out: each word is given a box 40px wide, in the order the words come.
    const boxes = (range: Range): DOMRect[] => {
      const text = range.startContainer.textContent ?? "";
      if (range.startContainer.nodeType !== Node.TEXT_NODE || (range.startOffset === 0 && range.endOffset === text.length)) return [new DOMRect(0, 0, 1000, 20)];
      return [new DOMRect(text.slice(0, range.startOffset).split(" ").length * 40 - 40, 0, 40, 20)];
    };
    const had = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value(this: Range) { return boxes(this); } });
    try {
      const { services } = setup();
      const copy = vi.fn<(text: string) => Promise<boolean>>(() => Promise.resolve(true));
      render(<Screen services={services} onCopyText={copy} />);
      const el = await bubble("Dinner at seven?");
      vi.useFakeTimers();
      fireEvent.pointerDown(el, { clientX: 50, clientY: 10 });
      await act(async () => { await vi.advanceTimersByTimeAsync(HOLD_MS + 10); });
      vi.useRealTimers();
      expect(document.getSelection()?.toString()).toBe("at");
      const dialog = menu() as HTMLElement;
      expect(within(dialog).getByRole("button", { name: "Copy selected" })).toBeTruthy();
      fireEvent.click(dialog.querySelector(".om-richtext__p") as HTMLElement, { clientX: 90, clientY: 10 });
      expect(document.getSelection()?.toString()).toBe("at seven");
      fireEvent.click(within(dialog).getByRole("button", { name: "Copy selected" }));
      expect(copy).toHaveBeenCalledWith("at seven");
      expect(menu()).toBeNull();
      tap(el);
      fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: "Select all" }));
      expect(document.getSelection()?.toString()).toBe("Dinner at seven?");
    } finally {
      if (had === undefined) delete (Range.prototype as { getClientRects?: unknown }).getClientRects; else Object.defineProperty(Range.prototype, "getClientRects", had);
    }
  });

  it("the person's own emoji sit under the common ones, and a reaction is remembered", async () => {
    const { services } = setup();
    const record = vi.fn<(emoji: string) => void>();
    render(<EmojiUseContext.Provider value={{ history: [{ k: "\u{1F525}", s: 3, at: 1000 }], record, clear: () => {} }}><Screen services={services} /></EmojiUseContext.Provider>);
    tap(await bubble("Dinner at seven?"));
    const group = within(menu() as HTMLElement).getByRole("group", { name: testCopy.react.picker });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual([...DEFAULT_REACTIONS, "\u{1F525}", ""]);
    fireEvent.click(within(group).getByRole("button", { name: testCopy.react.set("\u{1F525}") }));
    expect(record).toHaveBeenCalledWith("\u{1F525}");
    expect(await screen.findByRole("button", { name: testCopy.react.chip("\u{1F525}", 1, true) })).toBeTruthy();
  });
});
