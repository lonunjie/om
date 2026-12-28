// @vitest-environment jsdom
import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { Composer, ConversationView, useScheduledSender, type ConversationServices, type ScheduleControl, type ScheduledItem } from "./index";

afterEach(cleanup);
const ME = asProfileId("me");
const CONV = asConversationId("conv-1");
const MARIA = "ab".repeat(32);

function Screen({ services, peerAccount = MARIA }: { readonly services: ConversationServices; readonly peerAccount?: string }) {
  const [draft, setDraft] = useState("");
  return <ConversationView services={services} conversationId={CONV} copy={testCopy} footer={<Composer services={services} conversationId={CONV} copy={testCopy} peerName="Maria" peerAccount={peerAccount} draft={draft} onDraftChange={setDraft} />} />;
}
function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: CONV, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "hello", direction: "incoming" }] }] });
  return { h, services: { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) } satisfies ConversationServices };
}

describe("mentions in the composer", () => {
  it("offers the person after @, inserts the name, and sends the range with the person", async () => {
    const { h, services } = setup();
    const { container } = render(<Screen services={services} />);
    const box = await screen.findByRole("textbox", { name: "Message" });
    await userEvent.type(box, "hi @ma");
    expect(await screen.findByRole("listbox", { name: "People you can mention" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Maria" })).toBeTruthy();
    expect(box.getAttribute("aria-activedescendant")).toBeTruthy();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await userEvent.keyboard("{Enter}");
    expect((box as HTMLTextAreaElement).value).toBe("hi @Maria ");
    await userEvent.type(box, "lunch?");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect((box as HTMLTextAreaElement).value).toBe(""); });
    const view = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV });
    const sent = view.timeline.find((i) => i.text === "hi @Maria lunch?");
    expect(sent?.mentions).toEqual([{ start: 3, end: 9, accountId: MARIA, me: false }]);
    expect(document.querySelector(".om-richtext__mention")?.textContent).toBe("@Maria");
  });

  it("Escape closes the list and a mention whose words were edited away is sent as plain text", async () => {
    const { h, services } = setup();
    render(<Screen services={services} />);
    const box = await screen.findByRole("textbox", { name: "Message" });
    await userEvent.type(box, "@Mar");
    await userEvent.keyboard("{Enter}");
    await userEvent.clear(box);
    await userEvent.type(box, "never mind");
    await userEvent.type(box, "@x");
    expect(await screen.findByRole("option", { name: "Maria" }).catch(() => null)).toBeNull();
    await userEvent.type(box, "{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(async () => { expect((await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV })).timeline.some((i) => i.text === "never mind@x")).toBe(true); });
    const view = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV });
    expect(view.timeline.find((i) => i.text === "never mind@x")?.mentions).toBeUndefined();
  });

  it("a mention in a draft is still a mention after the chat was left and opened again", async () => {
    const { h, services } = setup();
    let draft = "";
    const composer = () => <Composer services={services} conversationId={CONV} copy={testCopy} peerName="Maria" peerAccount={MARIA} draft={draft} onDraftChange={(next) => { draft = next; view.rerender(composer()); }} />;
    let view = render(composer());
    await userEvent.type(screen.getByRole("textbox", { name: "Message" }), "hi @ma");
    await userEvent.keyboard("{Enter}");
    expect(draft).toBe("hi @Maria ");
    view.unmount();
    view = render(composer());
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(draft).toBe(""); });
    const sent = (await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV })).timeline.find((i) => i.text.startsWith("hi @Maria"));
    expect(sent?.mentions).toEqual([{ start: 3, end: 9, accountId: MARIA, me: false }]);
  });

  it("offers no list when the person's account is not known", () => {
    const { services } = setup();
    render(<Composer services={services} conversationId={CONV} copy={testCopy} peerName="Maria" draft="@" onDraftChange={() => undefined} />);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("mentions in a scheduled message (ADR-0418)", () => {
  it("holds who was named, keeps them when taken back to edit, and names them when it goes out", async () => {
    const { h, services } = setup();
    let items: readonly ScheduledItem[] = [];
    function Scheduling() {
      const [draft, setDraft] = useState("");
      const [, setN] = useState(0);
      const schedule: ScheduleControl = {
        copy: testCopy.schedule, items, notices: [], now: () => 1_000_000, dismiss: () => undefined,
        add: (conversationId, text, dueAt, extra) => { items = [...items, { id: `n${String(items.length + 1)}`, conversationId: asConversationId(conversationId), text, dueAt, createdAt: 0, ...extra }]; setN((n) => n + 1); },
        cancel: (id) => { items = items.filter((x) => x.id !== id); setN((n) => n + 1); },
      };
      return <Composer services={services} conversationId={CONV} copy={testCopy} peerName="Maria" peerAccount={MARIA} draft={draft} onDraftChange={setDraft} schedule={schedule} />;
    }
    render(<Scheduling />);
    const box = await screen.findByRole("textbox", { name: "Message" });
    const later = async (): Promise<void> => {
      await userEvent.click(screen.getByRole("button", { name: "More" }));
      await userEvent.click(screen.getByRole("button", { name: "Schedule for later" }));
      await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
    };
    await userEvent.type(box, "hi @ma");
    await userEvent.keyboard("{Enter}");
    await userEvent.type(box, "eight");
    await later();
    expect(items.map((i) => i.mentions)).toEqual([[{ start: 3, end: 9, account: MARIA }]]);
    await userEvent.click(screen.getByRole("button", { name: "Edit scheduled message: hi @Maria eight" }));
    await later();
    expect(items.map((i) => i.mentions)).toEqual([[{ start: 3, end: 9, account: MARIA }]]);
    renderHook(() => useScheduledSender({ services, items, onItems: (next) => { items = next; }, now: () => 100_000_000_000, intervalMs: 20 }));
    await waitFor(async () => {
      const view = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV });
      expect(view.timeline.find((i) => i.text === "hi @Maria eight")?.mentions).toEqual([{ start: 3, end: 9, accountId: MARIA, me: false }]);
    });
  });
});
