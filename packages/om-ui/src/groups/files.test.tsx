// @vitest-environment jsdom
// Files, voice notes, link cards and forwarding in a group (ADR-0368), with the chat's own tray, viewer and forward list. The
// harness keeps no group files, so a wrapper says what Core would and records what was asked.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AttachmentApi, asConversationId, asMessageId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { CoreIntent, FilesApi, GroupDetailView, GroupMessageView, MicrophoneApi, OutcomeClass, PickedFile } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "../conversations/__fixtures__/copy";
import type { ConversationServices } from "../conversations/services";
import type { StagedItem } from "../conversations/staging";
import { groupsTestCopy as copy } from "./__fixtures__/copy";
import { GroupChat, GroupComposer } from "./GroupChat";
import { ForwardPicker } from "../conversations/Forward";

const ME = asProfileId("me");
const ANA = asConversationId("c-ana");
const att = testCopy.attachments;

afterEach(cleanup);
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const picked: PickedFile = { name: "notes.txt", size: 3, mimeType: "text/plain", bytes: () => Promise.resolve(Uint8Array.of(1, 2, 3)) };
const files: FilesApi = { pick: () => Promise.resolve([picked]) };
const microphone: MicrophoneApi = { requestAccess: () => Promise.resolve("granted" as const), startRecording: () => Promise.reject(new Error("not used")) };

async function setup(change: (d: GroupDetailView) => GroupDetailView = (d) => d, messages: readonly GroupMessageView[] = []) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: ANA, personId: asPersonId("p-ana"), displayName: "Ana", messages: [] }] });
  h.groups.simulateInvite(h.contextFor(ME), ANA, "Family");
  const base = h.groups;
  const groups: ConversationServices["client"]["groups"] = Object.assign(Object.create(base) as typeof base, {
    get: (ctx: Parameters<typeof base.get>[0], id: Parameters<typeof base.get>[1]) => { const d = base.get(ctx, id); return d === null ? null : change({ ...d, canUpload: true }); },
    messages: () => messages,
  });
  let n = 0;
  const services: ConversationServices = { client: { ...h, groups }, registry: createActionRegistry({ newOperationId: () => asOperationId(`op-${String(++n)}`) }), ctx: h.contextFor(ME) };
  await base.do(services.ctx, { kind: "accept", inviteId: base.invites(services.ctx)[0]?.id ?? "" });
  const gid = base.list(services.ctx)[0]?.conversationId;
  if (gid === undefined) throw new Error("no group");
  const sent: CoreIntent[] = [];
  const listeners: ((o: OutcomeClass) => void)[] = [];
  vi.spyOn(h.attachments, "prepare").mockResolvedValue({ ok: true, blobId: "ab".repeat(32) });
  vi.spyOn(services.client, "dispatch").mockImplementation((intent) => { sent.push(intent); return Promise.resolve({ operationId: intent.operationId, profileId: ME }); });
  vi.spyOn(services.client, "observe").mockImplementation((_ctx, _op, listener) => { listeners.push(listener); return () => undefined; });
  const settle = (o: OutcomeClass): void => { for (const l of listeners.splice(0)) l(o); };
  return { services, gid, sent, settle };
}
type Setup = Awaited<ReturnType<typeof setup>>;

function Composing({ s, open = true, linkPreviews = false }: { readonly s: Setup; readonly open?: boolean; readonly linkPreviews?: boolean }) {
  const [draft, setDraft] = useState("");
  const [staged, setStaged] = useState<readonly StagedItem[]>([]);
  return open ? <GroupComposer services={s.services} copy={copy} groupId={s.gid} draft={draft} onDraftChange={setDraft} attachmentCopy={att} capture={{ files, microphone }} staged={staged} onStagedChange={setStaged} linkPreviews={linkPreviews} /> : null;
}

const more = () => userEvent.click(screen.getByRole("button", { name: copy.chat.more }));
const attach = async (): Promise<void> => {
  await more();
  await userEvent.click(screen.getByRole("button", { name: att.attach }));
  await screen.findByRole("list", { name: att.tray });
};
const send = () => userEvent.click(screen.getByRole("button", { name: copy.chat.send }));

