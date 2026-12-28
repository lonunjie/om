// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asPersonId, asProfileId, type CoreIntent } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { ScheduleForm } from "./Schedule";
import { MAX_SCHEDULED_CHARS } from "./scheduledSend";
import { useConversationDigests } from "./hooks";
import { Composer, ScheduledList, scheduledOperationId, useScheduledSender, type ConversationServices, type ReplyTarget, type ScheduleControl, type ScheduledItem } from "./index";

afterEach(cleanup);
const ME = asProfileId("me");
const CONV = asConversationId("conv-1");

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: CONV, personId: asPersonId("maria"), displayName: "Maria", messages: [] }] });
  return { h, services: { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) } satisfies ConversationServices };
}
const item = (id: string, text: string, dueAt: number, conversationId = CONV): ScheduledItem => ({ id, conversationId, text, dueAt, createdAt: 0 });

function Releasing({ services, initial, now }: { readonly services: ConversationServices; readonly initial: readonly ScheduledItem[]; readonly now: () => number }) {
  const [items, setItems] = useState(initial);
  const sender = useScheduledSender({ services, items, onItems: setItems, now, intervalMs: 20 });
  return <p data-testid="left">{items.map((i) => i.id).join(",")}|{sender.notices.map((n) => `${n.kind}:${n.text}`).join(",")}</p>;
}

