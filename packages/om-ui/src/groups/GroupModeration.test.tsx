// @vitest-environment jsdom
// Pause, limits, block, slow mode and members' invitations (ADR-0371, ADR-0372) at phone size. As in GroupDetails.test.tsx, a wrapper
// over the harness adds what Core would report and records what was asked.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { GroupDetailView, GroupIntent, GroupNoticeView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { testCopy } from "../conversations/__fixtures__/copy";
import { GroupChat, GroupComposer } from "./GroupChat";
import { useState } from "react";

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

type People = GroupDetailView["people"];
const person = (account: string, display: string | null, extra: Partial<People[number]> = {}): People[number] => ({ account, roles: ["member"], status: "member", display, you: false, ...extra });
const owner = person("acct-me", null, { you: true, owner: true, admin: true, rights: ["add_people", "disappearing_messages"] });
const ana = person("acct-ana", "Ana", { canGive: ["change_info", "delete_messages", "remove_people", "add_people", "pin", "topics"], canMakeAdmin: true, canMakeOwner: true });

function setup(change: (d: GroupDetailView) => GroupDetailView, recent: readonly GroupNoticeView[] = []) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  h.groups.simulateInvite(h.contextFor(ME), ANA, "Family");
  const asked: GroupIntent[] = [];
  const base = h.groups;
  const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(base) as typeof base, {
    get: (ctx: Parameters<typeof base.get>[0], id: Parameters<typeof base.get>[1]) => { const d = base.get(ctx, id); return d === null ? null : change(d); },
    do: (_ctx: unknown, intent: GroupIntent) => { asked.push(intent); return Promise.resolve({ ok: true as const, events: [], out: [] }); },
    recentChanges: () => recent,
  });
  let n = 0;
  const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  return { h, base, services, asked };
}

async function open(change: (d: GroupDetailView) => GroupDetailView, recent: readonly GroupNoticeView[] = []) {
  const s = setup(change, recent);
  const joined = await s.base.do(s.services.ctx, { kind: "accept", inviteId: s.base.invites(s.services.ctx)[0]?.id ?? "" });
  expect(joined.ok).toBe(true);
  const gid = s.base.list(s.services.ctx)[0]?.conversationId;
  if (gid === undefined) throw new Error("no group");
  const view = render(<GroupChat services={s.services} copy={copy} groupId={gid} chats={[]} onLeft={() => undefined} mute={{ until: undefined, set: () => undefined }} />);
  await userEvent.click(screen.getByRole("button", { name: /^People in Family/ }));
  return { ...s, gid, view, sheet: await screen.findByRole("dialog") };
}
async function go(...rows: readonly string[]) {
  for (const row of rows) await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: new RegExp(`^${row}`) }));
}
const manager = (people: People, more: Partial<GroupDetailView> = {}) => (d: GroupDetailView): GroupDetailView => ({ ...d, people, canManageRoles: true, canRemoveMembers: true, canRedact: true, canManageProfile: true, ...more });

const SOON = Math.floor(Date.now() / 1000) + 3_600;
const target = person("acct-ana", "Ana", { canPause: true, canLimit: true, canBlock: true });

