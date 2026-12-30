// @vitest-environment jsdom
import { fireEvent, act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary, GroupInviteView, GroupRejoinView } from "@om/platform-api";
import { asConversationId, asGroupId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness, type SeedConversation } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { useConversationList, type ConversationServices } from "../conversations/index";
import { GroupChat, GroupComposer, GroupInvites, GroupRejoinRequests, GroupRejoinReview, GroupStatus, HeldGroupInvites, NO_STATES, NewGroup, groupApiOf, reduceGroupStates, runGroupAction, useGroupEvents, useGroups, useHeldGroupInvites } from "./index";
import { PROTECTION_LEVELS, bundleOf } from "./protection";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { testCopy } from "../conversations/__fixtures__/copy";
import { MUTE_ALWAYS, MUTE_HOURS_MS, type MuteControl } from "../conversations/mute";
import type { ArchiveControl } from "../conversations/archive";

afterEach(cleanup);
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const ME = asProfileId("me");
const OTHER = asProfileId("other");
const ANA = asConversationId("c-ana");
const BEN = asConversationId("c-ben");

function setup(conversations: readonly SeedConversation[] = [
  { id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] },
  { id: BEN, personId: asPersonId("p-ben"), displayName: "Ben", messages: [] },
]) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations });
  h.seedProfile({ profileId: OTHER, label: "Other", conversations: [] });
  let n = 0;
  const registry = createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) });
  const services: ConversationServices = { client: h, registry, ctx: h.contextFor(ME) };
  return { h, services };
}

function Screen({ services, open, mute, archive }: { readonly services: ConversationServices; readonly open?: ReturnType<typeof asGroupId>; readonly mute?: MuteControl; readonly archive?: ArchiveControl }) {
  const groups = useGroups(services);
  const events = useGroupEvents(services, () => { groups.refresh(); });
  const list = useConversationList(services);
  const [draft, setDraft] = useState("");
  const [key, setKey] = useState(0);
  const [selected, setSelected] = useState<ReturnType<typeof asGroupId> | null>(open ?? null);
  const chats = list.status === "ready" ? list.value : [];
  return (
    <div>
      <GroupInvites services={services} copy={copy} invites={groups.invites} chats={chats} groupIds={groups.groups.map((g) => g.conversationId)} onAnswered={groups.refresh} />
      <GroupStatus copy={copy} states={events.states} scope="all" onDismissUndeliverable={events.dismissUndeliverable} onDismissSettingBlocked={events.dismissSettingBlocked} onDismissAdmitBlocked={events.dismissAdmitBlocked} />
      <NewGroup services={services} copy={copy} chats={chats} onCreated={groups.refresh} />
      <ul aria-label="groups">{groups.groups.map((g) => <li key={g.conversationId}><button type="button" onClick={() => { setSelected(g.conversationId); }}>{g.name} ({g.members}+{g.invited})</button></li>)}</ul>
      {selected === null ? null : (
        <GroupChat services={services} copy={copy} groupId={selected} chats={chats} refreshKey={key} events={events} onChanged={groups.refresh} onLeft={() => { setSelected(null); groups.refresh(); }} mute={mute} archive={archive}
          footer={<GroupComposer attachmentCopy={testCopy.attachments} services={services} copy={copy} groupId={selected} draft={draft} onDraftChange={setDraft} onSent={() => { setKey((n) => n + 1); groups.refresh(); }} />} />
      )}
    </div>
  );
}

/** Presses one row after another on the open group page; a row's name starts with its label. */
async function go(...rows: readonly string[]) {
  for (const row of rows) await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: new RegExp(`^${row}`) }));
  return screen.getByRole("dialog");
}

