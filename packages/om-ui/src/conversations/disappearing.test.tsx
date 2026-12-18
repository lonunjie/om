// @vitest-environment jsdom
// Disappearing messages in a 1:1 chat (ADR-0318): the contact sheet sets the timer, the chat says it is on, and an
// item leaves the screen the moment its expiry passes.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { ConversationView, DisappearingRow, timerChangeAt, useUnexpired, type ConversationServices } from "./index";

afterEach(() => { cleanup(); vi.useRealTimers(); });
const ME = asProfileId("me");
const MARIA = asConversationId("conv-maria");

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "hi", direction: "incoming" }] }] });
  const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
  const summary = async () => (await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: MARIA })).summary;
  return { services, summary };
}

describe("disappearing messages", () => {
  it("the sheet sets the timer and the chat says it is on; accessible", async () => {
    const { services, summary } = setup();
    const { container } = render(<DisappearingRow services={services} summary={await summary()} seconds={0} copy={testCopy.contact.disappearing} />);
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations).toEqual([]);
    await userEvent.selectOptions(screen.getByLabelText("Timer"), "3600s");
    await waitFor(async () => { expect((await summary()).disappearAfterS).toBe(3600); });
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    expect(await screen.findByText("Disappear after 3600s")).toBeTruthy();
  });

  it("refuses malformed timer requests before Core", () => {
    const { services } = setup();
    const resolve = (params: unknown) => createActionRegistry({}).resolve({ actionId: "set-disappearing-timer", params, ctx: services.ctx, origin: "direct" }).status;
    expect(resolve({ conversationId: MARIA, seconds: 3600 })).toBe("intent");
    expect(resolve({ conversationId: MARIA, seconds: -1 })).toBe("rejected");
    expect(resolve({ conversationId: MARIA, seconds: 1.5 })).toBe("rejected");
    expect(resolve({ conversationId: MARIA, seconds: 60, extra: 1 })).toBe("rejected");
  });

  it("says in the chat where the timer the messages carry changes (ADR-0318 amendment)", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [
      { text: "plain", direction: "incoming" },
      { text: "an hour", direction: "incoming", timerS: 3600 },
      { text: "still an hour", direction: "outgoing", timerS: 3600 },
      { text: "five minutes", direction: "incoming", timerS: 300 },
      { text: "off again", direction: "outgoing" },
    ] }] });
    const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
    const { container } = render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    await screen.findByText("off again");
    const lines = [...container.querySelectorAll(".om-conv-view__timer-change")].map((p) => p.textContent);
    expect(lines).toEqual(["From here, messages disappear after 3600s", "From here, messages disappear after 300s", "From here, messages stay"]);
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations).toEqual([]);
    // The rule alone: no change, a first timer, then off.
    expect(timerChangeAt([{}, { timerS: 300 }, { timerS: 300 }], 2)).toBeNull();
    expect(timerChangeAt([{ timerS: 300 }], 0)).toBe(300);
    expect(timerChangeAt([{ timerS: 300 }, {}], 1)).toBe(0);
  });

  it("a message sent with the timer on carries it", async () => {
    const { services } = setup();
    await services.client.dispatch({ kind: "SetDisappearingTimer", ctx: services.ctx, operationId: asOperationId("t"), conversationId: MARIA, seconds: 300 });
    await services.client.dispatch({ kind: "SendMessage", ctx: services.ctx, operationId: asOperationId("s"), conversationId: MARIA, draft: { text: "short-lived" } });
    const v = await services.client.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: MARIA });
    expect(v.timeline.map((i) => i.timerS)).toEqual([undefined, 300]);
  });

  it("hides an item once its expiry passes, without waiting for Core", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const items = [{ id: "a" }, { id: "b", expiresAt: 12_000 }, { id: "c", expiresAt: 9_000 }];
    function List() { return <p>{useUnexpired(items).map((i) => i.id).join(",")}</p>; }
    render(<List />);
    expect(screen.getByText("a,b")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(2_001); });
    expect(screen.getByText("a")).toBeTruthy();
  });
});
