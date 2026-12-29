// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asGroupId, asMessageId, asOperationId, asPersonId, asProfileId, type GroupMessageView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "../conversations/__fixtures__/copy";
import { useScheduledSender, type ConversationServices, type ReplyTarget, type ScheduleControl, type ScheduledItem } from "../conversations/index";
import { GroupChat, GroupComposer, groupApiOf, runGroupAction } from "./index";
import { chooseTopic } from "./Topics";
import { digestOfGroup } from "./hooks";
import { groupsTestCopy as copy } from "./__fixtures__/copy";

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

beforeEach(() => {
  vi.stubGlobal("PointerEvent", TestPointerEvent);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)", addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");

async function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  let n = 0;
  const services: ConversationServices = { client: h, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  const inviteId = h.groups.simulateInvite(services.ctx, ANA, "Family");
  await act(async () => { await runGroupAction(services, "group-accept", { inviteId }); });
  const gid = groupApiOf(services)?.list(services.ctx)[0]?.conversationId ?? asGroupId("");
  h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "meet at six");
  const view = (): void => { render(<GroupChat services={services} copy={copy} groupId={gid} chats={[]} onLeft={() => {}} onReply={() => {}} onCopyText={() => Promise.resolve(true)} footer={<p>composer</p>} />); };
  return { h, services, gid, view };
}

const tap = async (text: string): Promise<void> => {
  const el = (await screen.findByText(text)).closest(".om-conv-view__bubble") as HTMLElement;
  fireEvent.pointerDown(el, { clientX: 100, clientY: 100 });
  fireEvent.pointerUp(el, { clientX: 100, clientY: 100 });
  fireEvent.click(el);
};
const menu = (): HTMLElement | null => screen.queryByRole("dialog", { name: "Message options" });
const rows = (): readonly string[] => within(within(menu() as HTMLElement).getByRole("list")).getAllByRole("button").map((b) => b.textContent);

describe("group message actions on a touch screen (ADR-UIUX-0021, ADR-0366)", () => {
  it("offers Pin and, to an admin, Remove for everyone; a removed message offers nothing", async () => {
    const { view } = await setup();
    view();
    await tap("meet at six");
    expect(rows()).toEqual(["Reply", "Reply in thread", "Copy text", "Pin for everyone", "Info", "Select", "Report", "Delete", "Remove for everyone"]);
    fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: "Remove for everyone" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));
    // A removed message offers only clearing it from this device.
    await tap("Removed by a moderator");
    expect(rows()).toEqual(["Select", "Delete"]);
    expect(screen.queryByRole("button", { name: /^(Reply|Copy text|Pin for everyone|Remove for everyone)/ })).toBeNull();
  });

  it("a member who cannot post is offered no Reply and no removal", async () => {
    const { h, services, gid, view } = await setup();
    h.groups.simulateNoAuthority(services.ctx, gid);
    h.groups.simulateSettingChange(services.ctx, gid, "acct-c-ana", { members_may_send: false });
    view();
    await waitFor(() => { expect(screen.getByText("meet at six")).toBeTruthy(); });
    await tap("meet at six");
    expect(rows()).toEqual(["Copy text", "Pin for everyone", "Info", "Select", "Report", "Delete"]);
  });

  it("a swipe toward the start shows who wrote it and when; an emoji of any kind can be picked", async () => {
    const { view } = await setup();
    view();
    const el = (await screen.findByText("meet at six")).closest(".om-conv-view__bubble") as HTMLElement;
    fireEvent.pointerDown(el, { clientX: 200, clientY: 100 });
    fireEvent.pointerMove(el, { clientX: 130, clientY: 100 });
    fireEvent.pointerUp(el, { clientX: 130, clientY: 100 });
    const info = screen.getByRole("dialog", { name: copy.chat.info.title });
    expect(info.textContent).toContain(copy.chat.info.from);
    expect(info.textContent).toContain(copy.chat.info.sent);
    fireEvent.click(within(info).getByRole("button", { name: copy.chat.info.close }));
    await tap("meet at six");
    fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: copy.chat.react.any.more }));
    const any = screen.getByRole("dialog", { name: copy.chat.react.any.title });
    fireEvent.change(within(any).getByRole("textbox", { name: copy.chat.react.any.input }), { target: { value: "\u{1F980}" } });
    expect(await screen.findByRole("button", { name: copy.chat.react.chip("\u{1F980}", 1, true) })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Select picks messages and deletes them from this device alone", async () => {
    const { h, services, gid, view } = await setup();
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "bring bread");
    view();
    await tap("meet at six");
    fireEvent.click(within(menu() as HTMLElement).getByRole("button", { name: "Select" }));
    expect(screen.queryByText("composer")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: copy.chat.select.message("bring bread") }));
    fireEvent.click(screen.getByRole("button", { name: copy.chat.select.delete }));
    fireEvent.click(screen.getByRole("button", { name: copy.chat.select.delete }));
    await waitFor(() => { expect(screen.queryByText("meet at six")).toBeNull(); });
    expect(screen.queryByText("bring bread")).toBeNull();
    expect(screen.getByText("composer")).toBeTruthy();
  });
});

