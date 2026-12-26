// @vitest-environment jsdom
// Group links (ADR-0373) at phone size: the admin's page, the sheet of whoever opens a link, and the card while they wait. The
// harness does not simulate links, so a wrapper over it adds them and records what was asked.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { GroupDetailView, GroupIntent, GroupInviteView, GroupLinkPreview, GroupLinkView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { GroupChat } from "./GroupChat";
import { GroupInvites } from "./GroupInvites";
import { GroupLinkJoin } from "./GroupLinkJoin";
import type { GroupSharing } from "./services";

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");
const TEXT = `om:group/${"A".repeat(40)}`;

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const link = (more: Partial<GroupLinkView> = {}): GroupLinkView => ({
  joinRef: "ab12", issuer: "acct-me", issuerDisplay: null, mine: true, expiresAt: 2_000_000_000, maxUses: 5, uses: 2, text: TEXT,
  pending: false, canEnd: true, canHelp: false, helpAsked: false, answeredBy: ["acct-me"], ...more,
});

function setup(over: { readonly detail?: (d: GroupDetailView) => GroupDetailView; readonly preview?: GroupLinkPreview | null; readonly refused?: string } = {}) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  h.groups.simulateInvite(h.contextFor(ME), ANA, "Family");
  const asked: GroupIntent[] = [];
  const base = h.groups;
  const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(base) as typeof base, {
    get: (ctx: Parameters<typeof base.get>[0], id: Parameters<typeof base.get>[1]) => { const d = base.get(ctx, id); return d === null ? null : (over.detail ?? ((x) => x))(d); },
    do: (_ctx: unknown, intent: GroupIntent) => { asked.push(intent); return Promise.resolve(over.refused === undefined ? { ok: true as const, events: [], out: [] } : { ok: false as const, refused: over.refused }); },
    linkPreview: () => over.preview ?? null,
  });
  let n = 0;
  const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  return { h, base, services, asked };
}

const copied: string[] = [];
const sharing: GroupSharing = {
  renderQr: (payload) => <span>{`qr:${payload}`}</span>,
  copyText: (text) => { copied.push(text); return Promise.resolve(true); },
  linkFor: (text) => `https://om.test/#group/${text.slice("om:group/".length)}`,
};

async function openLinks(detail: (d: GroupDetailView) => GroupDetailView) {
  const s = setup({ detail });
  await s.base.do(s.services.ctx, { kind: "accept", inviteId: s.base.invites(s.services.ctx)[0]?.id ?? "" });
  const gid = s.base.list(s.services.ctx)[0]?.conversationId;
  if (gid === undefined) throw new Error("no group");
  const view = render(<GroupChat services={s.services} copy={copy} groupId={gid} chats={[]} onLeft={() => undefined} sharing={sharing} />);
  await userEvent.click(screen.getByRole("button", { name: /^People in Family/ }));
  return { ...s, gid, view, sheet: await screen.findByRole("dialog") };
}
async function go(...rows: readonly string[]) {
  for (const row of rows) await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: new RegExp(`^${row}`) }));
}
const admin = (links: readonly GroupLinkView[], joinRule = 1) => (d: GroupDetailView): GroupDetailView => ({
  ...d, canManageRoles: true, canMakeLink: true, links, protection: { ...d.protection, joinRule },
});

