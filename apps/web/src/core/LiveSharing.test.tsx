// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asMessageId, asProfileId, type ConversationSummary, type CoreIntent } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry, type ConversationServices } from "@om/ui";
import { conversationCopy } from "../copy/en";
import { LIVE_EVERY_MS, LiveSharing, metresApart } from "./LiveSharing";

const copy = conversationCopy.attachments.live;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function setup() {
  const sent: CoreIntent[] = [];
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: asProfileId("me"), label: "Me", conversations: [] });
  const services = {
    client: {
      dispatch: (i: CoreIntent) => { sent.push(i); return Promise.resolve({ operationId: i.operationId }); },
      observe: (_c: unknown, _o: unknown, cb: (o: { kind: string }) => void) => { cb({ kind: "PendingNetwork" }); return () => undefined; },
    },
    registry: createActionRegistry({}),
    ctx: h.contextFor(asProfileId("me")),
  } as unknown as ConversationServices;
  let fix = { latE7: 145_000_000, lonE7: 1_210_000_000, accuracyM: 10 };
  const location = { current: vi.fn(() => Promise.resolve(fix)) };
  return { sent, services, location, moveNorth: (e7: number) => { fix = { ...fix, latE7: fix.latE7 + e7 }; } };
}

const chat = (until: number): ConversationSummary =>
  ({ id: asConversationId("c1"), personId: "p", displayName: "Maria", lastMessageAt: null, notices: [], relationship: "active", liveShares: [{ messageId: asMessageId("m1"), until }] } as unknown as ConversationSummary);
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("keeping a live location moving (ADR-0405)", () => {
  it("reads no place while nothing is shared", async () => {
    const { services, location } = setup();
    const { container } = render(<LiveSharing services={services} chats={[]} location={location} copy={copy} onOpen={() => undefined} />);
    await pass(10 * LIVE_EVERY_MS);
    expect(location.current).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("says so on screen, sends a move only when the place changed, and stops on the press", async () => {
    const { sent, services, location, moveNorth } = setup();
    render(<LiveSharing services={services} chats={[chat(Date.now() + 3_600_000)]} location={location} copy={copy} onOpen={() => undefined} />);
    expect(screen.getByRole("status").textContent).toContain(copy.sharing("Maria", 0));
    await pass(6_000);
    expect(sent.map((i) => i.kind)).toEqual(["UpdateLiveLocation"]);
    await pass(LIVE_EVERY_MS);
    expect(sent).toHaveLength(1);
    moveNorth(10_000); // about 110 metres
    await pass(LIVE_EVERY_MS);
    expect(sent).toHaveLength(2);
    act(() => { screen.getByRole("button", { name: copy.stop }).click(); });
    expect(sent.at(-1)).toMatchObject({ kind: "StopLiveLocation", messageId: "m1", note: copy.endedNote });
  });

  it("sends nothing while OM is not on screen", async () => {
    const { sent, services, location } = setup();
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    render(<LiveSharing services={services} chats={[chat(Date.now() + 3_600_000)]} location={location} copy={copy} onOpen={() => undefined} />);
    await pass(3 * LIVE_EVERY_MS);
    expect(location.current).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    hidden.mockRestore();
  });

  it("ends a share whose time is up, once", async () => {
    const { sent, services, location } = setup();
    render(<LiveSharing services={services} chats={[chat(Date.now() - 1)]} location={location} copy={copy} onOpen={() => undefined} />);
    await pass(3 * LIVE_EVERY_MS);
    expect(sent.map((i) => i.kind)).toEqual(["StopLiveLocation"]);
    expect(location.current).not.toHaveBeenCalled();
  });

  it("tries again when ending a share whose time is up did not work", async () => {
    const { sent, services, location } = setup();
    let refuse = true;
    const record = (i: CoreIntent) => { sent.push(i); return Promise.resolve({ operationId: i.operationId }); };
    (services as unknown as { client: { dispatch: typeof record } }).client.dispatch = (i) => (refuse ? Promise.reject(new Error("storage")) : record(i));
    render(<LiveSharing services={services} chats={[chat(Date.now() - 1)]} location={location} copy={copy} onOpen={() => undefined} />);
    await pass(LIVE_EVERY_MS / 2);
    refuse = false;
    await pass(5 * LIVE_EVERY_MS);
    expect(sent.map((i) => i.kind)).toEqual(["StopLiveLocation"]);
  });

  it("measures distance well enough to tell 30 metres", () => {
    const at = { latE7: 145_000_000, lonE7: 1_210_000_000 };
    expect(metresApart(at, { ...at, latE7: at.latE7 + 2_000 })).toBeCloseTo(22, 0);
    expect(metresApart({ latE7: 0, lonE7: 1_799_999_000 }, { latE7: 0, lonE7: -1_799_999_000 })).toBeLessThan(30);
  });
});
