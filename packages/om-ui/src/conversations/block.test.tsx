// @vitest-environment jsdom
// Block and unblock an established contact from their details (ADR-0319).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId, type ConversationSummary } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { BlockRow, ContactDetail, ConversationList, type ConversationServices } from "./index";

afterEach(cleanup);
const A = asConversationId("conv-a");

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: asProfileId("p"), label: "P", conversations: [{ id: A, personId: asPersonId("bob"), displayName: "Bob" }] });
  let n = 0;
  const services: ConversationServices = { client: h, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(asProfileId("p")) };
  const read = async (): Promise<ConversationSummary> => (await h.query({ kind: "GetConversationList", ctx: services.ctx }))[0] as ConversationSummary;
  return { services, read };
}

/** Re-reads the summary from Core after every change, as the app does. */
function Sheet({ services, read }: ReturnType<typeof setup>) {
  const [summary, setSummary] = useState<ConversationSummary | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => { void read().then((s) => { if (live) setSummary(s); }); };
    load();
    const unsub = services.client.subscribe({ kind: "GetConversationList", ctx: services.ctx }, load);
    return () => { live = false; unsub(); };
  }, [services, read]);
  return summary === null ? null : <ContactDetail services={services} summary={summary} copy={testCopy.contact} onClose={() => undefined} />;
}

describe("block and unblock an established contact", () => {
  it("asks once to block, then offers Unblock, which needs no confirmation; accessible", async () => {
    const s = setup();
    const { container } = render(<Sheet {...s} />);
    await userEvent.click(await screen.findByRole("button", { name: "Block" }));
    expect(screen.getByRole("group", { name: "Block them?" })).toBeTruthy();
    expect((await s.read()).blocked).toBeUndefined(); // nothing happens before the second press
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    await waitFor(async () => { expect((await s.read()).blocked).toBe(true); });
    expect(await screen.findByText("You blocked them.")).toBeTruthy();
    expect(screen.getByText("Earlier messages don't come back.")).toBeTruthy();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Unblock" }));
    await waitFor(async () => { expect((await s.read()).blocked).toBeUndefined(); });
    expect(await screen.findByRole("button", { name: "Block" })).toBeTruthy();
  });

  it("Keep leaves them unblocked", async () => {
    const s = setup();
    render(<Sheet {...s} />);
    await userEvent.click(await screen.findByRole("button", { name: "Block" }));
    await userEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.queryByRole("group", { name: "Block them?" })).toBeNull();
    expect((await s.read()).blocked).toBeUndefined();
  });

  it("is offered on the chat's row, and the question is up at once; keeping the chat closes it", async () => {
    const s = setup();
    const summary = await s.read();
    let asked = 0;
    let kept = 0;
    render(<ConversationList conversations={[summary]} selectedId={null} onSelect={() => undefined} copy={testCopy}
      organizeFor={() => ({ pinned: false, setPinned: () => undefined, markedUnread: false, setMarkedUnread: () => undefined, block: { blocked: false, ask: () => { asked += 1; } } })} />);
    await userEvent.pointer({ keys: "[MouseRight]", target: screen.getByRole("option") });
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    expect(asked).toBe(1);
    cleanup();
    render(<BlockRow services={s.services} summary={summary} copy={testCopy.contact.block} bare onCancel={() => { kept += 1; }} />);
    expect(screen.getByRole("group", { name: "Block them?" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(kept).toBe(1);
    expect((await s.read()).blocked).toBeUndefined();
  });
});
