// @vitest-environment jsdom
// History from a backup file above the new chat with the same person (ADR-0438): set apart and marked as unverified,
// read-only, and never counted as new, read or answered.
import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asMessageId, asPersonId, asProfileId, type ConversationView as View, type CoreClient } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { useConversationDigests } from "./hooks";
import { ConversationView, type ConversationServices } from "./index";

afterEach(cleanup);
const ME = asProfileId("me");
const CHAT = asConversationId("conv-maria");

/** The harness chat with the newest `saved` of its messages read from a backup file, as Core returns them. */
function setup(saved: number) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: CHAT, personId: asPersonId("maria"), displayName: "Maria", messages: [
    { text: "old question", direction: "incoming" },
    { text: "old answer", direction: "incoming" },
    { text: "new hello", direction: "incoming" },
  ] }] });
  const mark = (view: View): View => ({ ...view, timeline: view.timeline.map((m, i) => (i < saved ? { ...m, messageId: asMessageId(`restored:${String(i)}`), readOnly: true, fromBackup: true } : m)).slice(0, saved === 2 ? 3 : saved) });
  const query = ((q: Parameters<CoreClient["query"]>[0]) => h.query(q).then((r) => (q.kind === "GetConversationView" ? mark(r as View) : r))) as CoreClient["query"];
  const client: ConversationServices["client"] = { dispatch: (i) => h.dispatch(i), subscribe: (q, f) => h.subscribe(q, f), pendingOperations: (ctx) => h.pendingOperations(ctx), observe: (ctx, id, f) => h.observe(ctx, id, f), query };
  const services: ConversationServices = { client, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
  return { services };
}

describe("history from a backup above a live chat", () => {
  it("is set apart, marked, and cannot be replied to, forwarded or reported; accessible", async () => {
    const { services } = setup(2);
    const { container } = render(<ConversationView services={services} conversationId={CHAT} copy={testCopy} onReply={() => {}} />);
    await screen.findByText("new hello");
    const log = screen.getByRole("log");
    expect([...log.querySelectorAll(".om-conv-view__backup")].map((p) => p.textContent)).toEqual([testCopy.view.backupStart, testCopy.view.backupEnd]);
    expect([...log.querySelectorAll("li[data-from-backup]")]).toHaveLength(2);
    const items = [...log.querySelectorAll("li.om-conv-view__item")];
    expect(log.querySelectorAll(".om-conv-view__saved").length).toBeGreaterThan(0);
    expect(items[2]?.querySelector(".om-conv-view__saved")).toBeNull();
    for (const name of [testCopy.reply.action, testCopy.forward.action]) {
      expect(items[0]?.querySelector(`[aria-label^="${name}:"]`)).toBeNull();
      expect(items[2]?.querySelector(`[aria-label^="${name}:"]`)).not.toBeNull();
    }
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations).toEqual([]);
    await userEvent.setup().pointer({ keys: "[MouseLeft]", target: screen.getByText("old question") });
    expect(screen.queryByRole("button", { name: testCopy.report.action })).toBeNull();
  });

  it("ends with its own line while nothing new has been said", async () => {
    const { services } = setup(3);
    render(<ConversationView services={services} conversationId={CHAT} copy={testCopy} />);
    await screen.findByText("new hello");
    expect([...screen.getByRole("log").querySelectorAll(".om-conv-view__backup")].map((p) => p.textContent)).toEqual([testCopy.view.backupStart, testCopy.view.backupEnd]);
  });

  it("never counts as new or answered", async () => {
    const { services } = setup(2);
    const hook = renderHook(() => useConversationDigests(services, [CHAT]));
    await waitFor(() => { expect(hook.result.current.get(CHAT)).toBeDefined(); });
    const live = hook.result.current.get(CHAT);
    expect(live?.incomingAt).toHaveLength(1);
    expect(live?.lastFromBackup).toBeUndefined();
    hook.unmount();
    const only = renderHook(() => useConversationDigests(setup(3).services, [CHAT]));
    await waitFor(() => { expect(only.result.current.get(CHAT)).toBeDefined(); });
    expect(only.result.current.get(CHAT)).toMatchObject({ lastFromBackup: true, lastFromMe: false, lastDelivery: null, incomingAt: [] });
  });
});