describe("sending files to a group", () => {
  it("offers the voice button, holds the tray until every file is stored, then clears it", async () => {
    const s = await setup();
    const view = render(<Composing s={s} />);
    expect(screen.getByRole("button", { name: att.recordVoice })).toBeTruthy();
    await userEvent.type(screen.getByRole("textbox"), "Minutes");
    await attach();
    await send();
    expect(await screen.findByText(att.waiting)).toBeTruthy();
    expect(screen.getByRole("list", { name: att.tray })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: copy.chat.send }).disabled).toBe(true);
    expect(await axeViolations(view.container)).toEqual([]);
    expect(s.sent).toEqual([expect.objectContaining({ kind: "SendAttachments", conversationId: s.gid, draft: { text: "Minutes" }, attachments: [{ blobId: "ab".repeat(32) }] })]);
    s.settle({ kind: "Committed" });
    await waitFor(() => { expect(screen.queryByRole("list", { name: att.tray })).toBeNull(); });
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("");
  });

  it("stages a pasted picture, and leaves it to the box for a member who may not upload (ADR-0404)", async () => {
    const s = await setup();
    render(<Composing s={s} />);
    const file = new File([Uint8Array.of(1)], "a.gif", { type: "image/gif" });
    fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [file], getData: () => "" } });
    await screen.findByRole("list", { name: att.tray });
    cleanup();
    render(<Composing s={await setup((d) => ({ ...d, canUpload: false }))} />);
    expect(fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [file], getData: () => "" } })).toBe(true);
    expect(screen.queryByRole("list", { name: att.tray })).toBeNull();
  });

  it("sends one picture as view once, without words (ADR-0404)", async () => {
    const s = await setup();
    vi.spyOn(files, "pick").mockResolvedValueOnce([{ ...picked, name: "a.png", mimeType: "image/png" }]);
    render(<Composing s={s} />);
    await attach();
    await userEvent.click(screen.getByRole("switch", { name: att.viewOnce.toggle }));
    expect(screen.getByText(att.viewOnce.groupHint)).toBeTruthy();
    await userEvent.type(screen.getByRole("textbox"), "words");
    await send();
    expect(screen.getByText(att.viewOnce.noWords)).toBeTruthy();
    expect(s.sent).toEqual([]);
    await userEvent.clear(screen.getByRole("textbox"));
    await send();
    await waitFor(() => { expect(s.sent.map((i) => i.kind)).toEqual(["SendViewOnce"]); });
  });

  it("says a refused send and keeps the files and the words", async () => {
    const s = await setup();
    render(<Composing s={s} />);
    await userEvent.type(screen.getByRole("textbox"), "Minutes");
    await attach();
    await send();
    await screen.findByText(att.waiting);
    s.settle({ kind: "Rejected", reason: "unavailable" });
    expect(await screen.findByText(copy.chat.sendFailed)).toBeTruthy();
    expect(screen.getByRole("list", { name: att.tray })).toBeTruthy();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Minutes");
  });

  it("seals the files again for the next Send after a refusal, since Core no longer holds the first ones", async () => {
    const s = await setup();
    const prepare = vi.spyOn(s.services.client.attachments as AttachmentApi, "prepare");
    prepare.mockResolvedValueOnce({ ok: true, blobId: "01".repeat(32) }).mockResolvedValueOnce({ ok: true, blobId: "02".repeat(32) });
    render(<Composing s={s} />);
    await attach();
    await send();
    await screen.findByText(att.waiting);
    s.settle({ kind: "Rejected", reason: "quota" });
    await screen.findByText(copy.chat.sendFailed);
    await send();
    await waitFor(() => { expect(s.sent).toHaveLength(2); });
    expect(s.sent[1]).toMatchObject({ attachments: [{ blobId: "02".repeat(32) }] });
  });

  it("takes the wait up again under the same operation after the composer was away", async () => {
    const s = await setup();
    const view = render(<Composing s={s} />);
    await attach();
    await send();
    await screen.findByText(att.waiting);
    view.rerender(<Composing s={s} open={false} />);
    view.rerender(<Composing s={s} />);
    await waitFor(() => { expect(s.sent).toHaveLength(2); });
    expect(s.sent[1]).toBe(s.sent[0]);
  });

  it("offers no file or voice choice to a member who may not upload", async () => {
    const s = await setup((d) => ({ ...d, canUpload: false }));
    render(<Composing s={s} />);
    expect(screen.queryByRole("button", { name: att.recordVoice })).toBeNull();
    await more();
    expect(screen.queryByRole("button", { name: att.attach })).toBeNull();
  });

  it("sends a link card into a group, and offers none while messages disappear", async () => {
    const s = await setup();
    render(<Composing s={s} linkPreviews />);
    await userEvent.type(screen.getByRole("textbox"), "see https://example.org/a");
    await userEvent.click(screen.getByRole("button", { name: att.linkPreview.offer }));
    await userEvent.type(screen.getByRole("textbox", { name: att.linkPreview.titleLabel }), "A page");
    await send();
    expect(s.sent).toEqual([expect.objectContaining({ kind: "SendMessageWithLinkPreview", conversationId: s.gid, linkPreview: { url: "https://example.org/a", title: "A page" } })]);
    cleanup();
    const timed = await setup((d) => ({ ...d, protection: { ...d.protection, disappearingTimer: 3600 } }));
    render(<Composing s={timed} linkPreviews />);
    await userEvent.type(screen.getByRole("textbox"), "see https://example.org/a");
    expect(screen.queryByRole("button", { name: att.linkPreview.offer })).toBeNull();
  });
});