describe("scheduled send", () => {
  it("a scheduled message going out does not count as a reply, so what arrived before it stays unread; one written now does", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: CONV, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "are you there?", direction: "incoming" }] }] });
    const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
    const ids = [CONV];
    const digest = renderHook(() => useConversationDigests(services, ids));
    render(<Releasing services={services} now={() => 10_000} initial={[item("a", "happy birthday", 9_900)]} />);
    await waitFor(() => { expect(digest.result.current.get(CONV)?.lastText).toBe("happy birthday"); });
    expect(digest.result.current.get(CONV)?.answeredUpTo).toBeUndefined();
    const r = services.registry.resolve({ actionId: "send-message", params: { conversationId: CONV, text: "yes" }, ctx: services.ctx, origin: "direct" });
    if (r.status !== "intent") throw new Error(r.status);
    await h.dispatch(r.intent);
    await waitFor(() => { expect(digest.result.current.get(CONV)?.answeredUpTo).toBeDefined(); });
  });

  it("sends a due item as an ordinary message once, keeps one that is not due, and says nothing when it was on time", async () => {
    const { h, services } = setup();
    render(<Releasing services={services} now={() => 10_000} initial={[item("a", "on time", 9_900), item("b", "tomorrow", 90_000_000)]} />);
    await waitFor(async () => { expect((await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV })).timeline.map((i) => i.text)).toEqual(["on time"]); });
    await waitFor(() => { expect(screen.getByTestId("left").textContent).toBe("b|"); });
    await new Promise((r) => setTimeout(r, 80));
    expect((await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV })).timeline).toHaveLength(1);
  });

  it("an item that went out long after its time is marked sent late for its owner; one that can no longer be sent is dropped with a notice", async () => {
    const { h, services } = setup();
    render(<Releasing services={services} now={() => 10_000_000} initial={[item("late", "was due", 1_000), item("gone", "nowhere", 2_000, asConversationId("no-such-chat"))]} />);
    await waitFor(() => { expect(screen.getByTestId("left").textContent).toBe("|late:was due,dropped:nowhere"); });
    expect((await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV })).timeline.map((i) => i.text)).toEqual(["was due"]);
  });

  it("one cancelled while an earlier one is still going out is not sent", async () => {
    const { h, services } = setup();
    let let_go = (): void => undefined;
    const held = new Promise<void>((r) => { let_go = r; });
    const sent: string[] = [];
    const slow: ConversationServices = { ...services, client: Object.assign(Object.create(h) as typeof h, {
      dispatch: async (intent: CoreIntent) => { sent.push(intent.operationId); await held; return h.dispatch(intent); },
    }) };
    let set: (next: readonly ScheduledItem[]) => void = () => undefined;
    function Queue() {
      const [items, setItems] = useState<readonly ScheduledItem[]>([item("a", "first", 9_000), item("b", "second", 9_500)]);
      set = setItems;
      useScheduledSender({ services: slow, items, onItems: setItems, now: () => 10_000, intervalMs: 20 });
      return <p data-testid="left">{items.map((i) => i.id).join(",")}</p>;
    }
    render(<Queue />);
    await waitFor(() => { expect(sent).toHaveLength(1); });
    act(() => { set([item("a", "first", 9_000)]); });
    let_go();
    await waitFor(() => { expect(screen.getByTestId("left").textContent).toBe(""); });
    await new Promise((r) => setTimeout(r, 80));
    expect(sent).toEqual([scheduledOperationId({ id: "a" })]);
    expect((await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV })).timeline.map((i) => i.text)).toEqual(["first"]);
  });

  it("the composer schedules the draft at a chosen time, says what the device must be doing, and lists, edits and cancels it", async () => {
    const { services } = setup();
    let items: readonly ScheduledItem[] = [];
    const control = (set: (n: readonly ScheduledItem[]) => void): ScheduleControl => ({
      copy: testCopy.schedule, items, notices: [], now: () => 1_000_000, dismiss: () => undefined,
      add: (conversationId, text, dueAt) => { items = [...items, item("n1", text, dueAt, asConversationId(conversationId))]; set(items); },
      cancel: (id) => { items = items.filter((x) => x.id !== id); set(items); },
    });
    function Screen() {
      const [, setN] = useState(0);
      const [draft, setDraft] = useState("");
      return <Composer services={services} conversationId={CONV} copy={testCopy} peerName="Maria" draft={draft} onDraftChange={setDraft} schedule={control(() => { setN((n) => n + 1); })} />;
    }
    const { container } = render(<Screen />);
    const box = await screen.findByRole("textbox", { name: "Message" });
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Schedule for later" }).hasAttribute("disabled")).toBe(true);
    await userEvent.keyboard("{Escape}");
    await userEvent.type(box, "happy birthday");
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule for later" }));
    const form = screen.getByRole("form", { name: "Schedule this message" });
    expect(form.textContent).toContain("only while OM is open on this device");
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
    expect(items).toHaveLength(1);
    expect(items[0]?.text).toBe("happy birthday");
    expect((box as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByRole("region", { name: "Scheduled messages" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Edit scheduled message: happy birthday" }));
    expect((box as HTMLTextAreaElement).value).toBe("happy birthday");
    expect(items).toHaveLength(0);
    // Taken back while other words are typed: both are kept.
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule for later" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
    await userEvent.type(box, "see you");
    await userEvent.click(screen.getByRole("button", { name: "Edit scheduled message: happy birthday" }));
    expect((box as HTMLTextAreaElement).value).toBe("see you\nhappy birthday");
  });

  it("seals a held message's files only when its time comes, and drops it with the files' names when they are gone (ADR-0423)", async () => {
    const { services } = setup();
    const sealed: string[] = [];
    const sent: Readonly<Record<string, unknown>>[] = [];
    const filing: ConversationServices = {
      ...services,
      registry: Object.assign(Object.create(services.registry) as typeof services.registry, { resolve: (r: { actionId: string; params: Readonly<Record<string, unknown>> }) => { sent.push({ actionId: r.actionId, ...r.params }); return { status: "refused" }; } }),
      client: Object.assign(Object.create(services.client) as typeof services.client, { attachments: { prepare: (_: unknown, bytes: Uint8Array) => { sealed.push(String(bytes[0])); return Promise.resolve({ ok: true, blobId: `b${String(bytes[0])}` }); } } }),
    };
    const held = (id: string, name: string): ScheduledItem => ({ ...item(id, "", 9_900), files: [{ kind: "voice", name, mediaType: "audio/webm", size: 1, durationMs: 1000 }] });
    function Queue() {
      const [items, setItems] = useState<readonly ScheduledItem[]>([held("a", "note.webm"), held("b", "lost.webm")]);
      const sender = useScheduledSender({ services: filing, items, onItems: setItems, now: () => 10_000, intervalMs: 20, loadFiles: (i) => Promise.resolve(i.id === "a" ? [new Uint8Array([7])] : null) });
      return <p data-testid="left">{items.length}|{sender.notices.map((n) => `${n.kind}:${n.text}`).join(",")}</p>;
    }
    render(<Queue />);
    await waitFor(() => { expect(screen.getByTestId("left").textContent).toBe("0|dropped:note.webm,dropped:lost.webm"); });
    expect(sealed).toEqual(["7"]);
    expect(sent).toEqual([{ actionId: "send-attachments", conversationId: CONV, text: "", attachments: [{ blobId: "b7", voiceNote: {} }] }]);
  });

  it("lists nothing for another chat", () => {
    const control: ScheduleControl = { copy: testCopy.schedule, items: [item("x", "hi", 5)], notices: [], now: () => 0, add: () => undefined, cancel: () => undefined, dismiss: () => undefined };
    const { container } = render(<ScheduledList control={control} conversationId="other" onEdit={() => undefined} />);
    expect(container.textContent).toBe("");
  });
});

/** A crash is modelled as: unmount, then mount again with whatever the sealed queue held at that moment (`stored`). */
function Crashy({ services, stored, persist, now }: { readonly services: ConversationServices; readonly stored: readonly ScheduledItem[]; readonly persist: (next: readonly ScheduledItem[]) => void; readonly now: () => number }) {
  const [items, setItems] = useState(stored);
  useScheduledSender({ services, items, onItems: (next) => { persist(next); setItems(next); }, now, intervalMs: 20 });
  return <p data-testid="queue">{items.map((i) => i.id).join(",")}</p>;
}
const sentTexts = async (h: ReturnType<typeof setup>["h"], services: ConversationServices) => (await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV })).timeline.map((i) => i.text);

