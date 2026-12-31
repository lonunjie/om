// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import type { GroupApi, GroupDetailView, GroupScopeView, ProfileId } from "@om/platform-api";
import { asGroupId, asOperationId, asProfileGeneration, asProfileId, captureProfileContext } from "@om/platform-api";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { GroupBots, RoomScope } from "./RoomScope";
import { groupsTestCopy as copy } from "./__fixtures__/copy";

afterEach(cleanup);

const GID = asGroupId("g1");
const ME = asProfileId("me");
const detail = { summary: { conversationId: GID }, automated: [{ kind: "service", id: "51".repeat(32), endpoints: 1 }] } as unknown as GroupDetailView;
const admin = { ...detail, canManageProfile: true } as GroupDetailView;
const service: GroupScopeView = { object: "service", id: "51".repeat(32), headVersion: 2, frozen: false, usableEndpoints: 1, observedAtMs: 5, records: [["0a".repeat(16), 1]], name: "Weather bot", posts: true };
const bridge: GroupScopeView = { object: "bridge", id: "61".repeat(32), headVersion: null, frozen: true, usableEndpoints: 0, observedAtMs: 6, records: [] };

/** A groups path over a Room state that another member's device can change: `state` is what Core would answer after their message arrives. */
function fake(withScope = true) {
  const state = { scope: [] as GroupScopeView[] };
  const feed = new Set<(p: ProfileId) => void>();
  const groups = {
    available: () => true, list: () => [], get: () => null, invites: () => [], messages: () => [], notices: () => [],
    onChange: (l: (p: ProfileId) => void) => { feed.add(l); return () => { feed.delete(l); }; },
    ...(withScope ? { scope: () => state.scope } : {}),
  } as unknown as GroupApi;
  let n = 0;
  const services = {
    client: { groups },
    registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }),
    ctx: captureProfileContext(ME, asProfileGeneration("gen-1")),
  } as unknown as ConversationServices;
  const arrive = (): void => { act(() => { for (const l of feed) l(ME); }); };
  return { state, services, arrive };
}

/** Press and let what it started finish. */
const click = (el: Element): Promise<void> => act(() => { fireEvent.click(el); return Promise.resolve(); });