describe("scheduled send in a group (ADR-0414)", () => {
  it("offers the schedule in the box, releases into the group, and the released message is no reply", async () => {
    const { services, gid } = await setup();
    let items: readonly ScheduledItem[] = [];
    const schedule: ScheduleControl = {
      copy: testCopy.schedule, items, notices: [], now: () => 1000, dismiss: () => undefined, cancel: () => undefined,
      add: (conversationId, text, dueAt) => { items = [{ id: "n1", conversationId: asConversationId(conversationId), text, dueAt, createdAt: 0 }]; },
    };
    render(<GroupComposer services={services} copy={copy} groupId={gid} draft="see you at eight" onDraftChange={() => undefined} attachmentCopy={testCopy.attachments} schedule={schedule} />);
    await userEvent.click(await screen.findByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule for later" }));
    await userEvent.click(within(screen.getByRole("form", { name: testCopy.schedule.title })).getByRole("button", { name: testCopy.schedule.confirm }));
    expect(items.map((i) => i.text)).toEqual(["see you at eight"]);

    renderHook(() => useScheduledSender({ services, items, onItems: (next) => { items = next; }, now: () => 100_000_000, intervalMs: 20 }));
    const query = (): readonly GroupMessageView[] => groupApiOf(services)?.messages(services.ctx, gid) ?? [];
    await waitFor(() => { expect(query().map((m) => [m.text, m.scheduled === true])).toEqual([["meet at six", false], ["see you at eight", true]]); });
    expect(digestOfGroup(query()).answeredUpTo).toBeUndefined();
    expect(items).toEqual([]);
  });

  it("keeps the people named and the topic, offers the schedule inside a topic, and releases both", async () => {
    const { services, gid } = await setup();
    let items: readonly ScheduledItem[] = [];
    const ana = "a".repeat(64);
    const schedule: ScheduleControl = {
      copy: testCopy.schedule, items, notices: [], now: () => 1000, dismiss: () => undefined, cancel: () => undefined,
      add: (conversationId, text, dueAt, extra) => { items = [{ id: "n2", conversationId: asConversationId(conversationId), text, dueAt, createdAt: 0, ...extra }]; },
    };
    renderHook(() => useScheduledSender({ services, items: [{ id: "n3", conversationId: asConversationId(gid), text: "@Ana eight", dueAt: 5, createdAt: 0, topicId: "t1", mentions: [{ start: 0, end: 4, account: ana }] }], onItems: (next) => { items = next; }, now: () => 100_000_000, intervalMs: 20 }));
    const query = (): readonly GroupMessageView[] => groupApiOf(services)?.messages(services.ctx, gid) ?? [];
    await waitFor(() => { expect(query().map((m) => [m.text, m.topicId, m.mentions?.map((x) => x.account)])).toContainEqual(["@Ana eight", "t1", [ana]]); });
    cleanup();

    const api = groupApiOf(services);
    if (api === null) throw new Error("no groups");
    const topical: ConversationServices = { ...services, client: Object.assign(Object.create(services.client) as typeof services.client, { groups: { ...api, topics: () => [{ id: "t1", title: "Trip", status: 1, createdBy: "acct-self", canManage: true }] } }) };
    chooseTopic(topical, gid, "t1");
    render(<GroupComposer services={topical} copy={copy} groupId={gid} draft="pack the tent" onDraftChange={() => undefined} attachmentCopy={testCopy.attachments} schedule={schedule} />);
    await userEvent.click(await screen.findByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule for later" }));
    await userEvent.click(within(screen.getByRole("form", { name: testCopy.schedule.title })).getByRole("button", { name: testCopy.schedule.confirm }));
    expect(items.map((i) => [i.text, i.topicId])).toEqual([["pack the tent", "t1"]]);
    chooseTopic(topical, gid, null);
  });
});

describe("a reply held for later in a group (ADR-0418)", () => {
  it("is held by id, and taking it back to edit answers the same person again", async () => {
    const { h, services, gid } = await setup();
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "who brings bread?");
    const asked = groupApiOf(services)?.messages(services.ctx, gid).find((m) => m.text === "who brings bread?");
    if (asked === undefined) throw new Error("no message");
    let items: readonly ScheduledItem[] = [];
    const restored: ReplyTarget[] = [];
    const schedule = (): ScheduleControl => ({
      copy: testCopy.schedule, items, notices: [], now: () => 1000, dismiss: () => undefined, cancel: () => { items = []; },
      add: (conversationId, text, dueAt, extra) => { items = [{ id: "n1", conversationId: asConversationId(conversationId), text, dueAt, createdAt: 0, ...extra }]; },
    });
    const box = () => <GroupComposer services={services} copy={copy} groupId={gid} draft="me" onDraftChange={() => undefined} attachmentCopy={testCopy.attachments} schedule={schedule()} replyTo={{ messageId: asMessageId(asked.id), preview: asked.text, hasAttachment: false, outgoing: false, who: "Ana" }} onRestoreReply={(t) => { restored.push(t); }} />;
    const r = render(box());
    await userEvent.click(await screen.findByRole("button", { name: "More" }));
    await userEvent.click(screen.getByRole("button", { name: "Schedule for later" }));
    await userEvent.click(within(screen.getByRole("form", { name: testCopy.schedule.title })).getByRole("button", { name: testCopy.schedule.confirm }));
    expect(items.map((i) => i.replyTo)).toEqual([asked.id]);
    r.rerender(box());
    await userEvent.click(screen.getByRole("button", { name: "Edit scheduled message: me" }));
    await waitFor(() => { expect(restored.map((t) => [t.messageId, t.preview, t.outgoing])).toEqual([[asked.id, "who brings bread?", false]]); });
    expect(restored[0]?.who).toBeTruthy();
  });
});
