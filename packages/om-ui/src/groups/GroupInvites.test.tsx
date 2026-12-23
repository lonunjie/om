// @vitest-environment jsdom
// What a person is told after pressing Join: only what is true until the group is there.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asOperationId, asProfileId } from "@om/platform-api";
import type { GroupInviteView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { GroupInvites, WAITING_CARD_AFTER_MS, YES_LASTS_MS } from "./GroupInvites";

const c = copy.invites;
const invite = (state: GroupInviteView["state"]) => ({ id: "inv-1", conversationId: "g1", groupName: "Planning", dir: "incoming", state, relationshipId: "c-ana", peerAccount: "acct-ana", createdMs: Date.now() }) as unknown as GroupInviteView;

const h = createHarness({ env: {}, clock: () => 1000 });
h.seedProfile({ profileId: asProfileId("me"), label: "Me", conversations: [] });
const groups = Object.assign(Object.create(h.groups) as typeof h.groups, { do: () => Promise.resolve({ ok: true as const, events: [], out: [] }) });
const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId("op") }), ctx: h.contextFor(asProfileId("me")) };
const view = (invites: readonly GroupInviteView[], groupIds: readonly string[] = []) => <GroupInvites services={services} copy={copy} invites={invites} chats={[]} groupIds={groupIds} onAnswered={() => undefined} />;
const later = () => act(() => vi.advanceTimersByTimeAsync(WAITING_CARD_AFTER_MS));
const card = () => screen.queryByText(c.waiting.title("Planning"));
const pressJoin = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: c.join })); await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); globalThis.localStorage.clear(); });

describe("after pressing Join", () => {
  it("waits a moment, then shows the waiting card, and says joined only once the group is there", async () => {
    const r = render(view([invite("offered")]));
    await pressJoin();
    r.rerender(view([invite("accepted")]));
    expect(card()).toBeNull();
    expect(screen.queryByText(c.joined)).toBeNull();
    await later();
    expect(card()).not.toBeNull();
    expect(screen.getByText(c.waiting.body)).toBeTruthy();
    r.rerender(view([], ["g1"]));
    expect(card()).toBeNull();
    expect(screen.getByText(c.joined)).toBeTruthy();
  });

  it("shows no waiting card for a join that is through at once", async () => {
    const r = render(view([invite("offered")]));
    await pressJoin();
    r.rerender(view([], ["g1"]));
    await later();
    expect(card()).toBeNull();
    expect(screen.getByText(c.joined)).toBeTruthy();
  });

  it("comes back after a reload from what Core lists, and says joined when the group arrives", async () => {
    const r = render(view([invite("accepted")], ["g0"]));
    await later();
    expect(card()).not.toBeNull();
    r.rerender(view([], ["g0", "g1"]));
    expect(card()).toBeNull();
    expect(screen.getByText(c.joined)).toBeTruthy();
  });

  it("goes quietly when Core drops it without a group", async () => {
    const r = render(view([invite("accepted")]));
    await later();
    r.rerender(view([invite("declined")]));
    expect(card()).toBeNull();
    expect(screen.queryByText(c.joined)).toBeNull();
  });

  it("can be put away, after saying it is for this device only, and stays away", async () => {
    const r = render(view([invite("accepted")]));
    await later();
    fireEvent.click(screen.getByRole("button", { name: c.waiting.removeLabel("Planning") }));
    expect(screen.getByText(c.waiting.removeNote)).toBeTruthy();
    expect(card()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: c.waiting.remove }));
    expect(card()).toBeNull();
    r.unmount();
    render(view([invite("accepted")]));
    await later();
    expect(card()).toBeNull();
  });

  it("ends by itself 14 days after the yes", async () => {
    const r = render(view([invite("offered")]));
    await pressJoin();
    r.rerender(view([invite("accepted")]));
    await later();
    expect(card()).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(YES_LASTS_MS));
    r.rerender(view([invite("accepted")]));
    expect(card()).toBeNull();
  });
});