describe("group moderation", () => {
  it("pauses a member after saying what it takes, and ends a pause without asking", async () => {
    const { sheet, asked, view } = await open(manager([owner, target]));
    await go("People", "Ana", "Pause");
    const ask = within(sheet).getByRole("group", { name: "Pause Ana?" });
    expect(within(ask).getByText("Everyone can see it.")).toBeTruthy();
    expect(await axeViolations(view.container)).toEqual([]);
    expect(asked).toEqual([]);
    const before = Math.floor(Date.now() / 1000);
    await userEvent.selectOptions(within(ask).getByRole("combobox", { name: "For how long" }), "86400");
    await userEvent.click(within(ask).getByRole("button", { name: "Pause" }));
    const sent = asked[0] as { setting: { timeout: { account: string; until: number } } };
    expect(sent.setting.timeout.account).toBe("acct-ana");
    expect(sent.setting.timeout.until).toBeGreaterThanOrEqual(before + 86_400);
    expect(sent.setting.timeout.until).toBeLessThan(before + 86_400 + 60);
  });

  it("shows who is paused to everyone, and offers only to end the pause", async () => {
    const { sheet, asked } = await open(manager([owner, { ...target, pausedUntil: SOON }]));
    await go("People");
    expect(within(sheet).getByText(`Member · Paused until about t${String(SOON * 1000)}`)).toBeTruthy();
    await go("Ana");
    expect(within(sheet).queryByRole("button", { name: "Pause" })).toBeNull();
    await go("End pause");
    expect(asked).toMatchObject([{ setting: { timeout: { account: "acct-ana", until: null } } }]);
  });

  it("limits what a member may do, and blocks only after asking", async () => {
    const { sheet, asked } = await open(manager([owner, target]));
    await go("People", "Ana", "Limit what they can do");
    const form = within(sheet).getByRole("group", { name: "Limit what Ana can do" });
    expect(within(form).getByRole<HTMLButtonElement>("button", { name: "Save limits" }).disabled).toBe(true);
    await userEvent.click(within(form).getByRole("checkbox", { name: "Cannot react" }));
    await userEvent.click(within(form).getByRole("checkbox", { name: "Cannot send messages" }));
    await userEvent.click(within(form).getByRole("button", { name: "Save limits" }));
    await go("Block from group");
    expect(asked).toHaveLength(1);
    const ask = within(sheet).getByRole("group", { name: "Block Ana from Family?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Block from group" }));
    expect(asked).toMatchObject([
      { setting: { limits: { account: "acct-ana", limits: ["post", "react"] } } },
      { setting: { ban: { account: "acct-ana", banned: true } } },
    ]);
  });

  it("keeps when limits end while another one is added", async () => {
    const { sheet, asked } = await open(manager([owner, { ...target, limits: ["react"], limitsUntil: SOON }]));
    await go("People", "Ana", "Change limits");
    const form = within(sheet).getByRole("group", { name: "Limit what Ana can do" });
    await userEvent.click(within(form).getByRole("checkbox", { name: "Cannot send messages" }));
    await userEvent.click(within(form).getByRole("button", { name: "Save limits" }));
    expect(asked).toMatchObject([{ setting: { limits: { account: "acct-ana", limits: ["post", "react"], until: SOON } } }]);
  });

  it("shows none of these controls where Core allows none, as in a group made before them", async () => {
    const { sheet } = await open(manager([owner, ana]));
    await go("People", "Ana");
    for (const name of ["Pause", "Limit what they can do", "Block from group"]) expect(within(sheet).queryByRole("button", { name })).toBeNull();
    await go("Back", "Back", "More controls", "Safety");
    expect(within(sheet).queryByRole("heading", { name: "Slow mode" })).toBeNull();
    expect(within(sheet).queryByRole("heading", { name: "Blocked from this group" })).toBeNull();
  });

  it("sets slow mode and unblocks on the Safety page", async () => {
    const { sheet, asked, view } = await open(manager([owner, ana], { canSlowMode: true, slowMode: null, blocked: [{ account: "acct-joe", display: "Joe", until: null, canUnblock: true }] }));
    await go("More controls", "Safety");
    await userEvent.selectOptions(within(sheet).getByRole("combobox", { name: "Wait between messages" }), "30");
    await userEvent.click(within(sheet).getByRole("button", { name: "Unblock Joe" }));
    expect(asked).toMatchObject([{ setting: { slow_mode: 30 } }, { setting: { ban: { account: "acct-joe", banned: false } } }]);
    expect(await axeViolations(view.container)).toEqual([]);
  });

  it("names who invited a person nobody here has met, and where one's own invitation stands", async () => {
    const invited = person("acct-new", "Kim", { status: "invited" });
    const { sheet } = await open(manager([owner, ana, invited], {
      joinRequests: [{ inviteId: "inv-9", account: "acct-x", display: null, invitedBy: "acct-ana", invitedByDisplay: null }],
      invitations: [{ inviteId: "i-1", account: "acct-new", display: "Kim", state: "waiting_for_admin" }],
    }));
    expect(within(sheet).getByText("A new person")).toBeTruthy();
    expect(within(sheet).getByText("Invited by Ana")).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Let in A new person, Invited by Ana" })).toBeTruthy();
    await go("People");
    expect(within(sheet).getByText("Waiting for an admin")).toBeTruthy();
  });

  it("tells a paused or limited person why they cannot write", async () => {
    const paused = { ...owner, owner: false, pausedUntil: SOON };
    const s = setup((d) => ({ ...d, people: [paused, ana], canPost: false }));
    await s.base.do(s.services.ctx, { kind: "accept", inviteId: s.base.invites(s.services.ctx)[0]?.id ?? "" });
    const gid = s.base.list(s.services.ctx)[0]?.conversationId;
    if (gid === undefined) throw new Error("no group");
    render(<GroupChat services={s.services} copy={copy} groupId={gid} chats={[]} onLeft={() => undefined} footer={<p>composer</p>} />);
    expect(screen.getByText(`You are paused until about t${String(SOON * 1000)}`)).toBeTruthy();
    expect(screen.queryByText("composer")).toBeNull();
    cleanup();
    const limited = setup((d) => ({ ...d, people: [{ ...owner, limits: ["react"] as const, limitsUntil: null }, ana] }));
    await limited.base.do(limited.services.ctx, { kind: "accept", inviteId: limited.base.invites(limited.services.ctx)[0]?.id ?? "" });
    const other = limited.base.list(limited.services.ctx)[0]?.conversationId;
    if (other === undefined) throw new Error("no group");
    render(<GroupChat services={limited.services} copy={copy} groupId={other} chats={[]} onLeft={() => undefined} footer={<p>composer</p>} />);
    expect(screen.getByText("You cannot react")).toBeTruthy();
    expect(screen.getByText("composer")).toBeTruthy();
  });

  it("takes the message box away as soon as Core says they are paused, even apart from the group view", async () => {
    let pausedUntil: number | null = null;
    const s = setup((d) => ({ ...d, people: [{ ...owner, owner: false, pausedUntil }, ana], canPost: pausedUntil === null }));
    await s.base.do(s.services.ctx, { kind: "accept", inviteId: s.base.invites(s.services.ctx)[0]?.id ?? "" });
    const gid = s.base.list(s.services.ctx)[0]?.conversationId;
    if (gid === undefined) throw new Error("no group");
    const composer = () => <GroupComposer attachmentCopy={testCopy.attachments} services={s.services} copy={copy} groupId={gid} draft="hello" onDraftChange={() => undefined} trailing={<button type="button">more places</button>} />;
    const view = render(composer());
    expect(screen.getByRole("textbox", { name: "Message the group" })).toBeTruthy();
    pausedUntil = SOON;
    // Core tells the screen through its change feed; the same composer reads again.
    await act(async () => { await s.base.do(s.services.ctx, { kind: "send_text", conversationId: gid, text: "x" }); });
    view.rerender(composer());
    await waitFor(() => { expect(screen.queryByRole("textbox", { name: "Message the group" })).toBeNull(); });
    expect(screen.getByRole("button", { name: "more places" })).toBeTruthy();
  });

  it("counts down the wait of slow mode before the next message", async () => {
    const s = setup((d) => ({ ...d, slowMode: 30, nextMessageMs: Date.now() + 30_000 }));
    await s.base.do(s.services.ctx, { kind: "accept", inviteId: s.base.invites(s.services.ctx)[0]?.id ?? "" });
    const gid = s.base.list(s.services.ctx)[0]?.conversationId;
    if (gid === undefined) throw new Error("no group");
    function Host() {
      const [draft, setDraft] = useState("hello");
      return <GroupComposer attachmentCopy={testCopy.attachments} services={s.services} copy={copy} groupId={gid ?? ("" as never)} draft={draft} onDraftChange={setDraft} />;
    }
    render(<Host />);
    expect(screen.getByText(/^People wait 30 seconds between messages · You can send again in \d+ s$/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  });

  it("says in the poll sheet why a poll was not made", async () => {
    const s = setup((d) => d);
    await s.base.do(s.services.ctx, { kind: "accept", inviteId: s.base.invites(s.services.ctx)[0]?.id ?? "" });
    const gid = s.base.list(s.services.ctx)[0]?.conversationId;
    if (gid === undefined) throw new Error("no group");
    if (s.services.client.groups !== undefined) s.services.client.groups.do = () => Promise.resolve({ ok: false as const, refused: "slow_mode" });
    render(<GroupComposer attachmentCopy={testCopy.attachments} services={s.services} copy={copy} groupId={gid} draft="" onDraftChange={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: copy.chat.more }));
    await userEvent.click(screen.getByRole("button", { name: copy.poll.create }));
    const sheet = await screen.findByRole("dialog", { name: copy.poll.title });
    await userEvent.type(within(sheet).getByRole("textbox", { name: copy.poll.question }), "Lunch?");
    await userEvent.type(within(sheet).getByRole("textbox", { name: copy.poll.option(1) }), "Noon");
    await userEvent.type(within(sheet).getByRole("textbox", { name: copy.poll.option(2) }), "One");
    await userEvent.click(within(sheet).getByRole("button", { name: copy.poll.submit }));
    expect((await within(sheet).findByRole("alert")).textContent).toBe("Refused: slow_mode");
    expect(within(sheet).getByRole<HTMLInputElement>("textbox", { name: copy.poll.question }).value).toBe("Lunch?");
  });

  it("says who blocked, paused and slowed in Recent changes", async () => {
    const notice: GroupNoticeView = { atMs: 5, byAccount: "acct-me", changes: [
      { field: "person_paused", from: "", to: "acct-ana", loosened: false },
      { field: "person_unpaused", from: "", to: "acct-me", loosened: false },
      { field: "slow_mode", from: "off", to: "30", loosened: false },
    ] };
    const { sheet } = await open(manager([owner, ana]), [notice]);
    await go("More controls", "Recent changes");
    expect(within(sheet).getByText("You paused Ana")).toBeTruthy();
    expect(within(sheet).getByText("You ended your pause")).toBeTruthy();
    expect(within(sheet).getByText("You set slow mode: people wait 30 seconds between messages")).toBeTruthy();
  });
});

describe("focus on a person's page", () => {
  it("goes to the question, and back to the same button when it is called off", async () => {
    const { sheet } = await open((d) => ({ ...d, people: [owner, { ...ana, canBlock: true }], canBlock: true }));
    await userEvent.click(within(sheet).getByRole("button", { name: /People/ }));
    await userEvent.click(within(sheet).getByRole("button", { name: /Ana/ }));
    await userEvent.click(within(sheet).getByRole("button", { name: copy.person.makeOwner }));
    const question = within(sheet).getByRole("group", { name: copy.person.makeOwnerAsk("Ana") });
    expect(document.activeElement).toBe(question);
    await userEvent.click(within(question).getByRole("button", { name: copy.members.cancel }));
    expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: copy.person.makeOwner }));
  });
});
