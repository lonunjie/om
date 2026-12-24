// @vitest-environment jsdom
// Words typed at the awkward moment: while the shell still finds out what is open, while a send is unanswered, while the saved
// drafts are being read.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "@om/core-harness";
import { asConversationId, asGroupId, asPersonId, asProfileId, type ConversationId } from "@om/platform-api";
import { GroupComposer, ProfileProvider, createActionRegistry, createMemoryKeyValue, createProfileScopedState } from "@om/ui";
import { conversationCopy, groupsCopy } from "../copy/en";
import { Shell } from "./Shell";

afterEach(cleanup);
const ME = asProfileId("me");
const ANA = asConversationId("ana");
const box = (): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>("textbox", { name: /message/i });

/** A shell opened at a group's address. `core` says what Core answers at the moment; `tell` announces a change, as its change feed does. */
async function open(saved: Promise<ReadonlyMap<ConversationId, string>> = Promise.resolve(new Map())) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  const ctx = h.contextFor(ME);
  h.groups.simulateInvite(ctx, ANA, "Family");
  const base = h.groups;
  await base.do(ctx, { kind: "accept", inviteId: base.invites(ctx)[0]?.id ?? "" });
  const gid = base.list(ctx)[0]?.conversationId ?? asGroupId("none");
  const core = { listed: true, detail: true, mayPost: true, chats: true };
  const heard = new Set<(p: typeof ME) => void>();
  const sends: (() => void)[] = [];
  const groups = Object.assign(Object.create(base) as typeof base, {
    list: (c: typeof ctx) => (core.listed ? base.list(c) : []),
    get: (c: typeof ctx, id: typeof gid) => { const d = core.detail ? base.get(c, id) : null; return d === null ? null : { ...d, canPost: core.mayPost }; },
    onChange: (l: (p: typeof ME) => void) => { heard.add(l); return () => { heard.delete(l); }; },
    do: (c: typeof ctx, intent: Parameters<typeof base.do>[1]) => (intent.kind === "send_text" ? new Promise((resolve) => { sends.push(() => { void base.do(c, intent).then(resolve); }); }) : base.do(c, intent)),
  });
  // While the chat list is not there the shell cannot tell that an address names nothing, so it stays where it is.
  const query = ((q: Parameters<typeof h.query>[0]) => (!core.chats && q.kind === "GetConversationList" ? new Promise(() => undefined) : h.query(q))) as typeof h.query;
  const services = { client: { ...h, groups, query }, registry: createActionRegistry(), ctx };
  const stored = new Map<string, string>();
  const draftSync = { load: () => saved, save: (id: ConversationId, text: string) => { stored.set(id, text); } };
  const store = createProfileScopedState(createMemoryKeyValue());
  const tell = (change: Partial<typeof core>): void => { act(() => { Object.assign(core, change); for (const l of [...heard]) l(ME); }); };
  const show = (): void => {
    window.history.replaceState(null, "", `/chats#${gid}`);
    render(<ProfileProvider client={h} contexts={h} store={store} initialProfileId={ME}><Shell services={services} draftSync={draftSync} /></ProfileProvider>);
  };
  return { core, tell, show, services, gid, stored, sends };
}

describe("typed words stay", () => {
  it("when the open chat turns out to be a group: the words, the caret and the next keys go to the group's box", async () => {
    const user = userEvent.setup();
    const t = await open();
    Object.assign(t.core, { listed: false, chats: false });
    t.show();
    const before = box();
    await user.type(before, "see you six");
    before.setSelectionRange(8, 8);
    t.tell({ listed: true });
    const after = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message the group" });
    expect(after).not.toBe(before);
    expect(after.value).toBe("see you six");
    expect(document.activeElement).toBe(after);
    await user.keyboard("at ");
    expect(after.value).toBe("see you at six");
    expect(t.stored.get(t.gid)).toBe("see you at six");
  });

  it("a box nobody was writing in does not take focus when it is replaced", async () => {
    const t = await open();
    Object.assign(t.core, { listed: false, chats: false });
    t.show();
    box();
    t.tell({ listed: true });
    expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: "Message the group" }));
  });

  it("when a send is answered after its box was replaced: newer words are not emptied with the sent ones", async () => {
    const user = userEvent.setup();
    const t = await open();
    t.core.chats = false;
    t.show();
    await user.type(box(), "first");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(t.sends).toHaveLength(1); });
    t.tell({ listed: false });
    t.tell({ listed: true });
    await user.clear(box());
    await user.type(box(), "second");
    await act(async () => { t.sends[0]?.(); await Promise.resolve(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(box().value).toBe("second");
    expect(t.stored.get(t.gid)).toBe("second");
  });

  it("while the group's details load: it is the same box before and after, and nothing typed in between goes missing", async () => {
    const user = userEvent.setup();
    const t = await open();
    t.core.detail = false;
    const Box = () => {
      const [draft, setDraft] = useState("");
      return <GroupComposer services={t.services} copy={groupsCopy} groupId={t.gid} draft={draft} onDraftChange={setDraft} attachmentCopy={conversationCopy.attachments} />;
    };
    render(<Box />);
    const first = box();
    await user.type(first, "half ");
    t.tell({ detail: true });
    expect(box()).toBe(first);
    await user.keyboard("a thought");
    expect(box().value).toBe("half a thought");
  });

  it("when Core has no details for the open group: the app goes back to Chats, and the words are there when it is opened again", async () => {
    const user = userEvent.setup();
    const t = await open();
    t.show();
    await user.type(box(), "still here");
    t.tell({ detail: false });
    expect(screen.queryByRole("textbox", { name: "Message the group" })).toBeNull();
    t.tell({ detail: true });
    await user.click(await screen.findByRole("option", { name: /Family/ }));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message the group" }).value).toBe("still here");
  });

  it("when Core says the person may not write and then that they may: the words are back", async () => {
    const user = userEvent.setup();
    const t = await open();
    t.show();
    await user.type(box(), "wait for me");
    t.tell({ mayPost: false });
    expect(screen.queryByRole("textbox", { name: "Message the group" })).toBeNull();
    t.tell({ mayPost: true });
    expect(box().value).toBe("wait for me");
  });

  it("when the saved drafts arrive after typing began: what is being typed is not overwritten", async () => {
    const user = userEvent.setup();
    let arrive: (saved: ReadonlyMap<ConversationId, string>) => void = () => undefined;
    const t = await open(new Promise((resolve) => { arrive = resolve; }));
    t.show();
    await user.type(box(), "new wor");
    await act(async () => { arrive(new Map([[t.gid as string as ConversationId, "old"], [ANA, "for Ana"]])); await Promise.resolve(); });
    await user.keyboard("ds");
    expect(box().value).toBe("new words");
  });
});
