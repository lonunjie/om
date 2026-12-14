// @vitest-environment jsdom
// Archive a chat on this device (ADR-0316): out of the chat list until a new message, unless muted; the contact sheet offers it.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { ARCHIVED_EMPTY, ArchiveRow, ContactDetail, archiveChanges, archiveMark, isArchived, splitArchived, type ConversationServices } from "./index";

afterEach(cleanup);
const A = asConversationId("conv-a");
const B = asConversationId("conv-b");
const C = asConversationId("conv-c");
const row = (id: typeof A, lastMessageAt: number | null) => ({ id, lastMessageAt });
const NONE = new Set<typeof A>();

function services(): ConversationServices {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: asProfileId("p"), label: "P", conversations: [] });
  return { client: h, registry: createActionRegistry({ newOperationId: () => asOperationId("op") }), ctx: h.contextFor(asProfileId("p")) };
}

describe("archive a chat", () => {
  it("stays archived until a new message, unless muted", () => {
    expect(archiveMark(row(A, null))).toBe(ARCHIVED_EMPTY);
    const marks = new Map([[A, 10], [B, ARCHIVED_EMPTY]]);
    expect(isArchived(marks, row(A, 10), NONE)).toBe(true);
    expect(isArchived(marks, row(B, null), NONE)).toBe(true);
    expect(isArchived(marks, row(A, 11), NONE)).toBe(false); // a new message brings it back
    expect(isArchived(marks, row(A, 9), NONE)).toBe(false); // even one stamped earlier by a peer's clock
    expect(isArchived(marks, row(A, 11), new Set([A]))).toBe(true); // muted: stays archived
    expect(isArchived(marks, row(C, 5), NONE)).toBe(false);
    const { shown, archived } = splitArchived([row(C, 30), row(A, 10), row(B, 40)], marks, NONE);
    expect(shown.map((r) => r.id)).toEqual([C, B]);
    expect(archived.map((r) => r.id)).toEqual([A]);
  });

  it("drops the mark of a chat a message brought back, and moves a muted one's mark along", () => {
    const marks = new Map([[A, 10], [B, 20], [C, 30]]);
    const changes = archiveChanges([row(A, 11), row(B, 25), row(C, 30)], marks, new Set([B]));
    expect([...changes]).toEqual([[A, null], [B, 25]]);
    expect(archiveChanges([], marks, NONE).size).toBe(0); // a list still loading changes nothing
  });

  it("the sheet offers Archive, then Unarchive; accessible", async () => {
    const set: boolean[] = [];
    const { container, rerender } = render(<ArchiveRow archive={{ archived: false, set: (on) => { set.push(on); } }} copy={testCopy.contact.archive} />);
    await userEvent.click(screen.getByRole("button", { name: "Archive this chat" }));
    rerender(<ArchiveRow archive={{ archived: true, set: (on) => { set.push(on); } }} copy={testCopy.contact.archive} />);
    expect(screen.getByRole("status").textContent).toBe("Archived");
    await userEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    expect(set).toEqual([true, false]);
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations).toEqual([]);
  });

  it("the contact sheet carries it, and leaves it out without a host", async () => {
    function Sheet() {
      const [on, setOn] = useState(false);
      return <ContactDetail services={services()} summary={{ id: A, personId: asPersonId("Bob"), displayName: "Bob", relationship: "active", lastMessageAt: null, notices: [] }} copy={testCopy.contact} onClose={() => undefined} archive={{ archived: on, set: setOn }} />;
    }
    render(<Sheet />);
    await userEvent.click(screen.getByRole("button", { name: "Archive this chat" }));
    expect(screen.getByRole("button", { name: "Unarchive" })).toBeTruthy();
    cleanup();
    render(<ContactDetail services={services()} summary={{ id: A, personId: asPersonId("Bob"), displayName: "Bob", relationship: "active", lastMessageAt: null, notices: [] }} copy={testCopy.contact} onClose={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Archive this chat" })).toBeNull();
  });
});
