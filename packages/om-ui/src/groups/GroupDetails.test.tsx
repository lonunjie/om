// @vitest-environment jsdom
// The group's page at phone size (ADR-0369): what Core says a person may do is shown, the rest is not, and each control asks for the
// step it says. The harness does not simulate the new fields or intents, so a wrapper over it adds them and records what was asked.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { GroupDetailView, GroupIntent, GroupNoticeView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { GroupChat } from "./GroupChat";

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
const navRows = (sheet: HTMLElement): string[] => [...sheet.querySelectorAll(".om-group-nav__text > span:first-child, .om-contact__mute h3")].map((e) => e.textContent);

describe("the group's page on a phone", () => {
  it("does not say a paused bot reads, but that it is paused (ADR-0463)", async () => {
    const bot = (id: string) => ({ kind: "service" as const, id, endpoints: 1 });
    const s = setup((d) => ({ ...d, automated: [bot("51"), bot("52")] }));
    const scope = [{ object: "service", id: "51", paused: true }, { object: "service", id: "52", paused: false }];
    Object.assign(s.services.client.groups as object, { scope: () => scope });
    await s.base.do(s.services.ctx, { kind: "accept", inviteId: s.base.invites(s.services.ctx)[0]?.id ?? "" });
    const gid = s.base.list(s.services.ctx)[0]?.conversationId;
    if (gid === undefined) throw new Error("no group");
    render(<GroupChat services={s.services} copy={copy} groupId={gid} chats={[]} onLeft={() => undefined} mute={{ until: undefined, set: () => undefined }} />);
    await userEvent.click(screen.getByRole("button", { name: /^People in Family/ }));
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.getByText(copy.scope.bot.here(1))).toBeTruthy();
    expect(sheet.getByText(copy.scope.bot.herePaused(1))).toBeTruthy();
  });

  it("has at most five rows, puts join requests first and suggests a second owner", async () => {
    const { sheet, asked, view } = await open(manager([owner, ana], { joinRequests: [{ inviteId: "inv-1", account: "acct-joe", display: "Joe" }] }));
    expect(navRows(sheet)).toEqual(["People", "Who can send messages", "Who can add people", "Mute this group", "More controls"]);
    expect(within(sheet).getByText("Make a second person an owner.")).toBeTruthy();
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(within(sheet).getByRole("button", { name: "Let in Joe" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Decline Joe" }));
    expect(asked).toEqual([{ kind: "approve_join", inviteId: "inv-1" }, { kind: "decline_join", inviteId: "inv-1" }]);
  });

  it("says whose app keeps the group from this person's other device, and shows a member's device as one (ADR-0380)", async () => {
    const waitingFor = [{ account: "acct-ana", display: "Ana", you: false }, { account: "acct-me", display: null, you: true }];
    const { sheet, view } = await open(manager([owner, ana], { ownDevice: { state: "apps", waitingFor }, joinRequests: [{ inviteId: "inv-1", account: "acct-ana", display: "Ana", ownDevice: true }] }));
    const own = within(sheet).getByRole("region", { name: "Your other device" });
    expect(within(own).getByText("Waiting for Ana, your own device to update.")).toBeTruthy();
    expect(within(sheet).getByText("Wants to use this group on another device")).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Let in Ana, Wants to use this group on another device" })).toBeTruthy();
    expect(await axeViolations(view.container)).toEqual([]);
  });

  it.each([["adding", "It joins by itself."], ["admin", "An admin has to approve it."], ["service", "A service is in this group."], ["device", "It has not answered."]] as const)("says why the other device is not in the group: %s", async (state, text) => {
    const { sheet } = await open(manager([owner, ana], { ownDevice: { state, waitingFor: [] } }));
    expect(within(sheet).getByText(text)).toBeTruthy();
  });

  it("says nothing about other devices when all of them are in the group", async () => {
    const { sheet } = await open(manager([owner, ana], { ownDevice: null }));
    expect(within(sheet).queryByRole("region", { name: "Your other device" })).toBeNull();
  });

  it("shows a person who may change nothing only what they can read", async () => {
    const me = person("acct-me", null, { you: true, rights: [] });
    const plain = person("acct-ana", "Ana", { owner: true, admin: true });
    const { sheet } = await open((d) => ({ ...d, people: [me, plain], canManageRoles: false, canRemoveMembers: false, canRedact: false, canManageProfile: false, protection: { ...d.protection, membersMayInvite: false } }));
    expect(navRows(sheet)).toEqual(["People", "Mute this group", "More controls"]);
    await go("People");
    expect(within(sheet).getByText("Owner, Admin")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /^Ana/ })).toBeNull();
    expect(within(sheet).queryByRole("heading", { name: "Add someone" })).toBeNull();
    await go("Back", "More controls");
    expect(navRows(sheet)).toEqual(["Admins", "Safety", "Recent changes"]);
    await go("Safety");
    expect(within(sheet).queryByRole("button", { name: /^Use/ })).toBeNull();
    expect(within(sheet).queryByRole("combobox")).toBeNull();
  });

  it("makes an admin from sensible ticks, which can be changed, with a title", async () => {
    const { sheet, asked, view } = await open(manager([owner, ana]));
    await go("People", "Ana", "Make admin");
    const form = within(sheet).getByRole("group", { name: "Make Ana an admin?" });
    expect(within(form).getByText("Can: Change the name, Remove messages, Remove, block and pause people, Add people, Pin messages")).toBeTruthy();
    await userEvent.click(within(form).getByRole("button", { name: "Choose what they can do" }));
    expect(within(form).getByRole<HTMLInputElement>("checkbox", { name: "Manage topics" }).checked).toBe(false);
    expect(within(form).queryByRole("checkbox", { name: "Make admins" })).toBeNull();
    await userEvent.click(within(form).getByRole("checkbox", { name: "Remove, block and pause people" }));
    await userEvent.type(within(form).getByRole("textbox", { name: "Title" }), "Host");
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(within(form).getByRole("button", { name: "Yes, make admin" }));
    expect(asked).toEqual([expect.objectContaining({ kind: "room_setting", setting: { admin_rights: { account: "acct-ana", rights: ["change_info", "delete_messages", "add_people", "pin"], title: "Host" } } })]);
  });

  it("says what an owner can do before making one, and removes recent messages only after asking", async () => {
    const { sheet, asked } = await open(manager([owner, ana]));
    await go("People", "Ana", "Make owner");
    const ask = within(sheet).getByRole("group", { name: "Make Ana an owner?" });
    expect(within(ask).getByText("An owner can remove any owner.")).toBeTruthy();
    await userEvent.click(within(ask).getByRole("button", { name: "Make owner" }));
    await go("Remove recent messages");
    expect(asked).toHaveLength(1);
    await userEvent.click(within(within(sheet).getByRole("group", { name: "Remove recent messages from Ana?" })).getByRole("button", { name: "Remove recent messages" }));
    await waitFor(() => { expect(within(sheet).getByText("Messages removed")).toBeTruthy(); });
    expect(asked[0]).toMatchObject({ setting: { successor: { account: "acct-ana" } } });
    expect(asked[1]).toMatchObject({ kind: "remove_recent_messages", account: "acct-ana" });
  });

  it("takes an owner out, and lets the admin role be changed or removed", async () => {
    const held = person("acct-ana", "Ana", { owner: true, admin: true, title: "Host", rights: ["pin"], canGive: ["pin", "add_people"], canRemoveOwner: true, canRemoveAdmin: true });
    const { sheet, asked } = await open(manager([owner, held]));
    expect(within(sheet).queryByText("Make a second person an owner.")).toBeNull();
    await go("More controls", "Admins", "Ana");
    expect(within(sheet).getByText("Owner, Host")).toBeTruthy();
    await go("Remove as owner");
    await userEvent.click(within(within(sheet).getByRole("group", { name: "Remove Ana as owner?" })).getByRole("button", { name: "Remove as owner" }));
    await go("Change what they can do");
    await userEvent.click(within(sheet).getByRole("checkbox", { name: "Add people" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Save" }));
    expect(asked).toMatchObject([{ setting: { remove_owner: { account: "acct-ana" } } }, { setting: { admin_rights: { account: "acct-ana", rights: ["add_people", "pin"], title: "Host" } } }]);
  });

  it("changes what members may do, and lists recent changes", async () => {
    const notice: GroupNoticeView = { atMs: 5, byAccount: "acct-me", changes: [{ field: "member_added", from: "", to: "acct-ana", loosened: false }] };
    const { sheet, asked } = await open((d) => manager([owner, ana])({ ...d, protection: { ...d.protection, membersMay: ["react"], membersMaySend: true } }), [notice]);
    await go("More controls", "What members can do");
    await userEvent.click(within(sheet).getByRole("button", { name: "Let everyone pin" }));
    await userEvent.click(within(sheet).getByRole("button", { name: "Only admins react" }));
    expect(asked).toMatchObject([{ setting: { members_may: { right: "pin", allowed: true } } }, { setting: { members_may: { right: "react", allowed: false } } }]);
    await go("Back", "Recent changes");
    expect(within(sheet).getByText("You added Ana")).toBeTruthy();
  });

  it("says an accepted invitation waits for an admin where an admin approves each person", async () => {
    const invited = person("acct-joe", "Joe", { status: "invited" });
    const s = setup((d) => ({ ...manager([owner, invited])(d), protection: { ...d.protection, joinRule: 2 } }));
    await s.base.do(s.services.ctx, { kind: "accept", inviteId: s.base.invites(s.services.ctx)[0]?.id ?? "" });
    const gid = s.base.list(s.services.ctx)[0]?.conversationId;
    if (gid === undefined) throw new Error("no group");
    const real = s.services.client.groups;
    if (real === undefined) throw new Error("no groups");
    real.invites = () => [{ id: "inv-1", conversationId: gid, dir: "out", state: "accepted", groupName: "Family", peerAccount: "acct-joe", relationshipId: ANA }] as unknown as ReturnType<typeof real.invites>;
    render(<GroupChat services={s.services} copy={copy} groupId={gid} chats={[]} onLeft={() => undefined} pageRequest={1} />);
    await go("People");
    expect(within(screen.getByRole("dialog")).getByText("Waiting for an admin")).toBeTruthy();
  });

  it("offers a large group's admin delivery through their Beacon, after saying what it sees (ADR-0332)", async () => {
    const { sheet, asked, view, gid } = await open(manager([owner, ana], { canManageDelivery: true, devices: 257, delivery: null }));
    await go("More controls", "How messages are sent");
    expect(within(sheet).getByText("Your Beacon sees how many devices and when they read.")).toBeTruthy();
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(within(sheet).getByRole("button", { name: "Use your Beacon" }));
    expect(asked).toEqual([{ kind: "group_delivery", conversationId: gid, on: true }]);
  });

  it("does not offer it to a small group", async () => {
    const { sheet } = await open(manager([owner, ana], { canManageDelivery: true, devices: 256, delivery: null }));
    await go("More controls");
    expect(within(sheet).queryByRole("button", { name: /^How messages are sent/ })).toBeNull();
  });

  it("shows everyone which Beacon the group goes through, and lets only an admin turn it off", async () => {
    const me = person("acct-me", null, { you: true, rights: [] });
    const { sheet } = await open((d) => ({ ...d, people: [me, ana], canManageRoles: false, canManageProfile: false, canManageDelivery: false, devices: 3, delivery: "https://om.example.workers.dev" }));
    await go("More controls", "How messages are sent");
    expect(within(sheet).getByText("Through om.example.workers.dev.")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "Send directly instead" })).toBeNull();
    cleanup();
    const admin = await open(manager([owner, ana], { canManageDelivery: true, devices: 3, delivery: "https://om.example.workers.dev" }));
    await go("More controls", "How messages are sent");
    await userEvent.click(within(admin.sheet).getByRole("button", { name: "Send directly instead" }));
    expect(admin.asked).toEqual([{ kind: "group_delivery", conversationId: admin.gid, on: false }]);
  });

  it("keeps alerts while closed off until chosen, and says what turning them on tells the Beacon", async () => {
    const me = person("acct-me", null, { you: true, rights: [] });
    const { sheet, asked, view, gid } = await open((d) => ({ ...d, people: [me, ana], canManageRoles: false, canManageProfile: false, canManageDelivery: false, devices: 600, delivery: "https://om.example.workers.dev", alerts: false }));
    await go("More controls", "How messages are sent");
    const alerts = within(sheet).getByRole("switch", { name: "Alerts when OM is closed" });
    expect((alerts as HTMLInputElement).checked).toBe(false);
    expect(within(sheet).getByText("The Beacon learns yours.")).toBeTruthy();
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.click(alerts);
    expect(asked).toEqual([{ kind: "group_alerts", conversationId: gid, on: true }]);
  });
});
