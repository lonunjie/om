// @vitest-environment jsdom
// Calls, People and Files (ADR-0159): views over what this device already holds.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId, type ConversationSummary } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import type { CallEntry } from "../calls/callLog";
import { CallsView, FilesView, filesOf, type CallsViewCopy, type FilesViewCopy, type ConversationServices } from "./index";

afterEach(cleanup);

const ME = asProfileId("me");
const MARIA = asConversationId("conv-maria");
const axeRules = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
const files: FilesViewCopy = { empty: "No files yet", photo: "Photo", video: "Video", audio: "Audio", file: "File", time: () => "today" };
const calls: CallsViewCopy = {
  outcome: { outgoing: "Outgoing call", incoming: "Incoming call", missed: "Missed call", noAnswer: "Unanswered call", declined: "Declined call", busy: "Line busy", canceled: "Canceled call", elsewhere: "Answered on another device", failed: "Call didn’t connect" },
  missedSeveral: "Missed calls", none: "No calls yet", newCall: "New call", back: "Back to calls", start: "Call someone", group: "Group call",
  audio: "Audio call", video: "Video call", clear: "Clear call history", clearBody: "Removes the list.", cancel: "Cancel", time: () => "today",
};

describe("the files of a message", () => {
  const attachment = (index: number, mediaType: string) => ({ index, blobId: `b${String(index)}`, mediaType, size: 1, state: "remote" as const });
  it("leaves out what is said rather than sent, and counts a file sent in pieces once", () => {
    const all = [attachment(0, "audio/webm"), attachment(1, "image/webp"), attachment(2, "application/pdf")];
    expect(filesOf(all, { voiceNote: { attachmentIndex: 0 }, linkPreview: { url: "https://a.example", host: "a.example", title: "A", imageAttachmentIndex: 1 } }).map((a) => a.index)).toEqual([2]);
    expect(filesOf(all, { videoNote: { attachmentIndex: 0 } }).map((a) => a.index)).toEqual([1, 2]);
    expect(filesOf(all, { filePieces: { size: 3 } }).map((a) => a.index)).toEqual([0]);
    expect(filesOf(undefined, undefined)).toEqual([]);
  });
});

describe("Files", () => {
  it("lists files across chats without view-once ones, and opens a row's message", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [
      { text: "", direction: "incoming", attachments: [{ filename: "menu.pdf", mediaType: "application/pdf", bytes: new Uint8Array([1]) }] },
      { text: "", direction: "incoming", viewOnce: "photo", attachments: [{ filename: "secret.jpg", mediaType: "image/jpeg", bytes: new Uint8Array([1]) }] },
      { text: "listen", direction: "incoming", voiceNote: 0, attachments: [{ filename: "note.webm", mediaType: "audio/webm", bytes: new Uint8Array([1]) }] },
    ] }] });
    const services: ConversationServices = { client: h, registry: createActionRegistry({ newOperationId: () => asOperationId("op") }), ctx: h.contextFor(ME) };
    const onOpen = vi.fn();
    const { container } = render(<FilesView services={services} chats={[{ id: MARIA, name: "Maria", group: false }]} onOpen={onOpen} copy={files} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: /menu\.pdf/ }));
    expect(onOpen).toHaveBeenCalledWith(MARIA, expect.any(String));
    expect(container.textContent).not.toContain("secret.jpg");
    expect(container.textContent).not.toContain("note.webm");
    expect((await axe.run(container, axeRules)).violations.map((v) => v.id)).toEqual([]);
  });
});

describe("Calls", () => {
  const contact = (id: string, allow: boolean) => ({ id: asConversationId(id), personId: asPersonId(id), displayName: id, ...(allow ? { allowCalls: true } : {}) }) as unknown as ConversationSummary;
  const people = [{ contact: contact("bea", false), label: "Bea" }, { contact: contact("ann", true), label: "Ann" }];
  const entry = (id: string, who: string, patch: Partial<CallEntry>): CallEntry => ({ id, conversationId: asConversationId(who), outgoing: false, at: 5, reason: "timeout", ...patch });

  it("lists the calls, calls back only those who allow it, and clears after asking", async () => {
    const onCall = vi.fn();
    const onClear = vi.fn();
    const entries = [
      entry("c1", "ann", { video: true, outgoing: true, answeredAt: 1000, endedAt: 3000, reason: "hangup" }),
      entry("c2", "bea", {}),
      entry("c3", "gone", {}),
      entry("g1", "club", { group: true, answeredAt: 1000, endedAt: 61_000, reason: "hangup" }),
    ];
    const { container } = render(<CallsView entries={entries} people={people} groups={[{ id: asConversationId("club"), name: "Club", group: true }]} onOpen={() => {}} onCall={onCall} onClear={onClear} copy={calls} />);
    expect(screen.getByRole("button", { name: /Ann.*Outgoing call · 0:02/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Bea.*Missed call/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Club.*Group call · 1:00/ })).toBeTruthy();
    expect(screen.queryByText("gone")).toBeNull();
    expect(screen.queryByRole("button", { name: "Audio call: Bea" })).toBeNull();
    expect((await axe.run(container, axeRules)).violations.map((v) => v.id)).toEqual([]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Video call: Ann" }));
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ id: "ann" }), "video");
    await user.click(screen.getByRole("button", { name: "New call" }));
    await user.click(screen.getByRole("button", { name: "Audio call: Ann" }));
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ id: "ann" }), "audio");
    await user.click(screen.getByRole("button", { name: "Back to calls" }));
    await user.click(screen.getByRole("button", { name: "Clear call history" }));
    expect(onClear).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Clear call history" }));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it("shows who can be called straight away while there is no history", () => {
    render(<CallsView entries={[]} people={people} groups={[]} onOpen={() => {}} onCall={() => {}} onClear={() => {}} copy={calls} />);
    expect(screen.getByText("No calls yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Audio call: Ann" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New call" })).toBeNull();
  });
});
