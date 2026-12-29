// @vitest-environment jsdom
// Topics of a group (ADR-0412) at phone size. The harness keeps the group; a wrapper adds what Core would report about topics.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { GroupId, GroupIntent, GroupMessageView, GroupTopicView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { testCopy } from "../conversations/__fixtures__/copy";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { GroupChat, GroupComposer } from "./GroupChat";
import { chooseTopic, type TopicAttention, type TopicAttentionControl } from "./Topics";

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const message = (id: string, text: string, topicId?: string): GroupMessageView => ({
  id, senderAccount: "acct-ana", outgoing: false, atMs: 1000, text, ...(topicId === undefined ? {} : { topicId }),
}) as GroupMessageView;

async function open(canCreate = true, seen?: { readonly topic: string; readonly upTo: number }, more: { readonly canAppoint?: boolean; readonly attention?: TopicAttentionControl } = {}) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  h.groups.simulateInvite(h.contextFor(ME), ANA, "Family");
  const state = { topics: [] as GroupTopicView[], messages: [message("m1", "dinner at six"), message("m2", "bring the tent", "t1")] };
  const asked: GroupIntent[] = [];
  const base = h.groups;
  const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(base) as typeof base, {
    get: (ctx: Parameters<typeof base.get>[0], id: GroupId) => { const d = base.get(ctx, id); return d === null ? null : { ...d, canCreateTopics: canCreate, canAppointModerators: more.canAppoint === true }; },
    messages: () => state.messages,
    topics: () => state.topics,
    do: (_ctx: unknown, intent: GroupIntent) => {
      asked.push(intent);
      if (intent.kind === "create_topic") state.topics = [...state.topics, { id: `t${String(state.topics.length + 1)}`, title: intent.title, status: 1, createdBy: "acct-me", canManage: true }];
      if (intent.kind === "set_topic_status") state.topics = state.topics.map((t) => (t.id === intent.topicId ? { ...t, status: intent.status } : t));
      if (intent.kind === "room_setting" && "topic_moderator" in intent.setting) {
        const m = intent.setting.topic_moderator;
        state.topics = state.topics.map((t) => (t.id === m.topic ? { ...t, moderators: m.on ? [m.account] : [] } : t));
      }
      return Promise.resolve({ ok: true as const, events: [], out: [] });
    },
  });
  let n = 0;
  const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  const joined = await base.do(services.ctx, { kind: "accept", inviteId: base.invites(services.ctx)[0]?.id ?? "" });
  expect(joined.ok).toBe(true);
  const gid = base.list(services.ctx)[0]?.conversationId;
  if (gid === undefined) throw new Error("no group");
  if (seen !== undefined) state.topics = [{ id: seen.topic, title: "Camping", status: 1, createdBy: "acct-ana", canManage: false }];
  chooseTopic(services, gid, seen?.topic ?? null);
  function Screen() {
    const [draft, setDraft] = useState("");
    return <GroupChat services={services} copy={copy} groupId={gid as GroupId} chats={[]} onLeft={() => undefined} readUpTo={seen?.upTo} topicAttention={more.attention}
      footer={<GroupComposer services={services} copy={copy} groupId={gid as GroupId} draft={draft} onDraftChange={(next) => { setDraft(next); }} attachmentCopy={testCopy.attachments} />} />;
  }
  const view = render(<Screen />);
  return { services, state, asked, view, gid };
}

const bar = () => screen.getByRole("navigation", { name: copy.topics.label });
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: copy.chat.composerLabel });

