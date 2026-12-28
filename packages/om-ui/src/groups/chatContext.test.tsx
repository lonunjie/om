// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asGroupId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices, ReplyTarget } from "../conversations/index";
import { GroupChat, GroupComposer, useGroupEvents, useGroups } from "./index";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { testCopy } from "../conversations/__fixtures__/copy";

afterEach(cleanup);
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  let n = 0;
  const registry = createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) });
  const services: ConversationServices = { client: h, registry, ctx: h.contextFor(ME) };
  h.groups.simulateInvite(services.ctx, ANA, "Family");
  return { h, services };
}

function Room({ services, gid }: { readonly services: ConversationServices; readonly gid: ReturnType<typeof asGroupId> }) {
  const groups = useGroups(services);
  const events = useGroupEvents(services, () => { groups.refresh(); });
  const [draft, setDraft] = useState("");
  const [key, setKey] = useState(0);
  const [reply, setReply] = useState<ReplyTarget | null>(null);
  return (
    <GroupChat
      services={services} copy={copy} groupId={gid} chats={[]} refreshKey={key} events={events} onChanged={() => { setKey((k) => k + 1); }} onLeft={() => undefined}
      onReply={setReply} replyingTo={reply?.messageId ?? null} onReplyGone={() => { setReply(null); }}
      footer={<GroupComposer attachmentCopy={testCopy.attachments} services={services} copy={copy} groupId={gid} draft={draft} onDraftChange={setDraft} onSent={() => { setKey((k) => k + 1); }} replyTo={reply} onCancelReply={() => { setReply(null); }} />}
    />
  );
}

async function joined() {
  const { h, services } = setup();
  const invites = h.groups.invites(services.ctx);
  const inv = invites[0];
  if (inv === undefined) throw new Error("no invitation");
  await h.groups.do(services.ctx, { kind: "accept", inviteId: inv.id });
  const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
  h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "Dinner at seven?");
  return { h, services, gid };
}

/** Everything but typing, voice and Send sits behind the composer's "+". */
const openMore = async (): Promise<void> => { await userEvent.click(await screen.findByRole("button", { name: "More" })); };
const fromMore = async (name: string): Promise<void> => {
  await openMore();
  await userEvent.click(await screen.findByRole("button", { name }));
};