describe("group links, the admin's page", () => {
  it("is under More controls and makes a link with an end and a limit, saying what it changes first", async () => {
    const { sheet, asked, gid, view } = await openLinks(admin([]));
    expect(within(sheet).queryByRole("button", { name: /Group links/ })).toBeNull();
    await go("More controls", "Group links", "Make a link");
    expect(within(sheet).getByText(/stop following this group once it has a link/)).toBeTruthy();
    expect(within(sheet).getByText(/turns on “An admin approves each new person”/)).toBeTruthy();
    expect(await axeViolations(view.container)).toEqual([]);
    await userEvent.type(within(sheet).getByLabelText("How many people may join"), "3");
    const before = Math.floor(Date.now() / 1000);
    await userEvent.click(within(sheet).getByRole("button", { name: "Make link" }));
    const made = asked[0];
    expect(made).toMatchObject({ kind: "link_create", conversationId: gid, name: "Family", maxUses: 3 });
    expect(made?.kind === "link_create" && made.expires >= before + 604_800 - 1 && made.expires <= before + 604_800 + 60).toBe(true);
  });

  it("shares the web address of a ready link, and ends it after asking", async () => {
    copied.length = 0;
    const { sheet, asked, gid } = await openLinks(admin([link()]));
    await go("More controls", "Group links");
    expect(within(sheet).getByText("2 of 5 people joined with it")).toBeTruthy();
    await userEvent.click(within(sheet).getByRole("button", { name: "Copy link" }));
    expect(copied).toEqual([`https://om.test/#group/${"A".repeat(40)}`]);
    await userEvent.click(within(sheet).getByRole("button", { name: "Show QR code" }));
    expect(within(sheet).getByText(/^qr:https:\/\/om\.test\/#group\//)).toBeTruthy();
    await userEvent.click(within(sheet).getByRole("button", { name: "End link" }));
    expect(asked).toEqual([]);
    await userEvent.click(within(sheet).getByRole("button", { name: "End link" }));
    expect(asked).toEqual([{ kind: "link_end", conversationId: gid, joinRef: "ab12" }]);
  });

  it("offers nothing to copy while the link is being made, and says who may share another's", async () => {
    const { sheet, asked, gid } = await openLinks(admin([
      link({ joinRef: "aa", pending: true, text: null }),
      link({ joinRef: "bb", mine: false, issuerDisplay: "Ana", issuer: "acct-ana", text: null, canHelp: true, canEnd: false, answeredBy: ["acct-ana"] }),
    ]));
    await go("More controls", "Group links");
    expect(within(sheet).getByText(/Making the link/)).toBeTruthy();
    expect(within(sheet).getByText("Only the people who answer this link can share it")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: "Copy link" })).toBeNull();
    await userEvent.click(within(sheet).getByRole("button", { name: "Help answer" }));
    expect(within(sheet).getByText(/address of your own delivery service/)).toBeTruthy();
    expect(within(sheet).getByRole("group", { name: "Help answer this link?" })).toBeTruthy();
    await userEvent.click(within(within(sheet).getByRole("group", { name: "Help answer this link?" })).getByRole("button", { name: "Help answer" }));
    expect(asked).toEqual([{ kind: "link_help", conversationId: gid, joinRef: "bb" }]);
    expect(within(sheet).queryByText(/Beacon/)).toBeNull();
  });

  it("says a request by link names itself", async () => {
    const { sheet, asked } = await openLinks(admin([]).bind(null));
    expect(sheet).toBeTruthy();
    cleanup();
    const second = await openLinks((d) => ({ ...admin([])(d), joinRequests: [{ inviteId: "r1", account: "acct-x", display: null, link: "ab12", claimedName: "Joe" }] }));
    await userEvent.click(within(second.sheet).getByRole("button", { name: "Let in Joe, calls themselves this and asked through a group link" }));
    expect(second.asked).toEqual([{ kind: "approve_join", inviteId: "r1" }]);
    expect(within(second.sheet).queryByText(/This is what they call themselves/)).toBeTruthy();
    expect(asked).toEqual([]);
  });
});

const preview = (state: GroupLinkPreview["state"]): GroupLinkPreview => ({ name: "Hikers", expiresAt: 2_000_000_000, state, conversationId: null, inviteId: null });
const openSheet = (over: Parameters<typeof setup>[0]) => {
  const s = setup(over);
  render(<GroupLinkJoin services={s.services} copy={copy} text={TEXT} onClose={() => undefined} onOpenGroup={() => undefined} onAsked={() => undefined} />);
  return s;
};

describe("group links, whoever opens one", () => {
  it("shows the name as the link's word and sends nothing before Ask to join", async () => {
    const { asked } = openSheet({ preview: preview("open") });
    expect(screen.getByText("The link says this group is called Hikers")).toBeTruthy();
    expect(screen.getByText(/see your name, your account and this device/)).toBeTruthy();
    expect(screen.queryByText(/Beacon|Cloudflare|GitHub/)).toBeNull();
    expect(asked).toEqual([]);
    expect(await axeViolations(document.body)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Ask to join" }));
    expect(asked).toEqual([{ kind: "link_join", text: TEXT }]);
    expect(screen.getByText("Waiting for an admin")).toBeTruthy();
  });

  it("says when the link has ended, is not one, or is refused", async () => {
    openSheet({ preview: preview("expired") });
    expect(screen.getByText("This link has ended")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask to join" })).toBeNull();
    cleanup();
    openSheet({ preview: null });
    expect(screen.getByText(/not a group link/)).toBeTruthy();
    cleanup();
    openSheet({ preview: preview("open"), refused: "profile_unsupported" });
    await userEvent.click(screen.getByRole("button", { name: "Ask to join" }));
    await waitFor(() => { expect(screen.getByRole("alert")).toBeTruthy(); });
  });

  it("keeps the request on the list until it is over, and can be withdrawn", async () => {
    const s = setup();
    const request = (state: GroupInviteView["state"], ended: boolean, id: string): GroupInviteView => ({
      ...(s.base.invites(s.services.ctx)[0] as GroupInviteView), id, dir: "incoming", state, groupName: "Hikers", relationshipId: asConversationId(""),
      link: { joinRef: "ab12", expiresAt: 2_000_000_000, reached: true, ended },
    });
    render(<GroupInvites services={s.services} copy={copy} invites={[request("accepted", false, "a"), request("expired", true, "b")]} chats={[]} groupIds={[]} onAnswered={() => undefined} />);
    expect(screen.getByText("Waiting for an admin")).toBeTruthy();
    expect(screen.getByText("This link has ended")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Withdraw your request to join Hikers" }));
    await userEvent.click(screen.getByRole("button", { name: "Clear the card for Hikers" }));
    expect(s.asked).toEqual([{ kind: "link_cancel", inviteId: "a" }, { kind: "link_cancel", inviteId: "b" }]);
  });
});
