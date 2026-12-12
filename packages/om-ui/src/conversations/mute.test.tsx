// @vitest-environment jsdom
// Mute a chat on this device (ADR-0311): the contact sheet offers three lengths and Unmute; the list marks a muted chat quietly.
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { ContactDetail, ConversationList, MUTE_ALWAYS, MUTE_HOURS_MS, MUTE_WEEK_MS, MuteRow, mutedAt, nextMuteEnd, type ConversationServices } from "./index";

afterEach(cleanup);
const NOW = 1_800_000_000_000;
const A = asConversationId("conv-a");
const B = asConversationId("conv-b");

function services(): ConversationServices {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: asProfileId("p"), label: "P", conversations: [] });
  return { client: h, registry: createActionRegistry({ newOperationId: () => asOperationId("op") }), ctx: h.contextFor(asProfileId("p")) };
}
const summary = (id: typeof A, name: string) => ({ id, personId: asPersonId(name), displayName: name, relationship: "active" as const, lastMessageAt: null, notices: [] });

function Sheet() {
  const [until, setUntil] = useState<number | undefined>(undefined);
  return <ContactDetail services={services()} summary={summary(A, "Bob")} copy={testCopy.contact} onClose={() => undefined} mute={{ until, set: (t) => { setUntil(t ?? undefined); } }} />;
}

describe("mute a chat", () => {
  it("the times: what is muted now and when the next mute ends by itself", () => {
    const until = new Map([[A, NOW + 10], [B, MUTE_ALWAYS], [asConversationId("old"), NOW - 1]]);
    expect([...mutedAt(until, NOW)]).toEqual([A, B]);
    expect(nextMuteEnd(until, NOW)).toBe(NOW + 10);
    expect(nextMuteEnd(new Map([[B, MUTE_ALWAYS]]), NOW)).toBeUndefined();
  });

  it("offers 8 hours, a week and until turned back on, then Unmute; accessible", async () => {
    const set: (number | null)[] = [];
    const { rerender } = render(<MuteRow mute={{ until: undefined, set: (t) => { set.push(t); } }} copy={testCopy.contact.mute} now={() => NOW} />);
    await userEvent.click(screen.getByRole("button", { name: "For 8 hours" }));
    await userEvent.click(screen.getByRole("button", { name: "For a week" }));
    await userEvent.click(screen.getByRole("button", { name: "Until I turn it back on" }));
    expect(set).toEqual([NOW + MUTE_HOURS_MS, NOW + MUTE_WEEK_MS, MUTE_ALWAYS]);
    rerender(<MuteRow mute={{ until: NOW + 5, set: (t) => { set.push(t); } }} copy={testCopy.contact.mute} now={() => NOW} />);
    expect(screen.getByRole("status").textContent).toBe(`Muted until ${new Date(NOW + 5).toISOString()}`);
    await userEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(set.at(-1)).toBeNull();
    rerender(<MuteRow mute={{ until: MUTE_ALWAYS, set: () => undefined }} copy={testCopy.contact.mute} now={() => NOW} />);
    expect(screen.getByRole("status").textContent).toBe("Muted until you turn it back on");
    rerender(<MuteRow mute={{ until: NOW - 1, set: () => undefined }} copy={testCopy.contact.mute} now={() => NOW} />);
    expect(screen.getByRole("button", { name: "For 8 hours" })).toBeTruthy(); // an ended mute offers muting again
  });

  it("the contact sheet carries it, and leaves it out without a host", async () => {
    const { container } = render(<Sheet />);
    await userEvent.click(screen.getByRole("button", { name: "Until I turn it back on" }));
    expect(screen.getByText("Muted until you turn it back on")).toBeTruthy();
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    cleanup();
    render(<ContactDetail services={services()} summary={summary(A, "Bob")} copy={testCopy.contact} onClose={() => undefined} />);
    expect(screen.queryByRole("heading", { name: "Mute" })).toBeNull();
  });

  it("the list marks a muted chat and keeps its unread count", () => {
    render(<ConversationList conversations={[summary(A, "Bob"), summary(B, "Cy")]} selectedId={null} onSelect={() => undefined} copy={testCopy} unread={new Map([[A, 3], [B, 1]])} muted={new Set([A])} />);
    const [bob, cy] = screen.getAllByRole("option");
    expect(bob?.getAttribute("data-muted")).toBe("true");
    expect(within(bob as HTMLElement).getByText("Muted")).toBeTruthy();
    expect(within(bob as HTMLElement).getByText("3 unread")).toBeTruthy();
    expect(cy?.getAttribute("data-muted")).toBeNull();
  });
});