describe("everyday chat in a group (D143)", () => {
  it("reply: the chip names who is answered, the send names the original, and the quote moves to it", async () => {
    const { services, gid } = await joined();
    const { container } = render(<Room services={services} gid={gid} />);
    await userEvent.click(await screen.findByRole("button", { name: "Reply: Dinner at seven?" }));
    const chip = await screen.findByRole("group", { name: "Replying to Ana" });
    expect(within(chip).getByText("Dinner at seven?")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.type(screen.getByRole("textbox", { name: "Message the group" }), "yes please");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    const quote = await screen.findByRole("button", { name: "In reply to Ana: Dinner at seven?. Go to the original message" });
    expect(quote).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Replying to Ana" })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("Reply puts the cursor in the box, so the next key is the answer", async () => {
    const { services, gid } = await joined();
    render(<Room services={services} gid={gid} />);
    await userEvent.click(await screen.findByRole("button", { name: "Reply: Dinner at seven?" }));
    await userEvent.keyboard("yes");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message the group" }).value).toBe("yes");
  });

  it("the reply ends when the message it answers is deleted", async () => {
    const { h, services, gid } = await joined();
    await h.groups.do(services.ctx, { kind: "send_text", conversationId: gid, text: "first" });
    render(<Room services={services} gid={gid} />);
    await userEvent.click(await screen.findByRole("button", { name: "Reply: first" }));
    expect(screen.getByText("Replying to yourself")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Delete: first" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete for everyone" }));
    await waitFor(() => { expect(screen.queryByText("Replying to yourself")).toBeNull(); });
  });

  it("a reply started while an earlier message is still going out stays, and so does what was typed since", async () => {
    const { h, services, gid } = await joined();
    let go: () => void = () => undefined;
    const held = new Promise<void>((r) => { go = r; });
    const groups = Object.assign(Object.create(h.groups) as typeof h.groups, { do: async (...a: Parameters<typeof h.groups.do>) => { if (a[1].kind === "send_text") await held; return h.groups.do(...a); } });
    render(<Room services={{ ...services, client: Object.create(h, { groups: { value: groups } }) as typeof h }} gid={gid} />);
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message the group" });
    await userEvent.type(box, "on my way");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await userEvent.type(box, " yes");
    await userEvent.click(await screen.findByRole("button", { name: "Reply: Dinner at seven?" }));
    go();
    await waitFor(() => { expect(box.value).toBe("yes"); });
    expect(screen.getByRole("group", { name: "Replying to Ana" })).toBeTruthy();
  });

  it("mentions: the list names the members, the send carries the range, and the message shows the mention", async () => {
    const { h, services, gid } = await joined();
    const { container } = render(<Room services={services} gid={gid} />);
    const box = await screen.findByRole("textbox", { name: "Message the group" });
    await userEvent.type(box, "thanks @an");
    expect(await screen.findByRole("listbox", { name: "People you can mention" })).toBeTruthy();
    await userEvent.click(screen.getByRole("option", { name: "Ana" }));
    expect((box as HTMLTextAreaElement).value).toBe("thanks @Ana ");
    await userEvent.type(box, "!");
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(h.groups.messages(services.ctx, gid).some((m) => m.text === "thanks @Ana !")).toBe(true); });
    const sent = h.groups.messages(services.ctx, gid).find((m) => m.text === "thanks @Ana !");
    expect(sent?.mentions).toEqual([{ start: 7, end: 11, account: "acct-c-ana" }]);
    await waitFor(() => { expect(document.querySelector(".om-richtext__mention")?.textContent).toBe("@Ana"); });
  });

  it("a message that names someone who has left since goes out as plain words", async () => {
    const { h, services, gid } = await joined();
    let gone = false;
    const without = <T extends { people: readonly { account: string; status: string }[] } | null>(d: T): T => (d === null || !gone ? d : { ...d, people: d.people.filter((p) => p.account !== "acct-c-ana") });
    const groups = Object.assign(Object.create(h.groups) as typeof h.groups, {
      get: (...a: Parameters<typeof h.groups.get>) => without(h.groups.get(...a)),
      do: (...a: Parameters<typeof h.groups.do>) => (gone && a[1].kind === "send_mentions" ? Promise.resolve({ ok: false as const, refused: "bad_mention" }) : h.groups.do(...a)),
    });
    const s = { ...services, client: Object.create(h, { groups: { value: groups } }) as typeof h };
    const view = render(<Room services={s} gid={gid} />);
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message the group" });
    await userEvent.type(box, "thanks @an");
    await userEvent.click(await screen.findByRole("option", { name: "Ana" }));
    gone = true;
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "bye");
    view.rerender(<Room services={s} gid={gid} />);
    await screen.findByText("bye");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(h.groups.messages(services.ctx, gid).some((m) => m.text === "thanks @Ana ")).toBe(true); });
  });

  it("polls: create from the composer, vote, change and take back a vote, hold results until a vote, and close for everyone", async () => {
    const { services, gid } = await joined();
    const { container } = render(<Room services={services} gid={gid} />);
    await fromMore("Create a poll");
    const sheet = await screen.findByRole("dialog", { name: "New poll" });
    await userEvent.type(within(sheet).getByRole("textbox", { name: "Question" }), "Where do we eat?");
    await userEvent.type(within(sheet).getByRole("textbox", { name: "Option 1" }), "Pizza");
    await userEvent.type(within(sheet).getByRole("textbox", { name: "Option 2" }), "Noodles");
    expect(within(sheet).getByText(/Votes are not secret/)).toBeTruthy();
    await userEvent.click(within(sheet).getByRole("radio", { name: "After a person has voted" }));
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(sheet).getByRole("button", { name: "Create poll" }));
    const poll = await screen.findByRole("group", { name: "Where do we eat?" });
    expect(within(poll).getByText("Results show after you vote.")).toBeTruthy();
    expect(within(poll).queryByText(/vote$/)).toBeNull();
    await userEvent.click(within(poll).getByRole("radio", { name: "Pizza" }));
    await userEvent.click(within(poll).getByRole("button", { name: "Vote" }));
    await waitFor(() => { expect(within(poll).getByText("1 vote", { selector: ".om-poll__count" })).toBeTruthy(); });
    expect(within(poll).getByText("1 person has voted")).toBeTruthy();
    await userEvent.click(within(poll).getByRole("radio", { name: "Noodles" }));
    await userEvent.click(within(poll).getByRole("button", { name: "Change vote" }));
    await waitFor(() => { expect(within(poll).getByRole("radio", { name: /Noodles.*\(your choice\)/ })).toBeTruthy(); });
    await userEvent.click(within(poll).getByRole("button", { name: "Take back my vote" }));
    await waitFor(() => { expect(within(poll).getByText("Results show after you vote.")).toBeTruthy(); });
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(poll).getByRole("button", { name: "Close poll" }));
    await userEvent.click(within(poll).getByRole("button", { name: "Close for everyone" }));
    await waitFor(() => { expect(within(poll).getByText("Poll closed")).toBeTruthy(); });
    expect(within(poll).getByRole("radio", { name: "Pizza" }).hasAttribute("disabled")).toBe(true);
  });

  it("while picking messages a tap on the message itself picks it", async () => {
    const { services, gid } = await joined();
    render(<Room services={services} gid={gid} />);
    await userEvent.click(await screen.findByRole("button", { name: /^People in/ }));
    await userEvent.click(await screen.findByRole("button", { name: /More controls/ }));
    await userEvent.click(await screen.findByRole("button", { name: copy.chat.select.open }));
    await userEvent.click(screen.getByText("Dinner at seven?"));
    expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
  });

  it("Escape ends a reply without sending", async () => {
    const { services, gid } = await joined();
    render(<Room services={services} gid={gid} />);
    await userEvent.click(await screen.findByRole("button", { name: "Reply: Dinner at seven?" }));
    await screen.findByRole("group", { name: "Replying to Ana" });
    await userEvent.type(screen.getByRole("textbox", { name: "Message the group" }), "{Escape}");
    expect(screen.queryByRole("group", { name: "Replying to Ana" })).toBeNull();
  });

  it("reactions: pick one, see it counted as yours, take it back; names say count and ownership", async () => {
    const { services, gid } = await joined();
    const { container } = render(<Room services={services} gid={gid} />);
    await userEvent.click(await screen.findByRole("button", { name: "React: Dinner at seven?" }));
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(await screen.findByRole("button", { name: "React with \u{1F44D}" }));
    const chip = await screen.findByRole("button", { name: "\u{1F44D} 1, including you. Remove your reaction" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(chip);
    await waitFor(() => { expect(screen.queryByRole("button", { name: /Remove your reaction/ })).toBeNull(); });
  });

  it("edit and delete are offered on your own messages only, delete says its scope first, and an edit is marked", async () => {
    const { services, gid } = await joined();
    const { container } = render(<Room services={services} gid={gid} />);
    await userEvent.type(await screen.findByRole("textbox", { name: "Message the group" }), "see you there");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("see you there");
    expect(screen.queryByRole("button", { name: "Edit: Dinner at seven?" })).toBeNull();
    // Theirs can be deleted for me, never for everyone.
    await userEvent.click(screen.getByRole("button", { name: "Delete: Dinner at seven?" }));
    expect(screen.queryByRole("button", { name: "Delete for everyone" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(await screen.findByRole("button", { name: "Edit: see you there" }));
    const box = await screen.findByRole("textbox", { name: "Edit message" });
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.clear(box);
    await userEvent.type(box, "see you at eight");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("see you at eight");
    expect(screen.getByText("Edited")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Delete: see you at eight" }));
    const ask = await screen.findByRole("group", { name: "Delete this message?" });
    expect(within(ask).getByText(/everyone in this chat/)).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(ask).getByRole("button", { name: "Delete for everyone" }));
    await waitFor(() => { expect(screen.queryByText("see you at eight")).toBeNull(); });
    expect(screen.getByText("Dinner at seven?")).toBeTruthy();
  });

  it("Save with nothing changed only closes the box: the group is told nothing", async () => {
    const { h, services, gid } = await joined();
    await h.groups.do(services.ctx, { kind: "send_text", conversationId: gid, text: "see you there" });
    render(<Room services={services} gid={gid} />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit: see you there" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => { expect(screen.queryByRole("textbox", { name: "Edit message" })).toBeNull(); });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Edited")).toBeNull();
  });

  it("a reply whose original was deleted says so plainly and moves nowhere", async () => {
    const { h, services, gid } = await joined();
    await h.groups.do(services.ctx, { kind: "send_text", conversationId: gid, text: "first" });
    const first = h.groups.messages(services.ctx, gid).find((m) => m.text === "first");
    if (first === undefined) throw new Error("no message");
    await h.groups.do(services.ctx, { kind: "send_reply", conversationId: gid, text: "second", replyTo: first.id });
    await h.groups.do(services.ctx, { kind: "delete_message", conversationId: gid, messageId: first.id });
    const { container } = render(<Room services={services} gid={gid} />);
    expect(await screen.findByText("Original message unavailable")).toBeTruthy();
    expect(screen.queryByText("first")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });
});