describe("scheduled send: crash cuts", () => {
  it("crash before the dispatch: the restart sends it once", async () => {
    const { h, services } = setup();
    const stored = [item("s1", "once", 100)];
    render(<Crashy services={services} stored={stored} persist={() => undefined} now={() => 10_000} />);
    await waitFor(async () => { expect(await sentTexts(h, services)).toEqual(["once"]); });
    await new Promise((r) => setTimeout(r, 80));
    expect(await sentTexts(h, services)).toEqual(["once"]);
  });

  it("crash after the dispatch and before the item left the queue: the restart repeats the same operation and nothing is sent twice", async () => {
    const { h, services } = setup();
    const stored = [item("s1", "once", 100)]; // the removal never reached the sealed store
    const first = render(<Crashy services={services} stored={stored} persist={() => undefined} now={() => 10_000} />);
    await waitFor(async () => { expect(await sentTexts(h, services)).toEqual(["once"]); });
    first.unmount(); // the crash
    h.simulateRestart();
    let persisted: readonly ScheduledItem[] = stored;
    render(<Crashy services={{ ...services, ctx: h.contextFor(ME) }} stored={stored} persist={(n) => { persisted = n; }} now={() => 20_000} />);
    await waitFor(() => { expect(persisted).toEqual([]); }); // the item was finally released from the queue ...
    expect(await sentTexts(h, services)).toEqual(["once"]); // ... without a second message
  });

  it("crash after the item left the queue: nothing is sent again", async () => {
    const { h, services } = setup();
    let persisted: readonly ScheduledItem[] = [item("s1", "once", 100)];
    const first = render(<Crashy services={services} stored={persisted} persist={(n) => { persisted = n; }} now={() => 10_000} />);
    await waitFor(() => { expect(persisted).toEqual([]); });
    first.unmount();
    h.simulateRestart();
    render(<Crashy services={{ ...services, ctx: h.contextFor(ME) }} stored={persisted} persist={() => undefined} now={() => 20_000} />);
    await new Promise((r) => setTimeout(r, 80));
    expect(await sentTexts(h, services)).toEqual(["once"]);
  });

  it("the operation id is stable for an item and attempt, and a send that needs the person is retried as a new operation", async () => {
    expect(scheduledOperationId({ id: "s1" })).toBe(scheduledOperationId({ id: "s1", attempt: 0 }));
    expect(scheduledOperationId({ id: "s1", attempt: 1 })).not.toBe(scheduledOperationId({ id: "s1" }));
    expect(scheduledOperationId({ id: "s1" })).not.toBe(scheduledOperationId({ id: "s2" }));
    const { h, services } = setup();
    const ops: string[] = [];
    const client = {
      ...h,
      dispatch: (intent: CoreIntent) => { ops.push(intent.operationId); return h.dispatch(intent); },
      observe: (_ctx: unknown, _op: unknown, listener: (o: { kind: "NeedsUserAction"; action: "reauthenticate" }) => void) => { listener({ kind: "NeedsUserAction", action: "reauthenticate" }); return () => undefined; },
    } as unknown as ConversationServices["client"];
    let persisted: readonly ScheduledItem[] = [];
    render(<Crashy services={{ ...services, client }} stored={[item("s1", "later", 100)]} persist={(n) => { persisted = n; }} now={() => 10_000} />);
    await waitFor(() => { expect(persisted[0]?.attempt).toBeGreaterThanOrEqual(1); });
    await waitFor(() => { expect(new Set(ops).size).toBeGreaterThanOrEqual(2); });
    expect(ops[0]).toBe("sched:s1:0");
    expect(ops[1]).toBe("sched:s1:1");
  });

  it("says why a very long message cannot be scheduled", () => {
    const control: ScheduleControl = { copy: testCopy.schedule, items: [], notices: [], now: () => 1000, add: () => undefined, cancel: () => undefined, dismiss: () => undefined };
    render(<ScheduleForm control={control} conversationId={CONV} text={"a".repeat(MAX_SCHEDULED_CHARS + 1)} held={0} onDone={() => undefined} onCancel={() => undefined} />);
    expect(screen.getByRole("alert").textContent).toBe(testCopy.schedule.tooLong);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: testCopy.schedule.confirm }).disabled).toBe(true);
  });
});