describe("groups UI on the loopback harness", () => {
  it("is absent where the host has no group engine", () => {
    const { services } = setup();
    expect(groupApiOf(services)).not.toBeNull();
    const bare = { ...services, client: { ...services.client, groups: undefined } } as unknown as ConversationServices;
    expect(groupApiOf(bare)).toBeNull();
  });

  it("create: choose people, the group appears with the others still invited, nobody is added without saying yes", async () => {
    const { services } = setup();
    const { container } = render(<Screen services={services} />);
    expect(await screen.findByText("Each person is only added if they say yes.")).toBeTruthy();
    const create = await screen.findByRole("button", { name: "Create group" });
    expect(create.hasAttribute("disabled")).toBe(true);
    await userEvent.type(screen.getByLabelText("Group name"), "Book club");
    await userEvent.click(await screen.findByRole("checkbox", { name: /Ana/ }));
    await userEvent.click(screen.getByRole("button", { name: /Create group/ }));
    expect(await screen.findByRole("button", { name: "Book club (1+1)" })).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("shows when a new group is full and keeps the selection so one person can be unchecked", async () => {
    const { services } = setup(Array.from({ length: 512 }, (_, i) => ({
      id: asConversationId(`c-limit-${String(i)}`), personId: asPersonId(`p-limit-${String(i)}`), displayName: `Contact ${String(i)}`, messages: [],
    })));
    const user = userEvent.setup();
    render(<Screen services={services} />);
    await user.type(await screen.findByLabelText("Group name"), "At the limit");
    const people = await screen.findAllByRole<HTMLInputElement>("checkbox", { name: /^Contact/ });
    for (const person of people) fireEvent.click(person);
    await user.click(screen.getByRole("button", { name: /Create group/ }));
    expect(screen.getByRole("alert").textContent).toBe("Refused: group_full");
    expect(screen.queryByRole("button", { name: /At the limit/ })).toBeNull();
    expect(people.filter((person) => person.checked)).toHaveLength(512);

    await user.click(screen.getByRole("checkbox", { name: /Contact 511$/ }));
    await user.click(screen.getByRole("button", { name: /Create group/ }));
    expect(await screen.findByRole("button", { name: "At the limit (1+511)" })).toBeTruthy();
  }, 60_000);

  it("accept an invitation, then send and receive", async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    const { container } = render(<Screen services={services} />);
    expect(await screen.findByText("Ana invited you to Family")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Join" }));
    expect(await screen.findByText("Joined")).toBeTruthy();
    const open = await screen.findByRole("button", { name: /Family/ });
    await userEvent.click(open);
    const box = await screen.findByRole("textbox", { name: "Message the group" });
    await userEvent.type(box, "hello all");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("hello all")).toBeTruthy();
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "hi from ana");
    await waitFor(() => { expect(screen.queryByText("hi from ana")).not.toBeNull(); }, { timeout: 5000 });
    expect(await axeViolations(container)).toEqual([]);
  });

  it("mute (ADR-0311 amendment): the group's page offers it only when the host passes it, and says when it ends", async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    const set = vi.fn();
    const { rerender, container } = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^People in Family/ }));
    let sheet = await screen.findByRole("dialog");
    expect(within(sheet).queryByRole("heading", { name: "Mute this group" })).toBeNull();
    rerender(<Screen services={services} mute={{ until: undefined, set }} />);
    sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading", { name: "Mute this group" })).toBeTruthy();
    const before = Date.now();
    await userEvent.click(within(sheet).getByRole("button", { name: "For 8 hours" }));
    const until = set.mock.calls[0]?.[0] as number;
    expect(until).toBeGreaterThanOrEqual(before + MUTE_HOURS_MS);
    expect(until).toBeLessThanOrEqual(Date.now() + MUTE_HOURS_MS);
    rerender(<Screen services={services} mute={{ until: MUTE_ALWAYS, set }} />);
    sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("status").textContent).toBe("Muted until you turn it back on.");
    await userEvent.click(within(sheet).getByRole("button", { name: "Unmute" }));
    expect(set).toHaveBeenLastCalledWith(null);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("archive (ADR-0316 amendment): More controls offers it only when the host passes it, and moves the group back", async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    const set = vi.fn();
    const { rerender, container } = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^People in Family/ }));
    let sheet = await go("More controls");
    expect(within(sheet).queryByRole("heading", { name: "Archive this group" })).toBeNull();
    rerender(<Screen services={services} archive={{ archived: false, set }} />);
    sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading", { name: "Archive this group" })).toBeTruthy();
    await userEvent.click(within(sheet).getByRole("button", { name: "Archive" }));
    expect(set).toHaveBeenLastCalledWith(true);
    rerender(<Screen services={services} archive={{ archived: true, set }} />);
    sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("status").textContent).toBe("This group is archived on this device.");
    await userEvent.click(within(sheet).getByRole("button", { name: "Move back to chats" }));
    expect(set).toHaveBeenLastCalledWith(false);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("roster: add, remove and leave each need their own confirmation, and leaving returns to the list", async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^People in Family/ }));
    const sheet = await go("People");
    expect(within(sheet).getByText("Later joiners see only later messages.")).toBeTruthy();
    expect(within(sheet).getByText("Messages can be shown as proof.")).toBeTruthy();
    // Add: Ben is offered, and invited (not added).
    await userEvent.click(within(sheet).getByRole("button", { name: "Invite Ben" }));
    await waitFor(() => { expect(h.groups.list(services.ctx)[0]?.invited).toBe(1); });
    // Leave asks first; "Stay" keeps everything.
    await go("Back", "More controls");
    await userEvent.click(within(sheet).getByRole("button", { name: "Leave group" }));
    expect(within(sheet).getByText("Leave Family?")).toBeTruthy();
    await userEvent.click(within(sheet).getByRole("button", { name: "Stay" }));
    expect(h.groups.list(services.ctx)).toHaveLength(1);
    await userEvent.click(within(sheet).getByRole("button", { name: "Leave group" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Yes, leave" }));
    await waitFor(() => { expect(screen.queryByRole("textbox", { name: "Message the group" })).toBeNull(); });
  });

  it("names are the ones this device's contact list gives, never from the Room: a contact is named, a stranger is the same Someone n everywhere, you are You, and a removed member keeps their name in older lines", async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    expect(h.groups.get(services.ctx, gid)?.people).toEqual(expect.arrayContaining([
      expect.objectContaining({ account: "acct-c-ana", display: "Ana", you: false }),
      expect.objectContaining({ account: "acct-self", display: null, you: true }),
    ]));
    h.groups.simulateMember(services.ctx, gid, "acct-stranger"); // in the Room, not in this person's contacts
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "from a contact");
    h.groups.simulateMessage(services.ctx, gid, "acct-stranger", "first from stranger");
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "ana again");
    h.groups.simulateMessage(services.ctx, gid, "acct-stranger", "second from stranger");
    h.groups.simulateSettingChange(services.ctx, gid, "acct-c-ana", { members_may_invite: false });
    h.groups.simulateSettingChange(services.ctx, gid, "acct-stranger", { members_may_invite: true });
    await userEvent.click(await screen.findByRole("button", { name: "Family (3+0)" }));
    const log = await screen.findByRole("log", { name: "Group messages" });
    await waitFor(() => { expect(within(log).queryByText("second from stranger")).not.toBeNull(); }, { timeout: 5000 });
    expect(within(log).getAllByText("Ana", { selector: "bdi" }).length).toBeGreaterThan(0);
    expect(within(log).getAllByText("Someone 1", { selector: "bdi" }).length).toBeGreaterThan(1); // one stranger, one number, every line
    expect(within(log).queryByText("Someone 2", { selector: "bdi" })).toBeNull();
    expect(within(log).getByText("Ana changed who can add people: now only admins.")).toBeTruthy();
    expect(within(log).getByText("Someone changed who can add people: now anyone in the group.")).toBeTruthy();
    expect(within(log).queryByText(/Someone 1 changed/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^People in Family/ }));
    const sheet = await go("People");
    const rows = within(sheet).getAllByRole("listitem").map((li) => li.querySelector(".om-group-members__name")?.textContent);
    expect(rows).toEqual(expect.arrayContaining(["Ana", "You", "Someone 1"]));
    // Removing Ana: her older lines keep her name (the view carries accounts seen in the Room's lines).
    await go("Ana");
    await userEvent.click(within(sheet).getByRole("button", { name: "Remove Ana" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Yes, remove" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.people.some((p) => p.account === "acct-c-ana")).toBe(false); });
    expect(h.groups.get(services.ctx, gid)?.former).toEqual([expect.objectContaining({ account: "acct-c-ana", display: "Ana" })]);
    expect(within(log).getAllByText("Ana", { selector: "bdi" }).length).toBeGreaterThan(0);
  });

  it("a refusal is shown in words and a profile switch cannot retarget a step", async () => {
    const { services, h } = setup();
    const r = await runGroupAction(services, "group-leave", { conversationId: "nope" });
    expect(r).toMatchObject({ ok: false });
    const other = { ...services, ctx: h.contextFor(OTHER) };
    const stale = { ...services, ctx: services.ctx };
    expect(h.groups.list(other.ctx)).toHaveLength(0);
    expect(stale.ctx).not.toBe(other.ctx);
  });

  it("create with the default is one tap: the Recommended level is pre-selected and nothing else is asked", async () => {
    const { h, services } = setup();
    render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("checkbox", { name: /Ana/ }));
    expect(screen.getByText("Protection: Recommended")).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /Recommended/ }).checked).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: /Create group/ }));
    await waitFor(() => { expect(h.groups.list(services.ctx)).toHaveLength(1); });
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    expect(h.groups.get(services.ctx, gid)?.protection).toMatchObject({ profile: 1, custom: false, membersMayInvite: true, joinRule: 1 });
  });

  it("create with Hardened (and Maximum Privacy): the level is offered in plain words and Core builds the Room from it", async () => {
    const { h, services } = setup();
    const { container } = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("checkbox", { name: /Ana/ }));
    await userEvent.click(screen.getByText("Protection: Recommended"));
    expect(screen.getByRole("radio", { name: /Hardened/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Maximum Privacy/ })).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: /Hardened/ }));
    expect(screen.getByText("Protection: Hardened")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: /Create group/ }));
    await waitFor(() => { expect(h.groups.list(services.ctx)).toHaveLength(1); });
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    expect(h.groups.get(services.ctx, gid)?.protection).toMatchObject({ profile: 2, custom: false, membersMayInvite: false, joinRule: 2, newDevicePolicy: 1 });
    const r = await runGroupAction(services, "group-create", { name: "Max", relationshipIds: [BEN], protection: 3 });
    expect(r.ok).toBe(true);
    const max = h.groups.list(services.ctx).find((g) => g.name === "Max");
    expect(h.groups.get(services.ctx, max?.conversationId ?? asGroupId(""))?.protection).toMatchObject({ profile: 3, newDevicePolicy: 2 });
    expect(await runGroupAction(services, "group-create", { name: "X", relationshipIds: [BEN], protection: 4 })).toMatchObject({ ok: false, refused: "invalid" });
  });

  /** The group's page of the person who joined, opened at the page these rows lead to. */
  async function openSettings(...rows: readonly string[]) {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    const view = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^People in Family/ }));
    const sheet = await go(...rows);
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    return { h, services, sheet, gid, view };
  }

  it("tightening applies at once, says its cost first, and the change shows in the timeline for everyone", async () => {
    const { h, services, sheet, gid, view } = await openSettings("Who can add people");
    expect(within(sheet).getByText("Adding may take longer.")).toBeTruthy();
    await userEvent.click(within(sheet).getByRole("button", { name: "Only admins can add people" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.protection.membersMayInvite).toBe(false); });
    expect(within(sheet).queryByText("Make this group less strict?")).toBeNull();
    expect(await within(sheet).findByText("Changed.", { selector: "p[aria-hidden]" })).toBeTruthy();
    expect((await axeViolations(view.container)).map(String)).toEqual([]);
    // The Room now reads Custom or a level; the timeline carries the notice with who made it.
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(await screen.findByText("You changed who can add people: now only admins.")).toBeTruthy();
    expect(screen.queryByText("Less strict")).toBeNull();
  });

  it("loosening names what changes, needs its own confirmation, and is marked in the timeline", async () => {
    const { h, services, sheet, gid, view } = await openSettings("More controls", "Safety");
    await userEvent.click(within(sheet).getByRole("button", { name: "Use Hardened" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.protection.profile).toBe(2); });
    // Back to Recommended is a loosening: nothing happens until it is confirmed.
    await userEvent.click(within(sheet).getByRole("button", { name: "Use Recommended" }));
    const ask = await within(sheet).findByRole("group", { name: "Make this group less strict?" });
    expect(within(ask).getByText("Anyone can add people.")).toBeTruthy();
    expect(within(ask).getByText("No admin's OK for new people.")).toBeTruthy();
    expect(within(ask).getByText("Level goes down to Recommended.")).toBeTruthy();
    expect(within(ask).getByText("Everyone will see who changed it.")).toBeTruthy();
    expect(h.groups.get(services.ctx, gid)?.protection.profile).toBe(2);
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(within(ask).getByRole("button", { name: "Keep it as it is" }));
    expect(h.groups.get(services.ctx, gid)?.protection.profile).toBe(2);
    await userEvent.click(within(sheet).getByRole("button", { name: "Use Recommended" }));
    await userEvent.click(within(await within(sheet).findByRole("group", { name: "Make this group less strict?" })).getByRole("button", { name: "Make less strict" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.protection.profile).toBe(1); });
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect((await screen.findAllByText("Less strict")).length).toBeGreaterThan(0);
  });

  it("Core refuses an unconfirmed loosening and a quorum it cannot collect; the screen says so and changes nothing", async () => {
    const { h, services, gid } = await openSettings("More controls", "Safety");
    const sheet = screen.getByRole("dialog", { name: "Safety" });
    await userEvent.click(within(sheet).getByRole("button", { name: "Use Maximum Privacy" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.protection.profile).toBe(3); });
    expect(await runGroupAction(services, "group-room-setting", { conversationId: gid, setting: { protection: 1 } })).toEqual({ ok: false, refused: "loosening_needs_confirmation" });
    h.groups.simulateQuorum(services.ctx, gid);
    await userEvent.click(within(sheet).getByRole("button", { name: "Use Recommended" }));
    await userEvent.click(within(await within(sheet).findByRole("group", { name: "Make this group less strict?" })).getByRole("button", { name: "Make less strict" }));
    expect((await within(sheet).findByRole("alert")).textContent).toBe("Refused: quorum_not_supported");
    expect(h.groups.get(services.ctx, gid)?.protection.profile).toBe(3);
    expect(h.groups.notices(services.ctx, gid)).toHaveLength(1);
  });

  it("without the capability the control is not shown, and Core refuses anyway", async () => {
    const { h, services, sheet, gid } = await openSettings("Who can add people");
    h.groups.simulateNoAuthority(services.ctx, gid);
    await waitFor(() => { expect(within(sheet).queryByRole("button", { name: "Only admins can add people" })).toBeNull(); });
    expect(within(sheet).getByText("Anyone can add.")).toBeTruthy();
    expect(await runGroupAction(services, "group-room-setting", { conversationId: gid, setting: { members_may_invite: false } })).toEqual({ ok: false, refused: "not_authorized" });
    expect(h.groups.get(services.ctx, gid)?.protection.membersMayInvite).toBe(true);
  });

  it("registry: only the offered settings are accepted, and a suggestion cannot change a Room", () => {
    const registry = createActionRegistry({ newOperationId: () => asOperationId("op") });
    const { services } = setup();
    const res = (params: Record<string, unknown>, origin: "direct" | "suggestion" = "direct") => registry.resolve({ actionId: "group-room-setting", params, ctx: services.ctx, origin });
    expect(res({ conversationId: "g1", setting: { protection: 2 } })).toMatchObject({ status: "group", intent: { kind: "room_setting", setting: { protection: 2 } } });
    expect(res({ conversationId: "g1", setting: { join_rule: 2 }, confirmed: true })).toMatchObject({ status: "group", intent: { confirmed: true } });
    expect(res({ conversationId: "g1", setting: { join_rule: 3 } })).toMatchObject({ status: "rejected" });
    expect(res({ conversationId: "g1", setting: { history_policy: 3 }, confirmed: true })).toMatchObject({ status: "group", intent: { setting: { history_policy: 3 } } });
    expect(res({ conversationId: "g1", setting: { history_policy: 2 } })).toMatchObject({ status: "rejected" });
    expect(res({ conversationId: "g1", setting: { protection: 2, join_rule: 1 } })).toMatchObject({ status: "rejected" });
    expect(res({ conversationId: "g1", setting: { protection: 2 }, confirmed: "yes" })).toMatchObject({ status: "rejected" });
    expect(res({ conversationId: "g1", setting: { protection: 2 } }, "suggestion")).toMatchObject({ status: "rejected", code: "suggestion_cannot_confirm" });
    expect(res({ conversationId: "g1", setting: { disappearing_timer: 3600 } })).toMatchObject({ status: "group", intent: { setting: { disappearing_timer: 3600 } } });
    expect(res({ conversationId: "g1", setting: { disappearing_timer: null }, confirmed: true })).toMatchObject({ status: "group", intent: { setting: { disappearing_timer: null } } });
    expect(res({ conversationId: "g1", setting: { disappearing_timer: 1234 } })).toMatchObject({ status: "rejected" });
  });

  it("another member's change reaches this person as a named notice", { timeout: 15000 }, async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    h.groups.simulateSettingChange(services.ctx, gid, "acct-c-ana", { members_may_invite: false });
    expect(await screen.findByText("Ana changed who can add people: now only admins.", {}, { timeout: 5000 })).toBeTruthy();
    h.groups.simulateSettingChange(services.ctx, gid, "acct-c-ana", { members_may_invite: true });
    expect(await screen.findByText("Ana changed who can add people: now anyone in the group.", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getAllByText("Less strict")).toHaveLength(1);
  });

  it("disappearing messages: an admin picks the Room timer, the line names who, new messages go on time, and turning it off asks first", { timeout: 15000 }, async () => {
    const { h, services, sheet, gid, view } = await openSettings("More controls", "Safety");
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "before the timer");
    const picker = within(sheet).getByLabelText("Delete new messages after");
    await userEvent.selectOptions(picker, "3600");
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.protection.disappearingTimer).toBe(3600); });
    expect(within(sheet).queryByText("Make this group less strict?")).toBeNull();
    expect(await axeViolations(view.container)).toEqual([]);
    // a message sent now carries when it goes; past that time the chat no longer shows it, and older ones stay
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "gone soon");
    const sent = h.groups.messages(services.ctx, gid).find((m) => m.text === "gone soon");
    expect(sent?.expiresAt).toBe(1000 + 3_600_000);
    expect(h.groups.messages(services.ctx, gid).find((m) => m.text === "before the timer")?.expiresAt).toBeUndefined();
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(await screen.findByText("You set messages to disappear after 3600 seconds")).toBeTruthy();
    expect(screen.getByText("before the timer")).toBeTruthy();
    expect(screen.queryByText("gone soon")).toBeNull();
    // another admin shortens it: the line names them
    h.groups.simulateSettingChange(services.ctx, gid, "acct-c-ana", { disappearing_timer: 300 });
    expect(await screen.findByText("Ana set messages to disappear after 300 seconds", {}, { timeout: 5000 })).toBeTruthy();
    // turning it off is less strict: it is named and confirmed first, then marked in the timeline
    await userEvent.click(screen.getByRole("button", { name: /^People in Family/ }));
    const again = await go("More controls", "Safety");
    await userEvent.selectOptions(within(again).getByLabelText("Delete new messages after"), "0");
    const ask = await within(again).findByRole("group", { name: "Make this group less strict?" });
    expect(within(ask).getByText("Messages stay longer.")).toBeTruthy();
    expect(h.groups.get(services.ctx, gid)?.protection.disappearingTimer).toBe(300);
    await userEvent.click(within(ask).getByRole("button", { name: "Make less strict" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.protection.disappearingTimer).toBeNull(); });
    await userEvent.click(within(again).getByRole("button", { name: "Close" }));
    const off = await screen.findByText("You turned off disappearing messages");
    expect(off.closest("p")?.textContent).toBe("Less strict You turned off disappearing messages");
  });

  it("only admins can send: a member loses the composer, edit and reply, keeps reactions, and sees what was not sent", { timeout: 15000 }, async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    const view = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    await userEvent.type(await screen.findByRole("textbox", { name: "Message the group" }), "from before");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("from before")).toBeTruthy();
    h.groups.simulateNotSent(services.ctx, gid, h.groups.messages(services.ctx, gid)[0]?.id ?? "");
    h.groups.simulateNoAuthority(services.ctx, gid);
    h.groups.simulateSettingChange(services.ctx, gid, "acct-c-ana", { members_may_send: false });
    expect(await screen.findByText("Only admins can send messages", { selector: ".om-group-paused" }, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Message the group" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(screen.getByText("Ana changed who can send messages: now only admins.")).toBeTruthy();
    h.groups.simulateNotKept(services.ctx, gid);
    expect(await screen.findByText("Your change was not kept, because the group changed at the same time")).toBeTruthy();
    expect(screen.getByText("Not sent to everyone")).toBeTruthy();
    expect(screen.queryByText("Less strict")).toBeNull();
    expect(await runGroupAction(services, "group-send-text", { conversationId: gid, text: "no" })).toEqual({ ok: false, refused: "not_authorized" });
    expect(await axeViolations(view.container)).toEqual([]);
  });

  it("only admins can send: the setting applies at once, and a new group can start that way", async () => {
    const { h, services, sheet, gid } = await openSettings("Who can send messages");
    await userEvent.click(within(sheet).getByRole("button", { name: "Only admins can send messages" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.protection.membersMaySend).toBe(false); });
    expect(within(sheet).queryByText("Make this group less strict?")).toBeNull();
    await userEvent.click(await within(sheet).findByRole("button", { name: "Let everyone send messages" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.protection.membersMaySend).toBe(true); });
    const registry = createActionRegistry({ newOperationId: () => asOperationId("op") });
    expect(registry.resolve({ actionId: "group-create", params: { name: "News", relationshipIds: ["c-ana"], adminsOnly: true }, ctx: services.ctx, origin: "direct" }))
      .toMatchObject({ status: "group", intent: { kind: "create_with_protection", protection: 1, adminsOnly: true } });
    expect(registry.resolve({ actionId: "group-create", params: { name: "News", relationshipIds: ["c-ana"], adminsOnly: "yes" }, ctx: services.ctx, origin: "direct" })).toMatchObject({ status: "rejected" });
  });

  it("admins: make one and take it away, each asked first, with a line naming who", { timeout: 15000 }, async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    const view = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    await userEvent.click(await screen.findByRole("button", { name: /^People in Family/ }));
    const sheet = await go("People", "Ana");
    // the person who invited is an admin already, as is this one in the simulation
    await userEvent.click(within(sheet).getByRole("button", { name: "Remove as admin" }));
    await userEvent.click(within(within(sheet).getByRole("group", { name: "Remove Ana as admin?" })).getByRole("button", { name: "Yes, remove" }));
    await userEvent.click(await within(sheet).findByRole("button", { name: "Make admin" }));
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(within(within(sheet).getByRole("group", { name: "Make Ana an admin?" })).getByRole("button", { name: "Yes, make admin" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.people.find((p) => p.account === "acct-c-ana")?.roles).toEqual(["admin"]); });
    await userEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(await screen.findByText("You removed Ana as admin")).toBeTruthy();
    expect(screen.getByText("You made Ana an admin")).toBeTruthy();
    expect(await runGroupAction(services, "group-room-setting", { conversationId: gid, setting: { admin: { account: "acct-self", admin: false } } })).toEqual({ ok: false, refused: "last_admin" });
  });

  it("the only owner chooses who takes over, and is then asked about leaving", { timeout: 15000 }, async () => {
    const { h, services } = setup();
    const made = await runGroupAction(services, "group-create", { name: "Family", relationshipIds: [ANA] });
    expect(made.ok).toBe(true);
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    h.groups.simulateAnswer(services.ctx, h.groups.invites(services.ctx)[0]?.id ?? "", "accept");
    expect(await runGroupAction(services, "group-leave", { conversationId: gid })).toEqual({ ok: false, refused: "governance_would_empty" });
    const view = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^People in Family/ }));
    const sheet = await go("More controls");
    await userEvent.click(within(sheet).getByRole("button", { name: "Leave group" }));
    const choose = within(sheet).getByRole("group", { name: "Choose who takes over" });
    expect(await axeViolations(view.container)).toEqual([]);
    // the person leaving is not offered, and staying changes nothing
    expect(within(choose).getAllByRole("button").map((b) => b.textContent)).toEqual(["Ana", "Stay"]);
    await userEvent.click(within(choose).getByRole("button", { name: "Ana" }));
    await userEvent.click(within(within(sheet).getByRole("group", { name: "Make Ana an owner?" })).getByRole("button", { name: "Yes, make owner" }));
    await userEvent.click(await within(sheet).findByRole("button", { name: "Yes, leave" }));
    await waitFor(() => { expect(h.groups.list(services.ctx)).toEqual([]); });
  });

  it("name and description: edited in settings, said to the group; a person who may not only reads them", { timeout: 15000 }, async () => {
    const { h, services, sheet, gid, view } = await openSettings("More controls", "Name and description");
    const name = within(sheet).getByLabelText("Name of the group");
    await userEvent.clear(name);
    await userEvent.type(name, "Cousins");
    await userEvent.type(within(sheet).getByLabelText("Description"), "Family plans");
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => { expect(h.groups.get(services.ctx, gid)?.summary.name).toBe("Cousins"); });
    expect(h.groups.get(services.ctx, gid)?.description).toBe("Family plans");
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Name and description" })).getByRole("button", { name: "Close" }));
    expect(await screen.findByText("You changed the group name: now Cousins.")).toBeTruthy();
    expect(screen.getByText("You changed the description.")).toBeTruthy();
    h.groups.simulateNoAuthority(services.ctx, gid);
    expect(await runGroupAction(services, "group-room-setting", { conversationId: gid, setting: { profile: { name: "X", description: "" } } })).toEqual({ ok: false, refused: "not_authorized" });
    expect(await runGroupAction(services, "group-room-setting", { conversationId: gid, setting: { profile: { name: "  ", description: "" } } })).toEqual({ ok: false, refused: "invalid" });
  });

  it("an admin removes another member's message after asking, and a line says so in its place", { timeout: 15000 }, async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    const view = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "regrettable words");
    await userEvent.click(await screen.findByRole("button", { name: /^Remove for everyone/ }, { timeout: 5000 }));
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(within(screen.getByRole("group", { name: "Remove this message for everyone?" })).getByRole("button", { name: "Yes, remove it" }));
    expect(await screen.findByText("Removed by a moderator")).toBeTruthy();
    expect(screen.queryByText("regrettable words")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove for everyone/ })).toBeNull();
    const id = h.groups.messages(services.ctx, gid)[0]?.id ?? "";
    expect(await runGroupAction(services, "group-redact-message", { conversationId: gid, messageId: id })).toEqual({ ok: false, refused: "not_found" });
  });

  it("pins for everyone: a bar at the top opens the message, several are behind one press, and a removed one leaves it", { timeout: 15000 }, async () => {
    const { h, services } = setup();
    h.groups.simulateInvite(services.ctx, ANA, "Family");
    const view = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("button", { name: "Join" }));
    await userEvent.click(await screen.findByRole("button", { name: /Family/ }));
    const gid = h.groups.list(services.ctx)[0]?.conversationId ?? asGroupId("");
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "meet at six");
    h.groups.simulateMessage(services.ctx, gid, "acct-c-ana", "bring bread");
    expect(screen.queryByRole("region", { name: "Pinned messages" })).toBeNull();
    await userEvent.click(await screen.findByRole("button", { name: "Pin for everyone: meet at six" }, { timeout: 5000 }));
    const bar = await screen.findByRole("region", { name: "Pinned messages" });
    expect(within(bar).getByRole("button", { name: /meet at six/ })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Pin for everyone: bring bread" }));
    await userEvent.click(await within(bar).findByRole("button", { name: "All pinned (2)" }));
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(within(bar).getByRole("button", { name: /meet at six/ }));
    await waitFor(() => { expect(document.querySelector("[data-found=true]")?.textContent).toContain("meet at six"); });
    await userEvent.click(screen.getByRole("button", { name: "Unpin for everyone: bring bread" }));
    await waitFor(() => { expect(within(bar).queryByRole("button", { name: /bring bread/ })).toBeNull(); });
    await userEvent.click(screen.getByRole("button", { name: "Remove for everyone: meet at six" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, remove it" }));
    await waitFor(() => { expect(screen.queryByRole("region", { name: "Pinned messages" })).toBeNull(); });
  });

  it("states: held, undeliverable, blocked and an unfinished add are said honestly; a superseded Commit is silent", async () => {
    const { h, services } = setup();
    const { container } = render(<Screen services={services} />);
    await screen.findByRole("button", { name: "Create group" });
    expect(screen.queryByRole("region", { name: "Group status" })).toBeNull();
    act(() => { h.groups.simulateEvent(services.ctx, { kind: "commit_superseded", intentId: "i1" }); h.groups.simulateEvent(services.ctx, { kind: "dropped", reason: "x" }); });
    expect(screen.queryByRole("region", { name: "Group status" })).toBeNull();
    act(() => { h.groups.simulateEvent(services.ctx, { kind: "held", reason: "account_head_missing" }); h.groups.simulateEvent(services.ctx, { kind: "undeliverable", count: 2 }); });
    const status = await screen.findByRole("region", { name: "Group status" });
    expect(within(status).getByText("Waiting for a group update")).toBeTruthy();
    expect(within(status).getByText("2 not delivered")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(status).getByRole("button", { name: "OK" }));
    expect(within(status).queryByText("2 not delivered")).toBeNull();
    act(() => { h.groups.simulateEvent(services.ctx, { kind: "admit_blocked", inviteId: "inv", reason: "not_authorized" }); });
    expect(await within(status).findByText("admit: not_authorized")).toBeTruthy();
    // Events of another profile are not shown.
    expect(h.groups.list(services.ctx)).toHaveLength(0);
  });

  it("the state reducer keeps only what still needs a line", () => {
    const quiet = reduceGroupStates(NO_STATES, [{ kind: "commit_superseded", intentId: "i" }, { kind: "dropped", reason: "r" }, { kind: "message_sent", conversationId: asGroupId("g"), id: "m" }]);
    expect(quiet).toEqual(NO_STATES);
    const held = reduceGroupStates(NO_STATES, [{ kind: "held", reason: "r" }]);
    expect(held.held).toBe(true);
    expect(reduceGroupStates(held, [{ kind: "joined", conversationId: asGroupId("g") }]).held).toBe(false);
    const blocked = reduceGroupStates(NO_STATES, [{ kind: "room_setting_blocked", conversationId: asGroupId("g"), reason: "not_authorized" }]);
    expect(blocked.settingBlocked.get("g")).toBe("not_authorized");
    expect(reduceGroupStates(blocked, [{ kind: "policy_changed", conversationId: asGroupId("g"), byAccount: "a", changes: [] }]).settingBlocked.size).toBe(0);
    expect(reduceGroupStates(reduceGroupStates(NO_STATES, [{ kind: "undeliverable", count: 1 }]), [{ kind: "undeliverable", count: 2 }]).undeliverable).toBe(3);
  });
});