describe("group topics", () => {
  it("shows no topic row until there is a topic, and starts one from the group's sheet", async () => {
    const { asked } = await open();
    const user = userEvent.setup();
    expect(screen.queryByRole("navigation", { name: copy.topics.label })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^People in Family/ }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: copy.topics.create }));
    await user.type(screen.getByRole("textbox", { name: copy.topics.name }), "Camping");
    await user.click(screen.getByRole("button", { name: copy.topics.createButton }));
    await waitFor(() => { expect(within(bar()).getByRole("button", { name: "Camping" }).getAttribute("aria-pressed")).toBe("true"); });
    expect(asked).toEqual([expect.objectContaining({ kind: "create_topic", title: "Camping" })]);
  });

  it("shows only the open topic's messages and writes into it", async () => {
    const { state, asked, services, gid, view } = await open();
    const user = userEvent.setup();
    state.topics = [{ id: "t1", title: "Camping", status: 1, createdBy: "acct-ana", canManage: false }];
    chooseTopic(services, gid, "t1");
    await waitFor(() => { expect(screen.queryByText("dinner at six")).toBeNull(); });
    expect(screen.getByText("bring the tent")).toBeTruthy();
    expect(box().placeholder).toBe(copy.topics.placeholder("Camping"));
    await user.type(box(), "and pegs{Control>}{Enter}{/Control}");
    await waitFor(() => { expect(asked.at(-1)).toEqual(expect.objectContaining({ kind: "send_in_topic", topicId: "t1", text: "and pegs" })); });
    await user.click(within(bar()).getByRole("button", { name: copy.topics.all }));
    expect(screen.getByText("dinner at six")).toBeTruthy();
    // in the whole group a message says its topic, and pressing that opens it
    await user.click(screen.getByRole("button", { name: copy.topics.openTopic("Camping") }));
    expect(screen.queryByText("dinner at six")).toBeNull();
    const r = await axe.run(view.container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  it("lets whoever runs topics resolve and archive one, and offers no one else", async () => {
    const { state, asked, services, gid } = await open(false);
    const user = userEvent.setup();
    state.topics = [{ id: "t1", title: "Camping", status: 1, createdBy: "acct-me", canManage: true }];
    chooseTopic(services, gid, "t1");
    await user.click(await screen.findByRole("button", { name: copy.topics.options("Camping") }));
    expect(within(bar()).queryByRole("button", { name: copy.topics.create })).toBeNull();
    await user.click(screen.getByRole("button", { name: copy.topics.archive }));
    await waitFor(() => { expect(asked.at(-1)).toEqual(expect.objectContaining({ kind: "set_topic_status", status: 3 })); });
    // an archived topic leaves the row and the whole group is shown again
    await waitFor(() => { expect(screen.getByText("dinner at six")).toBeTruthy(); });
    expect(within(bar()).queryByRole("button", { name: "Camping" })).toBeNull();
  });

  it("does not show the options of the next topic when the one they were open for is archived by someone else", async () => {
    const { state, services, gid } = await open();
    const user = userEvent.setup();
    const topic = (id: string, title: string, status = 1): GroupTopicView => ({ id, title, status, createdBy: "acct-me", canManage: true }) as GroupTopicView;
    state.topics = [topic("t1", "Camping"), topic("t2", "Food")];
    chooseTopic(services, gid, "t1");
    await user.click(await screen.findByRole("button", { name: copy.topics.options("Camping") }));
    state.topics = [topic("t1", "Camping", 3), topic("t2", "Food")];
    chooseTopic(services, gid, "t1");
    act(() => { chooseTopic(services, gid, "t2"); });
    await screen.findByRole("button", { name: copy.topics.options("Food") });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens on the whole group when something unread is outside the topic left open", async () => {
    await open(true, { topic: "t1", upTo: 500 });
    expect(await screen.findByText("dinner at six")).toBeTruthy();
    // looking at a topic after that is the person's choice, and stays
    await userEvent.click(within(bar()).getByRole("button", { name: "Camping" }));
    expect(screen.queryByText("dinner at six")).toBeNull();
  });

  it("lets anyone follow or mute a topic for themselves, one or the other", async () => {
    const kept = new Map<string, TopicAttention>();
    const attention: TopicAttentionControl = { get: (t) => kept.get(t) ?? null, set: (t, v) => { if (v === null) kept.delete(t); else kept.set(t, v); } };
    const { state, asked, services, gid } = await open(false, undefined, { attention });
    const user = userEvent.setup();
    state.topics = [{ id: "t1", title: "Camping", status: 1, createdBy: "acct-ana", canManage: false }];
    chooseTopic(services, gid, "t1");
    await user.click(await screen.findByRole("button", { name: copy.topics.view("Camping") }));
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.queryByRole("textbox")).toBeNull();
    await user.click(sheet.getByRole("button", { name: copy.topics.follow }));
    expect(kept.get("t1")).toBe("follow");
    await user.click(sheet.getByRole("button", { name: copy.topics.mute }));
    expect(kept.get("t1")).toBe("mute");
    expect(sheet.getByRole("button", { name: copy.topics.mute }).getAttribute("aria-pressed")).toBe("true");
    expect(within(bar()).getByRole("button", { name: `${copy.topics.mutedMark}Camping` })).toBeTruthy();
    await user.click(sheet.getByRole("button", { name: copy.topics.mute }));
    expect(kept.has("t1")).toBe(false);
    // nothing of it is sent
    expect(asked).toEqual([]);
  });

  it("chooses who moderates a topic, and shows everyone who does", async () => {
    const { state, asked, services, gid } = await open(false, undefined, { canAppoint: true });
    const user = userEvent.setup();
    state.topics = [{ id: "0".repeat(32), title: "Camping", status: 1, createdBy: "acct-ana", canManage: false, moderators: [] }];
    chooseTopic(services, gid, "0".repeat(32));
    await user.click(await screen.findByRole("button", { name: copy.topics.view("Camping") }));
    const sheet = within(await screen.findByRole("dialog"));
    await user.click(sheet.getByRole("button", { name: copy.topics.addModerator }));
    await user.click(sheet.getByRole("button", { name: "Ana" }));
    await waitFor(() => { expect(asked.at(-1)).toEqual(expect.objectContaining({ kind: "room_setting", setting: { topic_moderator: { topic: "0".repeat(32), account: expect.any(String) as string, on: true } } })); });
    await user.click(await sheet.findByRole("button", { name: copy.topics.removeModerator("Ana") }));
    await waitFor(() => { expect(asked.at(-1)).toEqual(expect.objectContaining({ kind: "room_setting", setting: { topic_moderator: { topic: "0".repeat(32), account: expect.any(String) as string, on: false } } })); });
  });

  it("opens on the topic left open when nothing is unread", async () => {
    await open(true, { topic: "t1", upTo: 1000 });
    expect(await screen.findByText("bring the tent")).toBeTruthy();
    expect(screen.queryByText("dinner at six")).toBeNull();
  });
});
