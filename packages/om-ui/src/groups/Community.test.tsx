// @vitest-environment jsdom
// Communities (ADR-0415): the group's community page. The harness does not simulate communities, so a wrapper adds them and
// records what was asked.
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asGroupId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { CommunityView, GroupDetailView, GroupIntent } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { CommunityList } from "./CommunityList";
import { CommunityPage } from "./CommunityPage";
import { GroupChat } from "./GroupChat";

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");
const TEXT = `om:group/${"A".repeat(40)}`;

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(over: { readonly mayPut: boolean; readonly communities: (gid: string) => readonly CommunityView[]; readonly part: boolean; readonly member?: boolean }) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  h.groups.simulateInvite(h.contextFor(ME), ANA, "Family");
  const base = h.groups;
  const asked: GroupIntent[] = [];
  await base.do(h.contextFor(ME), { kind: "accept", inviteId: base.invites(h.contextFor(ME))[0]?.id ?? "" });
  const gid = base.list(h.contextFor(ME))[0]?.conversationId;
  if (gid === undefined) throw new Error("no group");
  const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(base) as typeof base, {
    get: (ctx: Parameters<typeof base.get>[0], id: Parameters<typeof base.get>[1]): GroupDetailView | null => {
      const d = base.get(ctx, id);
      return d === null ? null : { ...d, canManageProfile: over.mayPut, ...(over.part ? { community: { id: "c0ffee", name: "Neighbours", member: over.member ?? true, asked: false } } : {}) };
    },
    do: (_ctx: unknown, intent: GroupIntent) => {
      asked.push(intent);
      return Promise.resolve({ ok: true as const, events: intent.kind === "community_create" ? [{ kind: "community_made" as const, spaceId: "beef01" }] : [], out: [] });
    },
    communities: () => over.communities(gid),
  });
  let n = 0;
  const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  render(<GroupChat services={services} copy={copy} groupId={gid} chats={[]} onLeft={() => undefined} />);
  await userEvent.click(screen.getByRole("button", { name: /^People in Family/ }));
  await screen.findByRole("dialog");
  return { gid, asked };
}
const press = async (name: RegExp) => { await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name })); };