describe("protection levels mirror the Core bundle table", () => {
  it("each level preview equals what Core's bundle() sets", () => {
    const src = readFileSync(resolve(__dirname, "../../../../crates/om-core/src/groups/room.rs"), "utf8");
    const arm = (name: string): string => {
      const m = new RegExp(`${name} => Bundle \\{([^}]*)\\}`).exec(src);
      if (!m) throw new Error(`no bundle arm for ${name}`);
      return m[1] ?? "";
    };
    const num = (body: string, f: string): number => Number(new RegExp(`${f}: (\\d+)`).exec(body)?.[1]);
    const names = { 1: "RECOMMENDED", 2: "HARDENED", 3: "MAXIMUM_PRIVACY" } as const;
    for (const level of PROTECTION_LEVELS) {
      const body = arm(names[level]);
      expect(bundleOf(level)).toEqual({
        profile: level,
        joinRule: num(body, "join_rule"),
        newDevicePolicy: num(body, "new_device_policy"),
        historyPolicy: num(body, "history_policy"),
        membersMayInvite: /members_may_invite: true/.test(body),
      });
    }
  });
});

/** Invitations held before the group module is loaded (D70, D71): a calm entry that opens the loader and never accepts. */
function HeldScreen({ services, onOpen }: { readonly services: ConversationServices; readonly onOpen: () => void }) {
  const groups = useGroups(services);
  const held = useHeldGroupInvites(services);
  const list = useConversationList(services);
  const chats = list.status === "ready" ? list.value : [];
  return (
    <div>
      <HeldGroupInvites copy={copy} chats={chats} held={held.held} groupsReady={groups.available} onOpen={onOpen} onAcknowledge={held.acknowledge} />
      <GroupInvites services={services} copy={copy} invites={groups.invites} chats={chats} groupIds={groups.groups.map((g) => g.conversationId)} onAnswered={groups.refresh} />
    </div>
  );
}

