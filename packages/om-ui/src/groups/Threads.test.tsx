// @vitest-environment jsdom
// Reply threads under a group message (ADR-0426). The harness keeps the group; a wrapper says what Core would report.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { CoreIntent, GroupId, GroupMessageView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { testCopy } from "../conversations/__fixtures__/copy";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { GroupChat, GroupComposer } from "./GroupChat";
import type { ScheduleControl } from "../conversations/Schedule";
import type { TopicAttention, TopicAttentionControl } from "./Topics";

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const message = (id: string, text: string, atMs: number, threadRootId?: string): GroupMessageView => ({
  id, senderAccount: "acct-ana", outgoing: false, atMs, text, ...(threadRootId === undefined ? {} : { threadRootId }),
}) as GroupMessageView;

async function open(messages: readonly GroupMessageView[], readUpTo?: number, more: { readonly schedule?: ScheduleControl; readonly attention?: TopicAttentionControl } = {}) {
  const h = createHarness({ env: {}, clock: () => 5000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  h.groups.simulateInvite(h.contextFor(ME), ANA, "Family");
  const base = h.groups;
  const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(base) as typeof base, { messages: () => messages });
  const sent: CoreIntent[] = [];
  const dispatch: typeof h.dispatch = (intent) => { sent.push(intent); return h.dispatch(intent); };
  let n = 0;
  const services: ConversationServices = { client: { ...h, groups, dispatch }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  await base.do(services.ctx, { kind: "accept", inviteId: base.invites(services.ctx)[0]?.id ?? "" });
  const gid = base.list(services.ctx)[0]?.conversationId;
  if (gid === undefined) throw new Error("no group");
  function Screen() {
    const [draft, setDraft] = useState("");
    return <GroupChat services={services} copy={copy} groupId={gid as GroupId} chats={[]} onLeft={() => undefined} onReply={() => undefined} readUpTo={readUpTo} topicAttention={more.attention}
      footer={<GroupComposer services={services} copy={copy} groupId={gid as GroupId} draft={draft} onDraftChange={(next) => { setDraft(next); }} attachmentCopy={testCopy.attachments} {...(more.schedule === undefined ? {} : { schedule: more.schedule })} />} />;
  }
  return { sent, view: render(<Screen />) };
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: copy.chat.composerLabel });
const back = () => screen.getByRole("button", { name: copy.chat.back });
const thread = [message("m1", "dinner at six", 1000), message("m2", "I can bring rice", 2000, "m1"), message("m3", "see you", 3000)];

describe("reply threads in a group", () => {
  it("keeps replies under their message, and writes into the open thread", async () => {
    const { sent, view } = await open(thread, 3000);
    const user = userEvent.setup();
    expect(await screen.findByText("dinner at six")).toBeTruthy();
    expect(screen.queryByText("I can bring rice")).toBeNull();
    await user.click(screen.getByRole("button", { name: copy.chat.thread.replies(1, 0) }));
    expect(screen.getByRole("heading", { name: copy.chat.thread.title })).toBeTruthy();
    expect(screen.getByText("dinner at six")).toBeTruthy();
    expect(screen.getByText("I can bring rice")).toBeTruthy();
    expect(screen.queryByText("see you")).toBeNull();
    expect(box().placeholder).toBe(copy.chat.thread.placeholder);
    const r = await axe.run(view.container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await user.type(box(), "and beans{Control>}{Enter}{/Control}");
    await waitFor(() => { expect(sent.at(-1)).toEqual(expect.objectContaining({ kind: "SendMessage", draft: { text: "and beans", threadRootId: "m1" } })); });
    await user.click(back());
    expect(screen.getByText("see you")).toBeTruthy();
    expect(screen.queryByText("I can bring rice")).toBeNull();
    expect(box().placeholder).toBe(copy.chat.placeholder);
  });

  it("points at replies that came in since the group was last read, until they have been looked at", async () => {
    await open(thread, 1500);
    const user = userEvent.setup();
    expect(await screen.findByRole("button", { name: copy.chat.thread.replies(1, 1) })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: copy.chat.thread.fresh }));
    expect(screen.getByText("I can bring rice")).toBeTruthy();
    await user.click(back());
    expect(screen.queryByRole("button", { name: copy.chat.thread.fresh })).toBeNull();
    expect(screen.getByRole("button", { name: copy.chat.thread.replies(1, 0) })).toBeTruthy();
  });

  it("starts a thread from a message's menu", async () => {
    await open([message("m1", "dinner at six", 1000)], 1000);
    const user = userEvent.setup();
    await user.pointer({ keys: "[TouchA]", target: await screen.findByText("dinner at six") }); // a finger's tap
    await user.click(screen.getByRole("button", { name: copy.chat.thread.action }));
    expect(screen.getByRole("heading", { name: copy.chat.thread.title })).toBeTruthy();
    expect(box().placeholder).toBe(copy.chat.thread.placeholder);
  });

  it("shows a reply in the group when the message it was under is not here", async () => {
    await open([message("m2", "I can bring rice", 2000, "gone")], 2000);
    expect(await screen.findByText("I can bring rice")).toBeTruthy();
  });

  it("holds a message scheduled inside a thread for that thread", async () => {
    const add = vi.fn(() => undefined);
    await open(thread, 3000, { schedule: { copy: testCopy.schedule, items: [], notices: [], now: () => new Date("2030-01-01T00:00").getTime(), add, cancel: () => undefined, dismiss: () => undefined } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: copy.chat.thread.replies(1, 0) }));
    await user.type(box(), "later then");
    await user.click(screen.getByRole("button", { name: copy.chat.more }));
    await user.click(screen.getByRole("button", { name: testCopy.schedule.action }));
    await user.click(screen.getByRole("button", { name: testCopy.schedule.confirm }));
    expect(add).toHaveBeenCalledWith(expect.anything(), "later then", expect.any(Number), expect.objectContaining({ threadRootId: "m1" }), undefined);
  });

  it("lists the threads, and follows or mutes one", async () => {
    const asked = new Map<string, TopicAttention>();
    const attention: TopicAttentionControl = { get: (id) => asked.get(id) ?? null, set: (id, v) => { if (v === null) asked.delete(id); else asked.set(id, v); } };
    await open(thread, 1500, { attention });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /members|people/i }));
    await user.click(await screen.findByRole("button", { name: copy.chat.thread.all }));
    await user.click(await within(screen.getByRole("dialog", { name: copy.chat.thread.all })).findByRole("button", { name: /dinner at six/ }));
    expect(await screen.findByText("I can bring rice")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: copy.topics.mute }));
    expect(asked.get("m1")).toBe("mute");
    expect(screen.getByRole("button", { name: copy.topics.mute }).getAttribute("aria-pressed")).toBe("true");
    await user.click(back());
    // A muted thread's new reply is not announced above the messages.
    expect(screen.queryByRole("button", { name: copy.chat.thread.fresh })).toBeNull();
  });
});
