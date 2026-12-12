// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupApi, GroupDetailView, GroupIntent, GroupScopeView, GroupStep, GroupTopicView, ProfileId } from "@om/platform-api";
import { asGroupId, asOperationId, asProfileGeneration, asProfileId, captureProfileContext } from "@om/platform-api";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { RoomScope } from "./RoomScope";
import { groupsTestCopy as copy } from "./__fixtures__/copy";

afterEach(cleanup);

const GID = asGroupId("g1");
const ME = asProfileId("me");
const detail = { summary: { conversationId: GID } } as unknown as GroupDetailView;
const topic = (id: string, title: string, status: 1 | 2 | 3, canManage = true): GroupTopicView => ({ id, title, status, createdBy: "aa", canManage });
const service: GroupScopeView = { object: "service", id: "51".repeat(32), headVersion: 2, frozen: false, usableEndpoints: 1, observedAtMs: 5, records: [["0a".repeat(16), 1]] };
const bridge: GroupScopeView = { object: "bridge", id: "61".repeat(32), headVersion: null, frozen: true, usableEndpoints: 0, observedAtMs: 6, records: [] };

/** A groups path over a Room state that another member's device can change: `state` is what Core would answer after their message arrives. */
function fake(withScope = true) {
  const state = { topics: [] as GroupTopicView[], scope: [] as GroupScopeView[] };
  const feed = new Set<(p: ProfileId) => void>();
  const done: GroupStep = { ok: true, events: [], out: [] };
  const doStep = vi.fn((_ctx: unknown, intent: GroupIntent): Promise<GroupStep> => {
    if (intent.kind === "create_topic") {
      if (intent.title === "Nope") return Promise.resolve({ ok: false, refused: "not_authorized" });
      state.topics = [...state.topics, topic(String(state.topics.length + 1).repeat(32).slice(0, 32), intent.title, 1)];
    }
    if (intent.kind === "set_topic_status") state.topics = state.topics.map((t) => (t.id === intent.topicId ? { ...t, status: intent.status } : t));
    return Promise.resolve(done);
  });
  const groups = {
    available: () => true, do: doStep, receive: () => Promise.resolve(done), list: () => [], get: () => null, invites: () => [], messages: () => [], notices: () => [],
    settle: () => Promise.resolve(done),
    onChange: (l: (p: ProfileId) => void) => { feed.add(l); return () => { feed.delete(l); }; },
    ...(withScope ? { topics: () => state.topics, scope: () => state.scope } : {}),
  } as unknown as GroupApi;
  let n = 0;
  const services = {
    client: { groups },
    registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }),
    ctx: captureProfileContext(ME, asProfileGeneration("gen-1")),
  } as unknown as ConversationServices;
  const arrive = (): void => { act(() => { for (const l of feed) l(ME); }); };
  return { state, services, doStep, arrive };
}

describe("RoomScope (ADR-0303 slice 4, engineering build)", () => {
  it("shows nothing on a client without the Room's scope views", () => {
    const { services } = fake(false);
    const { container } = render(<RoomScope services={services} copy={copy} detail={detail} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows another member's topic, service and bridge once their change arrives", () => {
    const f = fake();
    render(<RoomScope services={f.services} copy={copy} detail={detail} />);
    expect(screen.getByText(copy.scope.noTopics)).toBeTruthy();
    expect(screen.getByText(copy.scope.noServices)).toBeTruthy();
    f.state.topics = [topic("ab".repeat(16), "Planning", 1, false)];
    f.state.scope = [service, bridge];
    f.arrive();
    expect(screen.getByText("Planning")).toBeTruthy();
    // Someone else's topic, without room.manage_topics: no status buttons.
    expect(screen.queryByRole("button", { name: copy.scope.resolve })).toBeNull();
    expect(screen.getByText(`${copy.scope.version(2)} · ${copy.scope.endpoints(1)}`)).toBeTruthy();
    expect(screen.getByText(copy.scope.installs(1))).toBeTruthy();
    expect(screen.getByText(copy.scope.frozen)).toBeTruthy();
    expect(screen.getByText(copy.scope.mappings(0))).toBeTruthy();
  });

  it("creates and resolves a topic through the Action Registry and says Core's refusal in words", async () => {
    const f = fake();
    const user = userEvent.setup();
    render(<RoomScope services={f.services} copy={copy} detail={detail} />);
    await user.type(screen.getByRole("textbox", { name: copy.scope.newTopic }), "Trip");
    await user.click(screen.getByRole("button", { name: copy.scope.create }));
    await waitFor(() => { expect(screen.getByText("Trip")).toBeTruthy(); });
    expect(f.doStep).toHaveBeenCalledWith(expect.anything(), { kind: "create_topic", conversationId: GID, title: "Trip" });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: copy.scope.newTopic }).value).toBe("");
    await user.click(screen.getByRole("button", { name: copy.scope.resolve }));
    await waitFor(() => { expect(screen.getByText(copy.scope.status(2))).toBeTruthy(); });
    expect(f.doStep).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ kind: "set_topic_status", status: 2 }));
    await user.type(screen.getByRole("textbox", { name: copy.scope.newTopic }), "Nope");
    await user.click(screen.getByRole("button", { name: copy.scope.create }));
    expect((await screen.findByRole("alert")).textContent).toBe(copy.refused("not_authorized"));
  });

  it("keeps a title over Core's 256-byte bound from being sent, and passes axe", async () => {
    const f = fake();
    const { container } = render(<RoomScope services={f.services} copy={copy} detail={detail} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("textbox", { name: copy.scope.newTopic }));
    await user.paste("é".repeat(129));
    expect(screen.getByText(copy.scope.titleTooLong)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: copy.scope.create }).disabled).toBe(true);
    expect(f.doStep).not.toHaveBeenCalled();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});