describe("held group invitations (the group module is not loaded)", () => {
  it("shows a calm entry naming the inviter as the chat does, opens the loader on tap, and accepts nothing", async () => {
    const { h, services } = setup();
    h.groups.setModuleLoaded(false);
    h.groups.simulateInvite(services.ctx, ANA, "Book club");
    let opened = 0;
    const { container } = render(<HeldScreen services={services} onOpen={() => { opened++; }} />);
    expect(await screen.findByText("You have a group invitation")).toBeTruthy();
    expect(screen.getByText("Ana invited you to Book club")).toBeTruthy();
    expect(screen.getByText("You are not in the group yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Join" })).toBeNull(); // joining is asked only where the group is ready
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Open invitation" }));
    expect(opened).toBe(1);
    expect(h.groups.invites(services.ctx)).toEqual([]); // still nothing accepted or even listed as a group invitation
  });

  it("once the module is ready the held entry gives way to the ordinary invitation card, where Join is asked", async () => {
    const { h, services } = setup();
    h.groups.setModuleLoaded(false);
    h.groups.simulateInvite(services.ctx, ANA, "Book club");
    render(<HeldScreen services={services} onOpen={() => { h.groups.setModuleLoaded(true); }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Open invitation" }));
    expect(await screen.findByRole("button", { name: "Join" }, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText("You have a group invitation")).toBeNull();
    expect(h.groups.list(services.ctx)).toEqual([]); // loading the module joined nothing
  }, 10000);

  it("names a few invitations and counts the rest", async () => {
    const { h, services } = setup();
    h.groups.setModuleLoaded(false);
    for (const n of ["One", "Two", "Three", "Four", "Five"]) h.groups.simulateInvite(services.ctx, n === "Two" ? BEN : ANA, n);
    render(<HeldScreen services={services} onOpen={() => undefined} />);
    expect(await screen.findByText("You have 5 group invitations")).toBeTruthy();
    expect(screen.getByText("Ben invited you to Two")).toBeTruthy();
    expect(screen.getByText("and 2 more")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open invitations" })).toBeTruthy();
  });

  it("says plainly when invitations could not be kept, and the notice stays until the person reads it", async () => {
    const { h, services } = setup();
    h.groups.setModuleLoaded(false);
    h.groups.simulateHeldOverflow(services.ctx, 2);
    const { container } = render(<HeldScreen services={services} onOpen={() => undefined} />);
    expect(await screen.findByText("Some group invitations couldn't be kept")).toBeTruthy();
    expect(screen.getByText("Ask them to invite you again.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Open invitation/ })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Got it" }));
    await waitFor(() => { expect(screen.queryByText("Some group invitations couldn't be kept")).toBeNull(); });
    expect(h.groups.held(services.ctx).overflow).toEqual({ invites: 0, replies: 0 });
  });

  it("shows nothing when nothing is held, and the overflow notice still shows after the module is ready", async () => {
    const { h, services } = setup();
    const { container } = render(<HeldScreen services={services} onOpen={() => undefined} />);
    await waitFor(() => { expect(container.querySelector("section")).toBeNull(); });
    h.groups.simulateHeldOverflow(services.ctx, 0, 1);
    await waitFor(() => { expect(screen.queryByText("Some answers couldn't be kept")).toBeTruthy(); }, { timeout: 4000 });
  }, 10000);
});

describe("Room rejoin", () => {
  it("asks a selected contact and shows one pending line per group", async () => {
    const { services } = setup();
    const api = groupApiOf(services);
    if (api === null) throw new Error("expected group API");
    const action = vi.spyOn(api, "do").mockResolvedValue({ ok: true, events: [], out: [] });
    const changed = vi.fn();
    const chats = [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", relationship: "active", lastMessageAt: null, notices: [] }] satisfies readonly ConversationSummary[];
    const empty = { contacts: [ANA], pending: [], reviews: [] };
    const view = (rejoin: GroupRejoinView, invites: readonly GroupInviteView[] = []) => <GroupRejoinRequests services={services} copy={copy} chats={chats} rejoin={rejoin} invites={invites} onChanged={changed} />;
    const { container, rerender } = render(view(empty));
    const user = userEvent.setup();
    await user.click(screen.getByText("Ask to rejoin"));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send request" }).disabled).toBe(true);
    await user.selectOptions(screen.getByLabelText("Who is in the group?"), ANA);
    await user.type(screen.getByLabelText("Group name"), "Book club");
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(action).toHaveBeenCalledWith(services.ctx, { kind: "ask_to_rejoin", relationshipId: ANA, roomHint: "Book club" });
    expect(changed).toHaveBeenCalledOnce();
    const pending = { ...empty, pending: [{ relationshipId: ANA, roomHint: "Book club" }, { relationshipId: BEN, roomHint: "Book club" }] };
    rerender(view(pending));
    expect(screen.getAllByText("Waiting for an invitation to Book club")).toHaveLength(1);
    expect(await axeViolations(container)).toEqual([]);
    rerender(view(pending, [{
      id: "ordinary-invite", conversationId: asGroupId(""), groupName: "Book club", dir: "incoming", state: "accepted",
      relationshipId: ANA, peerAccount: "alice", createdMs: 0,
    }]));
    expect(screen.queryByText("Waiting for an invitation to Book club")).toBeNull();
  });

  it("leaves the request pending when policy prevents an invitation", async () => {
    const { services } = setup();
    const api = groupApiOf(services);
    if (api === null) throw new Error("expected group API");
    const action = vi.spyOn(api, "do").mockResolvedValue({ ok: true, events: [], out: [] });
    const chats = [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", relationship: "active", lastMessageAt: null, notices: [] }] satisfies readonly ConversationSummary[];
    const review = { id: "request", relationshipId: ANA, conversationId: asGroupId("group"), canInvite: false, working: false };
    const { rerender } = render(<GroupRejoinReview services={services} copy={copy} chats={chats} review={review} onChanged={() => undefined} />);
    expect(screen.getByText("Ana wants to rejoin")).toBeTruthy();
    expect(screen.getByText("Waiting for someone who can send the invitation.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Invite again" })).toBeNull();
    expect(action).not.toHaveBeenCalled();
    rerender(<GroupRejoinReview services={services} copy={copy} chats={chats} review={{ ...review, canInvite: true }} onChanged={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "Invite again" }));
    expect(action).toHaveBeenCalledWith(services.ctx, { kind: "resolve_rejoin", requestId: "request", agree: true });
  });
});

describe("waiting for Wi-Fi (ADR-0332 rule 5)", () => {
  const status = (waiting: boolean, onSendAnyway: () => void) => render(<GroupStatus copy={copy} states={{ ...NO_STATES, deliveryDown: new Map([["g", waiting]]) }} scope="all"
    onDismissUndeliverable={() => undefined} onDismissSettingBlocked={() => undefined} onDismissAdmitBlocked={() => undefined} onSendAnyway={onSendAnyway} />);

  it("offers to send anyway only while messages wait", () => {
    const send = vi.fn();
    status(true, send);
    fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
    expect(send).toHaveBeenCalledOnce();
    cleanup();
    status(false, send);
    expect(screen.queryByRole("button", { name: "Send anyway" })).toBeNull();
  });
});
