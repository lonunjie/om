// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import type { GroupApi, GroupDetailView, GroupScopeView, ProfileId } from "@om/platform-api";
import { asGroupId, asOperationId, asProfileGeneration, asProfileId, captureProfileContext } from "@om/platform-api";
import { createActionRegistry } from "../actions/registry";
import type { ConversationServices } from "../conversations/services";
import { RoomScope } from "./RoomScope";
import { groupsTestCopy as copy } from "./__fixtures__/copy";

afterEach(cleanup);

const GID = asGroupId("g1");
const ME = asProfileId("me");
const detail = { summary: { conversationId: GID } } as unknown as GroupDetailView;
const service: GroupScopeView = { object: "service", id: "51".repeat(32), headVersion: 2, frozen: false, usableEndpoints: 1, observedAtMs: 5, records: [["0a".repeat(16), 1]] };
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

describe("RoomScope (ADR-0303 slice 4, engineering build)", () => {
  it("shows nothing on a client without the Room's scope view", () => {
    const { services } = fake(false);
    const { container } = render(<RoomScope services={services} copy={copy} detail={detail} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows another member's service and bridge once their change arrives, and passes axe", async () => {
    const f = fake();
    const { container } = render(<RoomScope services={f.services} copy={copy} detail={detail} />);
    expect(screen.getByText(copy.scope.noServices)).toBeTruthy();
    f.state.scope = [service, bridge];
    f.arrive();
    expect(screen.getByText(`${copy.scope.version(2)} · ${copy.scope.endpoints(1)}`)).toBeTruthy();
    expect(screen.getByText(copy.scope.installs(1))).toBeTruthy();
    expect(screen.getByText(copy.scope.frozen)).toBeTruthy();
    expect(screen.getByText(copy.scope.mappings(0))).toBeTruthy();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});
