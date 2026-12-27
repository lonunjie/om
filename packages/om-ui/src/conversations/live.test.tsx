// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asConversationId, asMessageId, asProfileId, type ConversationSummary, type CoreIntent, type LiveLocationView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { Composer, LiveLocationCard, StatusScreen, statusesOf, type ConversationServices } from "./index";

afterEach(cleanup);

const CHAT = asConversationId("c1");

/** A services object that records what would be sent to Core. */
function setup() {
  const sent: CoreIntent[] = [];
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: asProfileId("me"), label: "Me", conversations: [] });
  const services = {
    client: {
      dispatch: (i: CoreIntent) => { sent.push(i); return Promise.resolve({ operationId: i.operationId }); },
      observe: (_c: unknown, _o: unknown, cb: (o: { kind: string }) => void) => { cb({ kind: "PendingNetwork" }); return () => undefined; },
    },
    registry: createActionRegistry({}),
    ctx: h.contextFor(asProfileId("me")),
  } as unknown as ConversationServices;
  return { sent, services };
}

const axeClean = async (node: Element): Promise<void> => {
  const r = await axe.run(node, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(r.violations.map((v) => v.id)).toEqual([]);
};

const running: LiveLocationView = { until: Date.now() + 3_600_000, updatedAt: Date.now(), point: { latE7: 145_000_000, lonE7: 1_210_000_000, geo: "geo:14.5000000,121.0000000" }, refused: false };

describe("live location (ADR-0405)", () => {
  it("offers Stop on our own share and sends the end", async () => {
    const { sent, services } = setup();
    const { container } = render(<LiveLocationCard services={services} conversationId={CHAT} messageId={asMessageId("m1")} live={running} outgoing copy={testCopy.attachments} />);
    expect(container.textContent).toContain("14.5000");
    await axeClean(container);
    await userEvent.click(screen.getByRole("button", { name: testCopy.attachments.live.stop }));
    expect(sent).toMatchObject([{ kind: "StopLiveLocation", conversationId: CHAT, messageId: "m1", note: testCopy.attachments.live.endedNote }]);
  });

  it("shows no place once its time is up, or once ended, and no Stop to the other person", () => {
    const { services } = setup();
    const stopped: LiveLocationView = { until: running.until, updatedAt: running.updatedAt, refused: false };
    for (const live of [{ ...running, until: Date.now() - 1 }, stopped]) {
      const { container } = render(<LiveLocationCard services={services} conversationId={CHAT} messageId={asMessageId("m1")} live={live} outgoing={false} copy={testCopy.attachments} />);
      expect(container.textContent).toContain(testCopy.attachments.live.ended);
      expect(container.textContent).not.toContain("14.5000");
      expect(screen.queryByRole("button")).toBeNull();
      cleanup();
    }
  });

  it("offers the phone's maps app only where there is one, and only while a place is shown", async () => {
    const { services } = setup();
    const withMaps = { ...services, mapHref: (lat: number, lon: number) => `geo:${String(lat)},${String(lon)}` };
    const { container } = render(<LiveLocationCard services={withMaps} conversationId={CHAT} messageId={asMessageId("m1")} live={running} outgoing={false} copy={testCopy.attachments} />);
    expect(screen.getByRole("link", { name: testCopy.attachments.location.openInMaps }).getAttribute("href")).toBe("geo:145000000,1210000000");
    await axeClean(container);
    cleanup();
    render(<LiveLocationCard services={withMaps} conversationId={CHAT} messageId={asMessageId("m1")} live={{ ...running, until: Date.now() - 1 }} outgoing={false} copy={testCopy.attachments} />);
    expect(screen.queryByRole("link")).toBeNull();
    cleanup();
    render(<LiveLocationCard services={services} conversationId={CHAT} messageId={asMessageId("m1")} live={running} outgoing={false} copy={testCopy.attachments} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("is started from the composer for the time picked, never without that press", async () => {
    const { sent, services } = setup();
    const location = { current: vi.fn(() => Promise.resolve({ latE7: 1, lonE7: 2, accuracyM: 9.4 })) };
    render(<Composer services={services} conversationId={CHAT} copy={testCopy} draft="" onDraftChange={() => undefined} capture={{ location }} />);
    expect(location.current).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: testCopy.composer.more }));
    await userEvent.click(await screen.findByRole("button", { name: testCopy.attachments.shareLocation }));
    await userEvent.click(await screen.findByRole("button", { name: testCopy.attachments.live.for1Hour }));
    await waitFor(() => { expect(sent.map((i) => i.kind)).toEqual(["StartLiveLocation"]); });
    expect(sent[0]).toMatchObject({ durationS: 3600, latE7: 1, lonE7: 2, accuracyM: 9, note: testCopy.attachments.live.note });
  });
});

const chat = (id: string, name: string, statuses: ConversationSummary["statuses"] = []): ConversationSummary =>
  ({ id: asConversationId(id), personId: id, displayName: name, lastMessageAt: null, notices: [], relationship: "active", statuses } as unknown as ConversationSummary);
const later = Date.now() + 3_600_000;

describe("status (ADR-0405)", () => {
  const chats = [
    chat("c1", "Maria", [
      { messageId: asMessageId("a"), outgoing: false, text: "At the beach", sentAt: 2, until: later },
      { messageId: asMessageId("b"), outgoing: true, text: "Away today", sentAt: 1, until: later },
    ]),
    chat("c2", "Sam", [
      { messageId: asMessageId("c"), outgoing: true, text: "Away today", sentAt: 1, until: later },
      { messageId: asMessageId("d"), outgoing: false, text: "Yesterday", sentAt: 1, until: 5 },
    ]),
  ];

  it("groups our copies into one and drops what has ended", () => {
    const { own, theirs } = statusesOf(chats, Date.now());
    expect(own.map((s) => [s.text, s.copies.length])).toEqual([["Away today", 2]]);
    expect(theirs.map((s) => [s.name, s.text])).toEqual([["Maria", "At the beach"]]);
  });

  it("posts only to the people picked, and takes a status back from each of them", async () => {
    const { sent, services } = setup();
    let picked: ReadonlySet<ReturnType<typeof asConversationId>> = new Set();
    const onReply = vi.fn();
    const view = () => <StatusScreen services={services} chats={chats} copy={testCopy.status} picked={picked} onPicked={(n) => { picked = n; }} onBack={() => undefined} onReply={onReply} />;
    const { container, rerender } = render(view());
    await userEvent.click(screen.getByRole("button", { name: testCopy.status.add }));
    await userEvent.type(screen.getByRole("textbox", { name: testCopy.status.words }), "Hello");
    expect(screen.getByRole("button", { name: testCopy.status.post }).hasAttribute("disabled")).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: "Sam" }));
    rerender(view());
    await axeClean(container);
    await userEvent.click(screen.getByRole("button", { name: testCopy.status.post }));
    await waitFor(() => { expect(sent).toHaveLength(1); });
    expect(sent[0]).toMatchObject({ kind: "SendStatus", conversationId: "c2", text: "Hello" });
    await userEvent.click(screen.getByRole("button", { name: testCopy.status.remove }));
    await waitFor(() => { expect(sent.filter((i) => i.kind === "DeleteMessage").map((i) => (i as { conversationId: string }).conversationId)).toEqual(["c1", "c2"]); });
    await userEvent.click(screen.getByRole("button", { name: testCopy.status.reply }));
    expect(onReply).toHaveBeenCalledWith("c1");
  });
});