describe("RoomScope (ADR-0303 slice 4, ADR-0448)", () => {
  it("shows nothing on a client without the Room's scope view", () => {
    const { services } = fake(false);
    const { container } = render(<RoomScope services={services} copy={copy} detail={detail} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows another member's service and bridge once their change arrives, and passes axe", async () => {
    const f = fake();
    const { container } = render(<RoomScope services={f.services} copy={copy} detail={detail} />);
    // a person who can't add one sees nothing until the group has one
    expect(container.innerHTML).toBe("");
    f.state.scope = [service, bridge];
    f.arrive();
    expect(screen.getByText("Weather bot")).toBeTruthy();
    expect(screen.getByText(`${copy.scope.bot.reads} ${copy.scope.bot.posts}`)).toBeTruthy();
    // someone who does not manage the group can neither add nor remove
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(copy.scope.frozen)).toBeTruthy();
    expect(screen.getByText(copy.scope.mappings(0))).toBeTruthy();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("lists every bot in the person's groups with where it is and who added it, and can remove it", async () => {
    const f = fake();
    const done: unknown[] = [];
    const api = (f.services.client as unknown as { groups: Record<string, unknown> }).groups;
    api["list"] = () => [{ conversationId: GID }, { conversationId: asGroupId("g2") }];
    api["get"] = (_ctx: unknown, id: string) => (id === GID ? { ...admin, summary: { conversationId: GID, name: "Book club" }, people: [{ account: "a1", display: "Ana", you: false }] } : { summary: { conversationId: id, name: "Quiet" }, people: [] });
    api["notices"] = () => [{ atMs: 0, byAccount: "a1", changes: [{ field: "bot_added", from: "", to: service.id, loosened: true }] }];
    api["do"] = (_ctx: unknown, intent: unknown) => { done.push(intent); return Promise.resolve({ ok: true, events: [], out: [] }); };
    const { container } = render(<GroupBots services={f.services} copy={copy} />);
    expect(screen.getByText(copy.scope.bot.listEmpty)).toBeTruthy();
    f.state.scope = [service];
    f.arrive();
    expect(screen.getByText(copy.scope.bot.inGroup("Book club"))).toBeTruthy();
    expect(screen.getByText(copy.scope.bot.addedBy("Ana", new Date(0).toLocaleDateString()))).toBeTruthy();
    fireEvent.click(screen.getByText(copy.scope.bot.remove));
    await click(screen.getByRole("button", { name: copy.scope.bot.remove }));
    expect(done).toEqual([{ kind: "remove_scope_member", conversationId: GID, object: 1, id: service.id }]);
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("adds a bot from its link only after naming it, and removes it after asking", async () => {
    const f = fake();
    const done: unknown[] = [];
    const api = (f.services.client as unknown as { groups: Record<string, unknown> }).groups;
    api["botFromLink"] = (_ctx: unknown, link: string) => Promise.resolve(link === "om:bot/ok" ? { ok: true, name: "Weather bot", blob: "00ff" } : { ok: false, refused: "bot_link_invalid" });
    api["do"] = (_ctx: unknown, intent: unknown) => { done.push(intent); return Promise.resolve({ ok: true, events: [], out: [] }); };
    const { container } = render(<RoomScope services={f.services} copy={copy} detail={admin} />);
    expect(screen.getByText(copy.scope.noServices)).toBeTruthy();
    expect(screen.queryByLabelText(copy.scope.bot.link)).toBeNull(); // the form waits to be asked for
    fireEvent.click(screen.getByRole("button", { name: copy.scope.bot.add }));
    const input = screen.getByLabelText(copy.scope.bot.link);
    fireEvent.change(input, { target: { value: "nonsense" } });
    await click(screen.getByText(copy.scope.bot.check));
    expect(screen.getByRole("alert").textContent).toBe(copy.refused("bot_link_invalid"));
    fireEvent.change(input, { target: { value: " om:bot/ok " } });
    await click(screen.getByText(copy.scope.bot.check));
    expect(screen.getByText(copy.scope.bot.warning)).toBeTruthy();
    expect(done).toEqual([]);
    await click(screen.getByText(copy.scope.bot.yes));
    expect(done).toEqual([{ kind: "add_bot", conversationId: GID, link: "om:bot/ok", blob: "00ff" }]);
    f.state.scope = [service];
    f.arrive();
    fireEvent.click(screen.getByText(copy.scope.bot.remove));
    await click(screen.getByRole("button", { name: copy.scope.bot.remove }));
    expect(done[1]).toEqual({ kind: "remove_scope_member", conversationId: GID, object: 1, id: service.id });
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("lets whoever controls a bot withdraw its key after asking, admin or not", async () => {
    const f = fake();
    const done: unknown[] = [];
    const api = (f.services.client as unknown as { groups: Record<string, unknown> }).groups;
    api["do"] = (_ctx: unknown, intent: unknown) => { done.push(intent); return Promise.resolve({ ok: true, events: [], out: [] }); };
    f.state.scope = [{ ...service, mine: true }];
    render(<RoomScope services={f.services} copy={copy} detail={detail} />);
    expect(screen.queryByRole("button", { name: copy.scope.bot.remove })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: copy.scope.bot.withdraw }));
    expect(screen.getByText(copy.scope.bot.withdrawNote)).toBeTruthy();
    expect(done).toEqual([]);
    await click(screen.getByRole("button", { name: copy.scope.bot.withdraw }));
    expect(done).toEqual([{ kind: "withdraw_bot_key", conversationId: GID, id: service.id }]);
  });

  it("shows everybody that a bot is paused, and lets only an admin approve it, after asking", async () => {
    const f = fake();
    const done: unknown[] = [];
    const api = (f.services.client as unknown as { groups: Record<string, unknown> }).groups;
    api["do"] = (_ctx: unknown, intent: unknown) => { done.push(intent); return Promise.resolve({ ok: true, events: [], out: [] }); };
    const b = copy.scope.bot;
    f.state.scope = [{ ...service, posts: false, paused: true, canApprove: false }];
    const view = render(<RoomScope services={f.services} copy={copy} detail={detail} />);
    expect(screen.getByText(b.paused)).toBeTruthy();
    expect(screen.queryByText(`${b.reads} ${b.silent}`)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    // the person is made an admin
    f.state.scope = [{ ...service, posts: false, paused: true, canApprove: true }];
    f.arrive();
    view.rerender(<RoomScope services={f.services} copy={copy} detail={admin} />);
    fireEvent.click(screen.getByRole("button", { name: b.approve }));
    expect(screen.getByRole("group", { name: b.approveAsk("Weather bot") })).toBeTruthy();
    expect(screen.getByText(b.approveNote)).toBeTruthy();
    expect(done).toEqual([]);
    const r = await axe.run(view.container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await click(screen.getByRole("button", { name: b.approve }));
    expect(done).toEqual([{ kind: "approve_bot", conversationId: GID, id: service.id }]);
    f.state.scope = [{ ...service, paused: false, canApprove: false }];
    f.arrive();
    expect(screen.queryByText(b.paused)).toBeNull();
    expect(screen.getByText(`${b.reads} ${b.posts}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: b.approve })).toBeNull();
  });

  it("closes the question when another admin approved it first", () => {
    const f = fake();
    f.state.scope = [{ ...service, posts: false, paused: true, canApprove: true }];
    render(<RoomScope services={f.services} copy={copy} detail={admin} />);
    fireEvent.click(screen.getByRole("button", { name: copy.scope.bot.approve }));
    f.state.scope = [service];
    f.arrive();
    expect(screen.queryByText(copy.scope.bot.approveNote)).toBeNull();
    expect(screen.getByRole("button", { name: copy.scope.bot.remove })).toBeTruthy();
  });
});
