// @vitest-environment jsdom
// Starred messages on this device (ADR-0385): the star on a message, and the list, which holds pointers and no text.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asMessageId, asOperationId, asPersonId, asProfileId, type ConversationId, type MessageId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { GroupChat, groupApiOf, runGroupAction } from "../groups/index";
import { groupsTestCopy } from "../groups/__fixtures__/copy";
import { testCopy } from "./__fixtures__/copy";
import { ConversationView, StarredList, readStarKey, starKey, type ConversationServices } from "./index";

afterEach(cleanup);

const ME = asProfileId("me");
const MARIA = asConversationId("conv-maria");
const axeRules = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "Dinner at seven?", direction: "incoming" }] }] });
  let n = 0;
  const services: ConversationServices = { client: h, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  return { h, services };
}

const opened = vi.fn();
function Both({ services, group }: { readonly services: ConversationServices; readonly group?: ConversationId }) {
  const [stars, setStars] = useState<ReadonlySet<string>>(new Set());
  const flag = (key: string, on: boolean): void => { setStars((p) => { const next = new Set(p); if (on) next.add(key); else next.delete(key); return next; }); };
  const chat = group ?? MARIA;
  const control = { has: (m: MessageId) => stars.has(starKey(chat, m)), set: (m: MessageId, on: boolean) => { flag(starKey(chat, m), on); } };
  return (
    <>
      {group === undefined
        ? <ConversationView services={services} conversationId={MARIA} copy={testCopy} stars={control} />
        : <GroupChat services={services} copy={groupsTestCopy} groupId={group as string as Parameters<typeof GroupChat>[0]["groupId"]} chats={[]} onLeft={() => {}} stars={control} />}
      <StarredList services={services} stars={stars} chats={[{ id: chat, name: group === undefined ? "Maria" : "Family", group: group !== undefined }]} copy={testCopy} onBack={() => {}} onOpen={opened} onUnstar={(c, m) => { flag(starKey(c, m), false); }} />
    </>
  );
}
const list = () => screen.getByRole("region", { name: "Starred messages" });

describe("starred messages", () => {
  it("reads a stored pointer and refuses anything else", () => {
    expect(readStarKey(starKey(MARIA, asMessageId("m1")))).toEqual({ chat: "conv-maria", message: "m1" });
    for (const bad of ["", "a", "a\n", "\nb", "a\nb\nc"]) expect(readStarKey(bad)).toBeNull();
  });

  it("stars a message, lists it, opens it and unstars it", async () => {
    const { services } = setup();
    const user = userEvent.setup();
    const { container } = render(<Both services={services} />);
    expect(list().textContent).toContain("No starred messages");
    await user.click(await screen.findByRole("button", { name: "Star: Dinner at seven?" }));
    await waitFor(() => { expect(list().textContent).toContain("Dinner at seven?"); });
    expect((await axe.run(container, axeRules)).violations.map((v) => v.id)).toEqual([]);
    await user.click(screen.getByRole("button", { name: /Maria.*Dinner at seven\?/ }));
    expect(opened).toHaveBeenCalledWith(MARIA, expect.any(String));
    await user.click(within(list()).getByRole("button", { name: "Unstar: Dinner at seven?" }));
    expect(list().textContent).toContain("No starred messages");
  });

  it("drops a deleted message from the list", async () => {
    const { services } = setup();
    const user = userEvent.setup();
    render(<Both services={services} />);
    await act(async () => { await services.client.dispatch({ kind: "SendMessage", operationId: asOperationId("send"), ctx: services.ctx, conversationId: MARIA, draft: { text: "secret plan" } }); });
    await user.click(await screen.findByRole("button", { name: "Star: secret plan" }));
    await waitFor(() => { expect(list().textContent).toContain("secret plan"); });
    await user.click(screen.getByRole("button", { name: `${testCopy.change.delete}: secret plan` }));
    await user.click(screen.getByRole("button", { name: testCopy.change.deleteConfirm }));
    await waitFor(() => { expect(list().textContent).toContain("No starred messages"); });
    expect(document.body.textContent).not.toContain("secret plan");
  });

  it("drops an expired message from the list the moment its time passes", async () => {
    const { h, services } = setup();
    const view = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: MARIA });
    const item = view.timeline[0];
    if (item === undefined) throw new Error("no message");
    const client = { ...h, query: (async (q: Parameters<typeof h.query>[0]) => (q.kind === "GetConversationView" ? { ...view, timeline: [{ ...item, expiresAt: Date.now() + 60 }] } : h.query(q))) as typeof h.query, subscribe: h.subscribe.bind(h) };
    render(<StarredList services={{ ...services, client }} stars={new Set([starKey(MARIA, item.messageId)])} chats={[{ id: MARIA, name: "Maria", group: false }]} copy={testCopy} onBack={() => {}} onOpen={() => {}} onUnstar={() => {}} />);
    await waitFor(() => { expect(list().textContent).toContain("Dinner at seven?"); });
    await waitFor(() => { expect(list().textContent).toContain("No starred messages"); });
    expect(list().textContent).not.toContain("Dinner");
  });

  it("stars a group message and drops it once an admin removes it", async () => {
    const { h, services } = setup();
    const inviteId = h.groups.simulateInvite(services.ctx, MARIA, "Family");
    await act(async () => { await runGroupAction(services, "group-accept", { inviteId }); });
    const gid = groupApiOf(services)?.list(services.ctx)[0]?.conversationId;
    if (gid === undefined) throw new Error("no group");
    h.groups.simulateMessage(services.ctx, gid, "acct-conv-maria", "meet at six");
    const user = userEvent.setup();
    render(<Both services={services} group={asConversationId(gid)} />);
    await user.click(await screen.findByRole("button", { name: "Star: meet at six" }));
    await waitFor(() => { expect(list().textContent).toContain("meet at six"); });
    await user.click(screen.getByRole("button", { name: "Remove for everyone: meet at six" }));
    await user.click(screen.getByRole("button", { name: "Yes, remove it" }));
    await waitFor(() => { expect(list().textContent).toContain("No starred messages"); });
  });
});