const message = (id: string, extra: Partial<GroupMessageView>): GroupMessageView => ({ id, senderAccount: "acct-ana", senderDevice: "d", epoch: 1, text: "", atMs: 500, outgoing: false, ...extra });

describe("a group's files, cards and forwarding", () => {
  const photo = message("p1", { attachmentMessageId: asMessageId("room/g/p1"), attachments: [{ index: 0, blobId: "b", mediaType: "image/jpeg", size: 9, state: "remote", filename: "sea.jpg" }] });
  const card = message("c1", { presentation: { linkPreview: { url: "https://example.org/a", title: "A page", host: "example.org" } } });
  const plain = message("t1", { text: "Lunch at noon" });

  it("shows a photo that opens in the viewer, and a link card without any file", async () => {
    const s = await setup((d) => d, [photo, card]);
    // Nothing is kept on this device yet, so asking only for a kept copy finds none (ADR-0473).
    const open = vi.fn((_ctx: unknown, _id: unknown, _index: number, options?: { keptOnly?: boolean }) =>
      Promise.resolve(options?.keptOnly === true ? { ok: false, refusal: { error: "not_found" } } : { ok: true, bytes: Uint8Array.of(1), mediaType: "image/jpeg", filename: "sea.jpg" }));
    const services = { ...s.services, client: Object.assign(Object.create(s.services.client) as typeof s.services.client, { attachments: { ...s.services.client.attachments, open } }) };
    render(<GroupChat services={services} copy={copy} groupId={s.gid} chats={[]} onLeft={() => undefined} attachmentCopy={att} />);
    expect(screen.getByRole("group", { name: att.linkPreview.card("example.org") })).toBeTruthy();
    // The first press shows the picture in the chat, the second opens it large.
    URL.createObjectURL = () => "blob:sea";
    URL.revokeObjectURL = () => undefined;
    await userEvent.click(screen.getByRole("button", { name: att.photo.view("sea.jpg") }));
    expect(await screen.findByRole("img", { name: "sea.jpg" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: att.photo.view("sea.jpg") }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("forwards words and files to a chat, sealing each file again first, and offers no card", async () => {
    const s = await setup((d) => d, [photo, card, plain]);
    render(<GroupChat services={s.services} copy={copy} groupId={s.gid} chats={[]} onLeft={() => undefined} attachmentCopy={att} forwardCopy={testCopy.forward} />);
    const forward = screen.getAllByRole("button", { name: new RegExp(`^${testCopy.forward.action}:`) });
    expect(forward).toHaveLength(2);
    await userEvent.click(screen.getByRole("button", { name: `${testCopy.forward.action}: Lunch at noon` }));
    await userEvent.click(within(screen.getByRole("group", { name: testCopy.forward.title })).getByRole("button", { name: testCopy.forward.to("Ana") }));
    expect(s.sent).toEqual([expect.objectContaining({ kind: "ForwardMessage", sourceConversationId: s.gid, messageId: "t1", conversationId: ANA })]);
    s.settle({ kind: "Committed" });
    expect(await screen.findByText(testCopy.forward.done("Ana"))).toBeTruthy();
  });

  it("forwards a group's photo under the id that opens it, and says why when it cannot be fetched", async () => {
    const s = await setup((d) => d, [photo]);
    const again = vi.fn<NonNullable<AttachmentApi["prepareForward"]>>()
      .mockResolvedValueOnce({ ok: true, blobId: "cd".repeat(32) }).mockResolvedValueOnce({ ok: false, refusal: { error: "not_found" } });
    Object.assign(s.services.client.attachments as AttachmentApi, { prepareForward: again });
    render(<GroupChat services={s.services} copy={copy} groupId={s.gid} chats={[]} onLeft={() => undefined} attachmentCopy={att} forwardCopy={testCopy.forward} />);
    const open = async (): Promise<void> => {
      await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${testCopy.forward.action}:`) }));
      await userEvent.click(within(screen.getByRole("group", { name: testCopy.forward.title })).getByRole("button", { name: testCopy.forward.to("Ana") }));
    };
    await open();
    await waitFor(() => { expect(s.sent).toEqual([expect.objectContaining({ kind: "ForwardMessage", messageId: "p1", attachments: ["cd".repeat(32)] })]); });
    expect(again).toHaveBeenCalledWith(s.services.ctx, { sourceConversationId: s.gid, messageId: "p1", fileMessageId: "room/g/p1", index: 0 });
    s.settle({ kind: "Committed" });
    await screen.findByText(testCopy.forward.done("Ana"));
    await open();
    expect(await screen.findByText(att.refusal({ error: "not_found" }))).toBeTruthy();
    expect(s.sent).toHaveLength(1);
  });

  it("keeps a group's file in your files when they are turned on, and never a disappearing one", async () => {
    const going = message("g1", { ...photo, id: "g1", expiresAt: Date.now() + 3_600_000, text: "for now" });
    const s = await setup((d) => d, [{ ...photo, text: "the sea" }, going]);
    const keep = vi.fn(() => Promise.resolve(true));
    render(<GroupChat services={{ ...s.services, keepFile: { on: () => true, keep } }} copy={copy} groupId={s.gid} chats={[]} onLeft={() => undefined} attachmentCopy={att} />);
    const kept = copy.chat.messageActions.keep;
    fireEvent.contextMenu(screen.getByText("for now"));
    expect(within(screen.getByRole("dialog", { name: copy.chat.messageActions.title })).queryByRole("button", { name: kept })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: copy.chat.messageActions.close }));
    fireEvent.contextMenu(screen.getByText("the sea"));
    await userEvent.click(within(screen.getByRole("dialog", { name: copy.chat.messageActions.title })).getByRole("button", { name: kept }));
    expect(keep).toHaveBeenCalledWith("room/g/p1", 1);
    expect(await screen.findByText(copy.chat.messageActions.kept)).toBeTruthy();
  });

  it("offers a group as a place to forward a chat's message to", async () => {
    const s = await setup();
    render(<ForwardPicker services={s.services} sourceConversationId={ANA} messageId={asMessageId("m1")} copy={testCopy.forward} onClose={() => undefined} />);
    await userEvent.click(await screen.findByRole("button", { name: testCopy.forward.to("Family") }));
    expect(s.sent).toEqual([expect.objectContaining({ kind: "ForwardMessage", sourceConversationId: ANA, conversationId: s.gid })]);
  });
});
