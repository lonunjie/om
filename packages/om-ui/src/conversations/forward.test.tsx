// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asMessageId, asPersonId, asProfileId, type ConversationTimelineItem, type CoreIntent } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { forwardable, ForwardPicker } from "./Forward";
import { ForwardingSetting } from "./ForwardingSetting";
import { ConversationView, type ConversationServices } from "./index";

afterEach(cleanup);

const ME = asProfileId("me");
const MARIA = asConversationId("conv-maria");
const SAM = asConversationId("conv-sam");

function setup() {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({
    profileId: ME, label: "Me",
    conversations: [
      { id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "Dinner at seven?", direction: "incoming" }] },
      { id: SAM, personId: asPersonId("sam"), displayName: "Sam", messages: [] },
    ],
  });
  const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
  return { h, services };
}

describe("forward", () => {
  it("picks another chat and sends the text there as a new message of ours", async () => {
    const { h, services } = setup();
    const { container } = render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    await userEvent.click(await screen.findByRole("button", { name: "Forward: Dinner at seven?" }));
    const list = await screen.findByRole("group", { name: "Forward to" });
    expect(screen.queryByRole("button", { name: "Forward to Maria" })).toBeNull();
    const r = await axe.run(list, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(await screen.findByRole("button", { name: "Forward to Sam" }));
    expect(await screen.findByText("Forwarded to Sam")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Forward to" })).toBeNull();
    await waitFor(async () => {
      const sam = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: SAM });
      expect(sam.timeline.map((i) => [i.direction, i.text])).toEqual([["outgoing", "Dinner at seven?"]]);
    });
    expect(container.querySelector("[aria-expanded='true']")).toBeNull();
  });

  it("names the first writer unless that is switched off, for this forward or for all of them (ADR-0441)", async () => {
    const { h, services } = setup();
    const source = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: MARIA });
    const messageId = source.timeline[0]?.messageId ?? asMessageId("?");
    const sent = async () => (await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: SAM })).timeline.map((i) => i.presentation);
    const forward = async (flip: boolean) => {
      const { unmount } = render(<ForwardPicker services={services} sourceConversationId={MARIA} messageId={messageId} copy={testCopy.forward} onClose={() => undefined} />);
      const to = await screen.findByRole<HTMLButtonElement>("button", { name: "Forward to Sam" });
      await waitFor(() => { expect(to.disabled).toBe(false); });
      if (flip) await userEvent.click(screen.getByRole("switch", { name: testCopy.forward.mark }));
      const before = (await sent()).length;
      await userEvent.click(to);
      await waitFor(async () => { expect((await sent()).length).toBe(before + 1); });
      unmount();
    };
    await forward(false);
    await forward(true);
    render(<ForwardingSetting services={services} name="showSender" copy={testCopy.forwardSettings.showSender} />);
    const setting = await screen.findByRole<HTMLInputElement>("switch", { name: testCopy.forwardSettings.showSender.label });
    expect(setting.checked).toBe(true);
    await userEvent.click(setting);
    await waitFor(() => { expect(setting.checked).toBe(false); });
    cleanup();
    await forward(false);
    expect(await sent()).toEqual([{ forwarded: true, forwardedFrom: "Maria" }, undefined, undefined]);
    render(<ConversationView services={services} conversationId={SAM} copy={testCopy} />);
    expect((await screen.findByText("Maria", { selector: "bdi" })).parentElement?.textContent).toBe("Forwarded from Maria");
  });

  it("does not offer a person who is blocked or who closed their identity: nothing can be sent to them", async () => {
    const { h, services } = setup();
    let state: { readonly blocked?: true; readonly closed?: true } = {};
    const query = async (q: Parameters<typeof h.query>[0]): Promise<unknown> => {
      const r = await h.query(q);
      return q.kind === "GetConversationList" ? (r as readonly { readonly id: string }[]).map((c) => (c.id === SAM ? { ...c, ...state } : c)) : r;
    };
    const client = Object.assign(Object.create(h) as typeof h, { query: query as typeof h.query });
    const source = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: MARIA });
    const messageId = source.timeline[0]?.messageId ?? asMessageId("?");
    for (const s of [{}, { blocked: true }, { closed: true }] as const) {
      state = s;
      const { unmount } = render(<ForwardPicker services={{ ...services, client }} sourceConversationId={MARIA} messageId={messageId} copy={testCopy.forward} onClose={() => undefined} />);
      if (Object.keys(s).length === 0) expect(await screen.findByRole("button", { name: "Forward to Sam" })).toBeTruthy();
      else { expect(await screen.findByText(testCopy.forward.none)).toBeTruthy(); expect(screen.queryByRole("button", { name: "Forward to Sam" })).toBeNull(); }
      unmount();
    }
  });

  it("forwards a photo and a voice note, each sealed again for the other chat", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({
      profileId: ME, label: "Me",
      conversations: [
        { id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "", direction: "incoming", voiceNote: 0, attachments: [{ mediaType: "audio/ogg", bytes: Uint8Array.of(1, 2), durationMs: 900 }] }] },
        { id: SAM, personId: asPersonId("sam"), displayName: "Sam", messages: [] },
      ],
    });
    const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
    render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    await userEvent.click(await screen.findByRole("button", { name: /^Forward:/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Forward to Sam" }));
    expect(await screen.findByText("Forwarded to Sam")).toBeTruthy();
    const view = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: SAM });
    const source = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: MARIA });
    const [sent] = view.timeline;
    expect(sent?.presentation?.voiceNote).toEqual({ attachmentIndex: 0 });
    expect(sent?.attachments).toHaveLength(1);
    expect(sent?.attachments?.[0]?.blobId).not.toBe(source.timeline[0]?.attachments?.[0]?.blobId);
    const opened = await h.attachments.open(services.ctx, sent?.messageId ?? asMessageId("?"), 0);
    expect(opened).toMatchObject({ ok: true, bytes: Uint8Array.of(1, 2) });
  });

  it("Cancel while several are going out stops the ones not sent yet", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({
      profileId: ME, label: "Me",
      conversations: [
        { id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "one", direction: "incoming" }, { text: "two", direction: "incoming" }] },
        { id: SAM, personId: asPersonId("sam"), displayName: "Sam", messages: [] },
      ],
    });
    let let_go = (): void => undefined;
    const held = new Promise<void>((r) => { let_go = r; });
    let tried = 0;
    const slow = Object.assign(Object.create(h) as typeof h, { dispatch: async (intent: CoreIntent) => { tried += 1; await held; return h.dispatch(intent); } });
    const services: ConversationServices = { client: slow, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
    const source = await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: MARIA });
    const [one, two] = source.timeline;
    if (one === undefined || two === undefined) throw new Error("no messages");
    render(<ForwardPicker services={services} sourceConversationId={MARIA} messageId={one.messageId} more={[{ messageId: two.messageId, files: 0 }]} copy={testCopy.forward} onClose={() => undefined} />);
    await userEvent.click(await screen.findByRole("button", { name: "Forward to Sam" }));
    await waitFor(() => { expect(tried).toBe(1); });
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    let_go();
    await waitFor(async () => { expect((await h.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: SAM })).timeline.map((i) => i.text)).toEqual(["one"]); });
    await new Promise((r) => setTimeout(r, 50));
    expect(tried).toBe(1);
  });

  it("takes focus, closes on Escape and gives focus back, also with no other chat to send to", async () => {
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ME, label: "Me", conversations: [{ id: MARIA, personId: asPersonId("maria"), displayName: "Maria", messages: [{ text: "Dinner at seven?", direction: "incoming" }] }] });
    const services: ConversationServices = { client: h, registry: createActionRegistry({}), ctx: h.contextFor(ME) };
    render(<ConversationView services={services} conversationId={MARIA} copy={testCopy} />);
    const open = await screen.findByRole("button", { name: "Forward: Dinner at seven?" });
    await userEvent.click(open);
    const panel = await screen.findByRole("group", { name: "Forward to" });
    await waitFor(() => { expect(panel.contains(document.activeElement)).toBe(true); });
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Forward to" })).toBeNull();
    expect(document.activeElement).toBe(open);
  });

  it("offers Forward for words and stored files, not for places, cards, direct files or disappearing messages", () => {
    const base = { messageId: asMessageId("m1"), direction: "incoming", text: "hi", sentAt: 1 } as unknown as ConversationTimelineItem;
    const file = (state: string) => ({ ...base, text: "", attachments: [{ index: 0, state }] }) as unknown as ConversationTimelineItem;
    expect(forwardable(base)).toBe(true);
    expect(forwardable({ ...base, text: " " })).toBe(false);
    expect(forwardable(file("remote"))).toBe(true);
    expect(forwardable(file("stored_for_later"))).toBe(true);
    for (const state of ["uploading", "remote_direct", "waiting_for_recipient", "delivered_locally", "not_offered"]) expect(forwardable(file(state))).toBe(false);
    expect(forwardable({ ...base, presentation: { voiceNote: { attachmentIndex: 0 } } })).toBe(true);
    expect(forwardable({ ...base, presentation: { locationCard: { latE7: 0, lonE7: 0, geo: "geo:0,0" } } })).toBe(false);
    expect(forwardable({ ...base, retention: "view_once" })).toBe(false);
    expect(forwardable({ ...base, retention: "disappearing" })).toBe(false);
  });

  it("the registry takes exactly a source chat, a message and a destination", () => {
    const { services } = setup();
    const ok = services.registry.resolve({ actionId: "forward-message", params: { sourceConversationId: "a", messageId: "m1", conversationId: "b" }, ctx: services.ctx, origin: "direct" });
    expect(ok).toMatchObject({ status: "intent", intent: { kind: "ForwardMessage", sourceConversationId: "a", messageId: "m1", conversationId: "b" } });
    expect(services.registry.resolve({ actionId: "forward-message", params: { sourceConversationId: "a", messageId: "m1", conversationId: "b", attachments: ["ab".repeat(32)] }, ctx: services.ctx, origin: "direct" })).toMatchObject({ intent: { attachments: ["ab".repeat(32)] } });
    expect(services.registry.resolve({ actionId: "forward-message", params: { sourceConversationId: "a", messageId: "m1", conversationId: "b", attachments: [] }, ctx: services.ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
    expect(services.registry.resolve({ actionId: "forward-message", params: { messageId: "m1", conversationId: "b" }, ctx: services.ctx, origin: "direct" })).toEqual({ status: "rejected", code: "invalid_params" });
  });
});