describe("a reply held for later (ADR-0418)", () => {
  it("keeps what it answers, brings it back on edit, answers it when it goes, and goes alone once that message is gone", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: CONV, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "dinner?", direction: "incoming" }] }] });
    const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
    const view = () => h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV });
    const asked = (await view()).timeline[0];
    if (asked === undefined) throw new Error("no message");
    const answered = { messageId: asked.messageId, preview: asked.text, hasAttachment: false, outgoing: false };
    let items: readonly ScheduledItem[] = [];
    function Screen() {
      const [draft, setDraft] = useState("");
      const [reply, setReply] = useState<ReplyTarget | null>(answered);
      const [, setN] = useState(0);
      const schedule: ScheduleControl = {
        copy: testCopy.schedule, items, notices: [], now: () => 1_000_000, dismiss: () => undefined,
        add: (conversationId, text, dueAt, extra) => { items = [...items, { ...item(`n${String(items.length + 1)}`, text, dueAt, asConversationId(conversationId)), ...extra }]; setN((n) => n + 1); },
        cancel: (id) => { items = items.filter((x) => x.id !== id); setN((n) => n + 1); },
      };
      return <Composer services={services} conversationId={CONV} copy={testCopy} peerName="Maria" draft={draft} onDraftChange={setDraft} schedule={schedule} replyTo={reply} onCancelReply={() => { setReply(null); }} onRestoreReply={setReply} />;
    }
    render(<Screen />);
    const later = async (): Promise<void> => {
      await userEvent.click(screen.getByRole("button", { name: "More" }));
      await userEvent.click(screen.getByRole("button", { name: "Schedule for later" }));
      await userEvent.click(screen.getByRole("button", { name: "Schedule" }));
    };
    await userEvent.type(await screen.findByRole("textbox", { name: "Message" }), "yes, at eight");
    await later();
    expect(items.map((i) => i.replyTo)).toEqual([asked.messageId]);
    expect(screen.queryByRole("button", { name: testCopy.reply.cancel })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Edit scheduled message: yes, at eight" }));
    expect(await screen.findByRole("button", { name: testCopy.reply.cancel })).toBeDefined();
    await later();
    cleanup();

    render(<Releasing services={services} now={() => 100_000_000_000} initial={[...items, { ...item("x", "still going", 2_000_000), replyTo: "msg-gone" }]} />);
    await waitFor(async () => { expect((await view()).timeline.map((i) => [i.text, i.reply?.messageId])).toEqual([["dinner?", undefined], ["yes, at eight", asked.messageId], ["still going", undefined]]); }, { timeout: 3000 });
  });
});
