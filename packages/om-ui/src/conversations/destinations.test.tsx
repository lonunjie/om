// @vitest-environment jsdom
// Calls, People and Files (ADR-0159): views over what this device already holds.
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId, type CallNotice, type ConversationSummary } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { CallsView, FilesView, filesOf, type CallsViewCopy, type FilesViewCopy, type ConversationServices } from "./index";

afterEach(cleanup);

const ME = asProfileId("me");
const MARIA = asConversationId("conv-maria");
const axeRules = { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } };
const files: FilesViewCopy = { empty: "No files yet", photo: "Photo", video: "Video", audio: "Audio", file: "File", time: () => "today" };
const calls: CallsViewCopy = { missed: "Missed call", missedSeveral: "Missed calls", missedHeading: "Missed", none: "No missed calls", start: "Call someone", audio: "Audio call", video: "Video call", time: () => "today" };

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
  it("shows missed calls and calls only those who allow it", async () => {
    const contact = (id: string, allow: boolean) => ({ id: asConversationId(id), personId: asPersonId(id), displayName: id, ...(allow ? { allowCalls: true } : {}) }) as unknown as ConversationSummary;
    const notices: CallNotice[] = [{ callSessionId: "c1", conversationId: asConversationId("bea"), reason: "timeout", atMs: 5, folded: false }];
    const onCall = vi.fn();
    const { container } = render(<CallsView notices={notices} people={[{ contact: contact("bea", false), label: "Bea" }, { contact: contact("ann", true), label: "Ann" }]} onOpen={() => {}} onCall={onCall} copy={calls} />);
    expect(screen.getByRole("button", { name: /Bea.*Missed call/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Audio call: Bea" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Video call: Ann" }));
    expect(onCall).toHaveBeenCalledWith(expect.objectContaining({ id: "ann" }), "video");
    expect((await axe.run(container, axeRules)).violations.map((v) => v.id)).toEqual([]);
  });
});