describe("communities", () => {
  it("lets an admin make one around the group", async () => {
    const { gid, asked } = await open({ mayPut: true, part: false, communities: () => [] });
    await press(/^More controls/);
    await press(/^Community/);
    await userEvent.type(within(screen.getByRole("dialog")).getByRole("textbox", { name: "Community name" }), "Neighbours");
    await press(/^Create community/);
    expect(asked).toEqual([
      { kind: "community_create", name: "Neighbours" },
      { kind: "community_add", spaceId: "beef01", conversationId: gid, announcements: false },
    ]);
    const r = await axe.run(screen.getByRole("dialog"), { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("shows the other groups, and asks to join by the group's link", async () => {
    const other = asGroupId("0b");
    const { asked } = await open({
      mayPut: false, part: true,
      communities: (gid) => [{ id: "c0ffee", name: "Neighbours", mine: false, groups: [
        { conversationId: asGroupId(gid), name: "Family", announcements: true, joined: true, link: null },
        { conversationId: other, name: "Garden", announcements: false, joined: false, link: TEXT },
      ] }],
    });
    await press(/^Community/);
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Announcements")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(within(sheet).queryByRole("button", { name: /^Take group out/ })).toBeNull();
    await press(/^Ask to join Garden/);
    expect(asked).toEqual([{ kind: "link_join", text: TEXT }]);
    expect(within(sheet).getByRole("status").textContent).toBe("Waiting for an admin");
  });

  it("offers someone who is not in it to join, and lists nothing", async () => {
    const { gid, asked } = await open({ mayPut: false, part: true, member: false, communities: () => [] });
    await press(/^Community/);
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Join to see its other groups")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /^Ask to join/ })).toBeNull();
    await press(/^Join community/);
    expect(asked).toEqual([{ kind: "community_join", conversationId: gid }]);
    const r = await axe.run(sheet, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("lets a member leave, after a second press", async () => {
    const { asked } = await open({
      mayPut: false, part: true,
      communities: (gid) => [{ id: "c0ffee", name: "Neighbours", mine: false, groups: [{ conversationId: asGroupId(gid), name: "Family", announcements: false, joined: true, link: null }] }],
    });
    await press(/^Community/);
    await press(/^Leave community/);
    expect(asked).toEqual([]);
    await press(/^Leave community/);
    expect(asked).toEqual([{ kind: "community_quit", spaceId: "c0ffee" }]);
  });

  it("lets the maker give the community another name", async () => {
    const { asked } = await open({
      mayPut: true, part: true,
      communities: (gid) => [{ id: "c0ffee", name: "Neighbours", mine: true, groups: [{ conversationId: asGroupId(gid), name: "Family", announcements: false, joined: true, link: null }] }],
    });
    await press(/^Community/);
    await press(/^Rename/);
    const box = within(screen.getByRole("dialog")).getByRole("textbox", { name: "Community name" });
    await userEvent.clear(box);
    await userEvent.type(box, "Our street");
    await press(/^Save name/);
    expect(asked).toEqual([{ kind: "community_rename", spaceId: "c0ffee", name: "Our street" }]);
  });

  it("lets the maker remove a person after a second press, and add them back", async () => {
    const { asked } = await open({
      mayPut: true, part: true,
      communities: (gid) => [{ id: "c0ffee", name: "Neighbours", mine: true, groups: [{ conversationId: asGroupId(gid), name: "Family", announcements: false, joined: true, link: null }], people: [{ account: "ab", name: "Ana", removed: false }, { account: "cd", removed: true }] }],
    });
    await press(/^Community/);
    await press(/^Remove Ana from the community/);
    expect(asked).toEqual([]);
    expect(within(screen.getByRole("dialog")).getByText(/can't rejoin unless you add them back/)).toBeTruthy();
    await press(/^Remove$/);
    await press(/^Add Someone 2 back/);
    expect(asked).toEqual([{ kind: "community_remove_member", spaceId: "c0ffee", account: "ab" }, { kind: "community_add_back", spaceId: "c0ffee", account: "cd" }]);
    const r = await axe.run(screen.getByRole("dialog"), { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("makes a member an admin only after a second press, and offers to step down once there are two", async () => {
    const { asked } = await open({
      mayPut: true, part: true,
      communities: (gid) => [{ id: "c0ffee", name: "Neighbours", mine: true, groups: [{ conversationId: asGroupId(gid), name: "Family", announcements: false, joined: true, link: null }],
        people: [{ account: "0e", removed: false, admin: true, me: true }, { account: "0f", name: "Bo", removed: false, admin: true }, { account: "ab", name: "Ana", removed: false }, { account: "0a", name: "Cleo", removed: false, admin: true, removable: false }] }],
    });
    await press(/^Community/);
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /^Remove Cleo/ })).toBeNull();
    await press(/^Make Ana an admin/);
    expect(asked).toEqual([]);
    await press(/^Make admin$/);
    await press(/^Remove Bo as admin/);
    await press(/^Remove as admin$/);
    await press(/^Step down$/);
    await userEvent.click(within(screen.getByRole("group", { name: "Stop being an admin?" })).getByRole("button", { name: "Step down" }));
    expect(asked).toEqual([
      { kind: "community_make_admin", spaceId: "c0ffee", account: "ab" },
      { kind: "community_drop_admin", spaceId: "c0ffee", account: "0f" },
      { kind: "community_drop_admin", spaceId: "c0ffee", account: "0e" },
    ]);
  });

  it("while on hold, adds nothing and lets an admin pick a version", async () => {
    const me = { account: "0e", removed: false, admin: true, me: true };
    const bo = { account: "0f", name: "Bo", removed: false, admin: true };
    const { asked } = await open({
      mayPut: true, part: true,
      communities: (gid) => [{ id: "c0ffee", name: "Neighbours", mine: true, onHold: true, groups: [{ conversationId: asGroupId(gid), name: "Family", announcements: false, joined: true, link: null }],
        people: [me, bo, { account: "ab", name: "Ana", removed: false }],
        choices: [{ id: "aa", name: "North", by: me, admins: [me, bo], groups: ["Family"] }, { id: "bb", name: "South", by: bo, admins: [me, bo], groups: [] }] }],
    });
    await press(/^Community/);
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("status").textContent).toBe("On hold: two admins changed this community at once");
    expect(within(sheet).queryByRole("button", { name: /^Rename|^Make / })).toBeNull();
    const r = await axe.run(sheet, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await press(/^Keep Bo's version/);
    expect(asked).toEqual([]);
    await press(/^Keep this$/);
    expect(asked).toEqual([{ kind: "community_resolve", spaceId: "c0ffee", keep: "bb" }]);
  });

  it("removes a group only after a second press", async () => {
    const { gid, asked } = await open({
      mayPut: true, part: true,
      communities: (gid) => [{ id: "c0ffee", name: "Neighbours", mine: true, groups: [{ conversationId: asGroupId(gid), name: "Family", announcements: false, joined: true, link: null }] }],
    });
    await press(/^Community/);
    await press(/^Remove Family/);
    expect(asked).toEqual([]);
    await press(/^Remove$/);
    expect(asked).toEqual([{ kind: "community_remove", spaceId: "c0ffee", conversationId: gid }]);
  });
});

describe("removing someone from a community (ADR-0441)", () => {
  const PAT = "ab".repeat(32);
  const person = (account: string, over: Partial<GroupDetailView["people"][number]> = {}): GroupDetailView["people"][number] =>
    ({ account, roles: [], status: "member", display: "Pat", you: false, ...over });
  // Family and Garden are the maker's to run; Tools is run by someone else; Sheds is owned by Pat.
  const GROUPS = [["0b", "Garden", true, false], ["0c", "Tools", false, false], ["0d", "Sheds", true, true]] as const;

  async function openPeople(refuse = false) {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [] });
    const asked: GroupIntent[] = [];
    const base = h.groups;
    let gid = "";
    const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(base) as typeof base, {
      get: (_ctx: unknown, id: string): GroupDetailView => {
        const g = GROUPS.find(([x]) => x === id);
        return {
          summary: { conversationId: asGroupId(id), name: "Family", members: 2, invited: 0, epoch: 1 },
          people: [person(PAT, { owner: g?.[3] ?? false })], former: [], canSend: true, canRemoveMembers: g?.[2] ?? true,
        } as Partial<GroupDetailView> as GroupDetailView;
      },
      do: (_ctx: unknown, intent: GroupIntent) => {
        asked.push(intent);
        return Promise.resolve(refuse && intent.kind === "remove" && intent.conversationId === "0b"
          ? { ok: false as const, refused: "not_authorized" }
          : { ok: true as const, events: [], out: [] });
      },
      communities: (): readonly CommunityView[] => [{ id: "c0ffee", name: "Neighbours", mine: true, people: [{ account: PAT, name: "Pat", removed: false }], groups: [
        { conversationId: asGroupId(gid), name: "Family", announcements: false, joined: true, link: null },
        ...GROUPS.map(([id, name]) => ({ conversationId: asGroupId(id), name, announcements: false, joined: true, link: null })),
      ] }],
    });
    gid = "0a";
    let n = 0;
    const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
    const detail = { ...groups.get(services.ctx, asGroupId("0a")) as GroupDetailView, community: { id: "c0ffee", name: "Neighbours", member: true } };
    const { container } = render(<CommunityPage services={services} copy={copy} detail={detail} onChanged={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove Pat from the community" }));
    return { asked, container };
  }

  it("takes them out of the community only, unless ticked", async () => {
    const { asked } = await openPeople();
    const tick = screen.getByRole<HTMLInputElement>("checkbox", { name: "Also remove them from Family, Garden" });
    expect(tick.checked).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /^Remove$/ }));
    expect(asked).toEqual([{ kind: "community_remove_member", spaceId: "c0ffee", account: PAT }]);
  });

  it("also takes them out of the groups the maker runs when ticked", async () => {
    const { asked, container } = await openPeople();
    await userEvent.click(screen.getByRole("checkbox", { name: "Also remove them from Family, Garden" }));
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: /^Remove$/ }));
    expect(asked).toEqual([
      { kind: "community_remove_member", spaceId: "c0ffee", account: PAT },
      { kind: "remove", conversationId: "0a", account: PAT },
      { kind: "remove", conversationId: "0b", account: PAT },
    ]);
  });

  it("names the group they are still in when Core refuses", async () => {
    await openPeople(true);
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(screen.getByRole("button", { name: /^Remove$/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("They are still in Garden. Remove them on the group's page");
  });
});

describe("the community list", () => {
  it("opens a group the person is in, and asks to join the others by their link", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [] });
    const asked: GroupIntent[] = [];
    const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(h.groups) as typeof h.groups, {
      do: (_ctx: unknown, intent: GroupIntent) => { asked.push(intent); return Promise.resolve({ ok: true as const, events: [], out: [] }); },
    });
    let n = 0;
    const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
    const opened: string[] = [];
    const communities: readonly CommunityView[] = [{ id: "c0ffee", name: "Neighbours", mine: false, groups: [
      { conversationId: asGroupId("0a"), name: "Family", announcements: true, joined: true, link: null },
      { conversationId: asGroupId("0b"), name: "Garden", announcements: false, joined: false, link: TEXT },
      { conversationId: asGroupId("0c"), name: "Tools", announcements: false, joined: false, link: null },
    ] }];
    const { container } = render(<CommunityList services={services} copy={copy} communities={communities} onOpen={(id) => { opened.push(id); }} onBack={() => undefined} backLabel="Back" />);
    await userEvent.click(screen.getByRole("button", { name: /^Family/ }));
    expect(opened).toEqual(["0a"]);
    await userEvent.click(screen.getByRole("button", { name: "Ask to join Garden" }));
    expect(asked).toEqual([{ kind: "link_join", text: TEXT }]);
    expect(screen.getByRole("status").textContent).toBe("Waiting for an admin");
    expect(screen.getByText("Ask an admin to add you")).toBeTruthy();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("still says a request is waiting after coming back, and offers no link that has ended", () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [] });
    const ended = `${TEXT}E`;
    const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(h.groups) as typeof h.groups, {
      linkPreview: (_ctx: unknown, text: string) => ({ name: "Garden", expiresAt: 1, state: text === ended ? "expired" as const : "asked" as const, conversationId: null, inviteId: null }),
    });
    const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId("op-1") }), ctx: h.contextFor(ME) };
    render(<CommunityList services={services} copy={copy} onOpen={() => undefined} onBack={() => undefined} backLabel="Back" communities={[{ id: "c0ffee", name: "Neighbours", mine: false, groups: [
      { conversationId: asGroupId("0b"), name: "Garden", announcements: false, joined: false, link: TEXT },
      { conversationId: asGroupId("0c"), name: "Tools", announcements: false, joined: false, link: ended },
    ] }]} />);
    expect(screen.queryByRole("button", { name: /^Ask to join/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Waiting for an admin");
    expect(screen.getByText("Ask an admin to add you")).toBeTruthy();
  });
});
