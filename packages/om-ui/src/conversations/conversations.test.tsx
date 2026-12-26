// @vitest-environment jsdom
import { resumeHeld } from "./heldChoices";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asPersonId, asProfileId } from "@om/platform-api";
import type { CoreClient, PendingOperationView } from "@om/platform-api";
import { createHarness } from "@om/core-harness";
import { createActionRegistry } from "../actions/registry";
import { testCopy } from "./__fixtures__/copy";
import { Composer, ContactDetail, ConversationList, ConversationView, MessageRequest, RichText, StrangerPressure, useConversationList, type ConversationServices } from "./index";

afterEach(cleanup);
const axeViolations = async (el: Element): Promise<string[]> => {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return r.violations.map((v) => `${v.id}: ${v.help}`);
};

const ALICE = asProfileId("alice");
const BOB = asProfileId("bob");
const CONV_A = asConversationId("conv-ab");
const CONV_B = asConversationId("conv-ba");

describe("contact account check", () => {
  const peerAccount = "1ab2".repeat(16);
  const ownAccount = "aa9f".repeat(16);
  const summary = {
    id: CONV_A, personId: asPersonId("bob"), displayName: "Bob", relationship: "active" as const,
    lastMessageAt: null, notices: [], peerAccount,
  };

  it("shows both account IDs and checks the full ID from a trusted source", async () => {
    const { services } = setup();
    const { container } = render(<ContactDetail {...{ ownAccount }} services={services} summary={summary} copy={testCopy.contact} onClose={() => undefined} />);
    const user = userEvent.setup();
    await user.click(screen.getByText("Verify account"));
    expect(screen.getByText(ownAccount)).toBeTruthy();
    expect(screen.getByText(peerAccount)).toBeTruthy();
    const input = screen.getByRole("textbox", { name: "Account ID they give you" });
    const check = screen.getByRole("button", { name: "Check account ID" });
    await user.click(input);
    await user.paste(peerAccount.slice(0, -1));
    await user.click(check);
    expect(screen.getByText("Enter the full account ID.")).toBeTruthy();
    await user.clear(input);
    await user.paste(ownAccount);
    await user.click(check);
    expect(screen.getByText("The account IDs differ.")).toBeTruthy();
    await user.clear(input);
    await user.paste(peerAccount.toUpperCase());
    await user.click(check);
    expect(screen.getByText("The account IDs match.")).toBeTruthy();
    await user.clear(input);
    expect(screen.queryByText("The account IDs match.")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("offers no check for restored history or an unbound account", () => {
    const { services } = setup();
    const { rerender } = render(<ContactDetail {...{ ownAccount }} services={services} summary={{ ...summary, relationship: "restored" }} copy={testCopy.contact} onClose={() => undefined} />);
    expect(screen.queryByText("Verify account")).toBeNull();
    rerender(<ContactDetail {...{ ownAccount }} services={services} summary={{ ...summary, relationship: "accepted_unbound" }} copy={testCopy.contact} onClose={() => undefined} />);
    expect(screen.queryByText("Verify account")).toBeNull();
  });
});

function setup(opIds: string[] = []) {
  const h = createHarness({ env: {}, clock: () => 1000 });
  h.seedProfile({ profileId: ALICE, label: "Alice", conversations: [{ id: CONV_A, personId: asPersonId("bob-person"), displayName: "Bob", messages: [{ text: "hello alice", direction: "incoming" }] }], introductions: [{ id: "req-1", from: asPersonId("stranger"), personId: asPersonId("stranger"), displayName: "Stranger" }] });
  h.seedProfile({ profileId: BOB, label: "Bob", conversations: [{ id: CONV_B, personId: asPersonId("alice-person"), displayName: "Alice", messages: [] }] });
  let n = 0;
  const registry = createActionRegistry({ newOperationId: () => asOperationId(opIds[n++] ?? `op-${String(n)}`) });
  const services: ConversationServices = { client: h, registry, ctx: h.contextFor(ALICE) };
  return { h, services };
}

function Screen({ services, initial = "" }: { readonly services: ConversationServices; readonly initial?: string }) {
  const [draft, setDraft] = useState(initial);
  const [selected, setSelected] = useState<ReturnType<typeof asConversationId> | null>(null);
  const list = useConversationList(services);
  return (
    <div>
      {list.status === "ready" ? <ConversationList conversations={list.value} selectedId={selected} onSelect={setSelected} copy={testCopy} /> : null}
      {selected ? <ConversationView services={services} conversationId={selected} copy={testCopy} footer={<Composer services={services} conversationId={selected} copy={testCopy} draft={draft} onDraftChange={setDraft} />} /> : null}
    </div>
  );
}

describe("conversation slice end to end", () => {
  it("seed -> list -> open -> send -> committed, and two profiles stay separate", async () => {
    const { h, services } = setup(["op-send-1"]);
    const { container } = render(<Screen services={services} />);
    const option = await screen.findByRole("option", { name: /Bob/ });
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(option);
    expect(await screen.findByText("hello alice")).toBeTruthy();
    const box = screen.getByRole("textbox", { name: "Message" });
    expect(box.getAttribute("spellcheck")).toBe("false");
    expect(box.getAttribute("autocomplete")).toBe("off");
    await userEvent.type(box, "hi bob");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("hi bob")).toBeTruthy();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("");
    expect(await screen.findByText("Sent")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    const ops = await h.pendingOperations(services.ctx);
    expect(ops.map((o: PendingOperationView) => o.operationId)).toEqual(["op-send-1"]);
    // Bob's profile saw nothing.
    const bobView = await h.query({ kind: "GetConversationView", ctx: h.contextFor(BOB), conversationId: CONV_B });
    expect(bobView.timeline).toHaveLength(0);
  });

  it("network timeout after send shows pending reconciliation, no rejection, one operation; restart reconstructs it", async () => {
    const { h, services } = setup(["op-t"]);
    h.injectNetworkTimeoutAfterSend(asOperationId("op-t"));
    const first = render(<Screen services={services} />);
    await userEvent.click(await screen.findByRole("option", { name: /Bob/ }));
    await userEvent.type(await screen.findByRole("textbox", { name: "Message" }), "are you there");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Confirming delivery")).toBeTruthy();
    expect(screen.queryByText(/Not sent|Rejected/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry sending" })).toBeNull();
    expect((await h.pendingOperations(services.ctx)).filter((o: PendingOperationView) => o.intentKind === "SendMessage")).toHaveLength(1);

    first.unmount();
    h.simulateRestart();
    render(<Screen services={{ ...services, ctx: h.contextFor(ALICE) }} />);
    await userEvent.click(await screen.findByRole("option", { name: /Bob/ }));
    expect(await screen.findByText("Confirming delivery")).toBeTruthy();
    h.resolveReconciliation(asOperationId("op-t"), { kind: "Committed" });
    expect(await screen.findByText("Sent")).toBeTruthy();
  });

  it("rejected send keeps the draft and shows a reason-code notice", async () => {
    const { services } = setup(["op-r"]);
    const rejecting: ConversationServices = { ...services, client: { ...services.client, dispatch: services.client.dispatch.bind(services.client), observe: (ctx, op, l) => { l({ kind: "Rejected", reason: "policy_denied" }); return () => undefined; }, query: services.client.query.bind(services.client), subscribe: services.client.subscribe.bind(services.client), pendingOperations: services.client.pendingOperations.bind(services.client) } };
    render(<Screen services={rejecting} />);
    await userEvent.click(await screen.findByRole("option", { name: /Bob/ }));
    await userEvent.type(await screen.findByRole("textbox", { name: "Message" }), "secret draft");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Rejected: policy_denied");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("secret draft");
    expect(await screen.findByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
  });

  it("empty draft cannot be sent and a dispatch failure keeps the draft", async () => {
    const { services } = setup();
    const failing: ConversationServices = { ...services, client: { ...services.client, dispatch: () => Promise.reject(new Error("boom")), observe: services.client.observe.bind(services.client), query: services.client.query.bind(services.client), subscribe: services.client.subscribe.bind(services.client), pendingOperations: services.client.pendingOperations.bind(services.client) } };
    render(<Screen services={failing} initial="keep me" />);
    await userEvent.click(await screen.findByRole("option", { name: /Bob/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Send failed");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("keep me");
  });
});

describe("ConversationList", () => {
  it("is keyboard navigable and stays under the 200-row smoke budget", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: asConversationId(`c${String(i)}`), personId: asPersonId(`p${String(i)}`), displayName: `Person ${String(i)}`, lastMessageAt: i, notices: i === 1 ? [{ code: "device_added" as const }] : [], relationship: "active" as const }));
    const picked: string[] = [];
    const t0 = performance.now();
    const { container } = render(<ConversationList conversations={rows} selectedId={null} onSelect={(id) => picked.push(id)} copy={testCopy} unread={new Map([[rows[2]?.id ?? asConversationId("x"), 3]])} />);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(screen.getAllByRole("option")).toHaveLength(200);
    screen.getByRole("listbox").focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(picked).toEqual(["c2"]);
    await userEvent.keyboard("{End}{Enter}");
    expect(picked.at(-1)).toBe("c199");
    expect(screen.getByText("3 unread")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("ConversationList row detail", () => {
  const row = (n: string, name: string) => ({ id: asConversationId(n), personId: asPersonId(`p-${n}`), displayName: name, lastMessageAt: 1, notices: [], relationship: "active" as const });
  const digest = (lastText: string | null, lastFromMe: boolean) => ({ lastText, lastFromMe, lastDelivery: null, lastSentAt: 1, incomingAt: [] });

  it("shows the latest message, who wrote it, and a draft in place of the preview", () => {
    const rows = [row("a", "Ann"), row("b", "Bob"), row("c", "Cy")];
    const digests = new Map([[rows[0]?.id ?? asConversationId("a"), digest("see you at six", false)], [rows[1]?.id ?? asConversationId("b"), digest("on my way", true)], [rows[2]?.id ?? asConversationId("c"), digest("old text", false)]]);
    const drafts = new Map([[rows[2]?.id ?? asConversationId("c"), "half  a\nthought"]]);
    render(<ConversationList conversations={rows} selectedId={null} onSelect={() => undefined} copy={testCopy} digests={digests} drafts={drafts} />);
    const text = (name: RegExp): string => screen.getByRole("option", { name }).textContent;
    expect(text(/Ann/)).toContain("see you at six");
    expect(text(/Ann/)).not.toContain("You:");
    expect(text(/Bob/)).toContain("You:");
    expect(text(/Cy/)).toContain("Draft:");
    expect(text(/Cy/)).toContain("half a thought");
    expect(text(/Cy/)).not.toContain("old text");
  });
});

describe("a message with no words", () => {
  it("is named in the chat list, never read as no messages", () => {
    const row = { id: CONV_A, personId: asPersonId("p"), displayName: "Bea", relationship: "active" as const, lastMessageAt: 1, notices: [] };
    render(<ConversationList conversations={[row]} selectedId={null} onSelect={() => undefined} copy={testCopy} digests={new Map([[CONV_A, { lastText: "", lastFromMe: false, lastDelivery: null, lastSentAt: 1, incomingAt: [] }]])} />);
    expect(screen.getByText(testCopy.reply.attachment)).toBeTruthy();
    expect(screen.queryByText(testCopy.list.noActivity)).toBeNull();
  });
});

describe("RichTextV1 hostile input", () => {
  const rt = (doc: unknown) => render(<RichText doc={doc} copy={testCopy.richText} />);
  const para = (...children: unknown[]) => ({ version: 1, blocks: [{ type: "paragraph", children }] });

  it("renders <script> text and javascript: links inertly", () => {
    const { container } = rt(para(
      { type: "text", text: "<script>alert(1)</script>" },
      { type: "link", destination: "javascript:alert(1)", children: [{ type: "text", text: "click" }] },
      { type: "link", destination: "data:text/html,x", children: [{ type: "text", text: "d" }] },
      { type: "link", destination: "https://user:pw@evil.example/", children: [{ type: "text", text: "cred" }] },
    ));
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.innerHTML).not.toMatch(/href=/);
  });

  it("shows link destinations with noopener noreferrer and no preview", () => {
    const { container } = rt(para({ type: "link", destination: "https://example.org/a?b=1", children: [{ type: "text", text: "label" }] }));
    const a = container.querySelector("a");
    expect(a?.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a?.getAttribute("href")).toBe("https://example.org/a?b=1");
    expect(container.textContent).toContain("(https://example.org/a?b=1)");
    expect(container.querySelector("img, iframe, video")).toBeNull();
  });

  it("survives 10k nesting depth, unknown nodes and garbage without throwing", () => {
    let deep: unknown = { type: "text", text: "leaf" };
    for (let i = 0; i < 10_000; i++) deep = { type: i % 2 ? "strong" : "emphasis", children: [deep] };
    expect(() => rt({ version: 1, blocks: [{ type: "paragraph", children: [deep] }] })).not.toThrow();
    const { container } = rt(para({ type: "mystery", text: "fallback text", children: [{ type: "text", text: "x" }] }, { type: "mystery" }, 42, null, { type: "list", items: "nope" }));
    expect(container.textContent).toContain("fallback text");
    expect(container.textContent).toContain("[unsupported content]");
    cleanup();
    expect(rt("not a doc").container.textContent).toBe("[unsupported content]");
    expect(rt(null).container.textContent).toBe("[unsupported content]");
  });

  it("deep input is truncated with a notice", () => {
    let deep: unknown = { type: "text", text: "leaf" };
    for (let i = 0; i < 10_000; i++) deep = { type: "strong", children: [deep] };
    const { container } = rt({ version: 1, blocks: [{ type: "paragraph", children: [deep] }] });
    expect(container.textContent).toContain("[content truncated]");
    expect(container.textContent).not.toContain("leaf");
  });

  it("renders attachments as inert placeholders and lists", () => {
    const { container } = rt({ version: 1, blocks: [{ type: "paragraph", children: [{ type: "attachment", name: "<img src=x onerror=alert(1)>" }] }, { type: "list", ordered: true, items: [[{ type: "text", text: "one" }], [{ type: "mention", label: "bob" }]] }] });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("[attachment]");
    expect(container.querySelectorAll("ol > li")).toHaveLength(2);
    expect(container.textContent).toContain("@bob");
  });
});

describe("MessageRequest", () => {
  it("Block takes one press and still sends the Core-issued confirmation (ADR-0363)", async () => {
    const { h, services } = setup(["op-ic", "op-block"]);
    const { container } = render(<MessageRequest services={services} request={{ id: "req-1", from: asPersonId("stranger"), displayName: "Stranger", verification: "unverified" as const }} copy={testCopy} onIgnore={() => undefined} />);
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    expect(screen.queryByRole("group")).toBeNull();
    await waitFor(async () => { expect((await h.pendingOperations(services.ctx)).map((o: PendingOperationView) => o.intentKind)).toEqual(["IssueConfirmation", "BlockPerson"]); });
  });

  it("Report shows beside Block only with a report form, blocks first, then offers the form with nothing filled in", async () => {
    const { h, services } = setup(["op-ic", "op-block"]);
    // The harness keeps a person record only for seeded conversations, so the sender here is one it can block.
    const req = { id: "req-1", from: asPersonId("bob-person"), displayName: "Stranger", verification: "unverified" as const };
    render(<MessageRequest services={services} request={req} copy={testCopy} onIgnore={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
    cleanup();
    const form = "https://example.org/report";
    const { container } = render(<MessageRequest services={{ ...services, reportForm: form }} request={req} copy={testCopy} onIgnore={() => undefined} />);
    await userEvent.click(screen.getByRole("button", { name: "Report" }));
    expect((await h.pendingOperations(services.ctx)).length).toBe(0);
    const group = screen.getByRole("group", { name: "Report and block this sender?" });
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(within(group).getByRole("button", { name: "Report and block" }));
    const link = await screen.findByRole<HTMLAnchorElement>("link", { name: "Open the private report form" });
    expect(link.getAttribute("href")).toBe(form);
    expect(link.rel).toContain("noopener");
    expect((await h.pendingOperations(services.ctx)).map((o: PendingOperationView) => o.intentKind)).toEqual(["IssueConfirmation", "BlockPerson"]);
  });

  it("accept dispatches AcceptIntroduction; ignore is local", async () => {
    const { h, services } = setup(["op-acc"]);
    const ignored: string[] = [];
    render(<MessageRequest services={services} request={{ id: "req-1", from: asPersonId("stranger"), displayName: "Stranger", verification: "unverified" as const }} copy={testCopy} onIgnore={(id) => ignored.push(id)} />);
    await userEvent.click(screen.getByRole("button", { name: "Ignore" }));
    expect(ignored).toEqual(["req-1"]);
    expect(await h.pendingOperations(services.ctx)).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect((await screen.findByRole("status")).textContent).toBe("Done");
  });

  it("sends nothing while Accept can still be undone, and sends once the wait is over (ADR-0360)", async () => {
    const { h, services } = setup(["op-acc", "op-ic", "op-block"]);
    const req = { id: "req-1", from: asPersonId("stranger"), displayName: "Stranger", verification: "unverified" as const };
    const sent = async () => (await h.pendingOperations(services.ctx)).map((o: PendingOperationView) => o.intentKind);
    const card = () => <MessageRequest services={services} request={req} copy={testCopy} onIgnore={() => undefined} holdMs={1500} />;
    const { container } = render(card());
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(document.activeElement).toBe(undo);
    expect(screen.getByRole("status").textContent).toBe("Added");
    expect(await axeViolations(container)).toEqual([]);
    await userEvent.click(undo);
    await new Promise((r) => setTimeout(r, 1700));
    expect(await sent()).toEqual([]);
    // Moving around keeps the choice and its clock: the card comes back still waiting, then it is sent.
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    cleanup();
    render(card());
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    await waitFor(async () => { expect(await sent()).toEqual(["AcceptIntroduction"]); }, { timeout: 4000 });
  });

  it("blocks at once, without a wait, and tells the host so it can offer the way back (ADR-0362)", async () => {
    const { h, services } = setup(["op-ic", "op-block"]);
    const told: [string, boolean][] = [];
    render(<MessageRequest services={services} request={{ id: "req-1", from: asPersonId("stranger"), displayName: "Stranger", verification: "unverified" as const }} copy={testCopy} onIgnore={() => undefined} onBlocking={(id, reported) => told.push([id, reported])} holdMs={60_000} />);
    await userEvent.click(screen.getByRole("button", { name: "Block" }));
    expect(told).toEqual([["req-1", false]]);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await waitFor(async () => { expect((await h.pendingOperations(services.ctx)).map((o: PendingOperationView) => o.intentKind)).toEqual(["IssueConfirmation", "BlockPerson"]); });
  });

  it("sends at once when OM is left, and finishes at the next open what never went (ADR-0361)", async () => {
    const { h, services } = setup(["op-acc", "op-acc-2"]);
    const req = { id: "req-1", from: asPersonId("stranger"), displayName: "Stranger", verification: "unverified" as const };
    const sent = async () => (await h.pendingOperations(services.ctx)).map((o: PendingOperationView) => o.intentKind);
    let kept: string | null = null;
    const store = { read: () => kept, write: (v: string) => { kept = v; } };
    render(<MessageRequest services={services} request={req} copy={testCopy} onIgnore={() => undefined} holdMs={60_000} holdStore={store} />);
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(kept).toContain("req-1");
    expect(document.querySelector(".om-undo__fill")).not.toBeNull();
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(async () => { expect(await sent()).toEqual(["AcceptIntroduction"]); });
    await waitFor(() => { expect(kept).toBe("[]"); });
    cleanup();
    // OM was closed before this one went out: nothing of it is left but what was kept.
    const second = setup(["op-later"]);
    kept = JSON.stringify([{ id: "req-1", choice: "accept", dueAt: Date.now() - 1 }]);
    resumeHeld(second.services, [req], 60_000, store);
    await waitFor(async () => { expect((await second.h.pendingOperations(second.services.ctx)).map((o: PendingOperationView) => o.intentKind)).toEqual(["AcceptIntroduction"]); });
  });
});

describe("security notices", () => {
  it("renders notices on the reserved banner by machine code", async () => {
    const { services } = setup();
    const noticing: ConversationServices = { ...services, client: { ...services.client, query: (async (q: Parameters<CoreClient["query"]>[0]) => {
      const r = await services.client.query(q);
      return q.kind === "GetConversationView" ? { ...(r as object), summary: { ...(r as { summary: object }).summary, notices: [{ code: "safety_number_changed" }] } } : r;
    }) as CoreClient["query"] } };
    const { container } = render(<ConversationView services={noticing} conversationId={CONV_A} copy={testCopy} />);
    expect(await screen.findByText("Notice: safety_number_changed")).toBeTruthy();
    expect(container.querySelector("[data-reason-code='safety_number_changed']")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("first contact states (ADR-0181)", () => {
  it("a pending request is marked Unverified: the name is the requester's own", async () => {
    const { services } = setup();
    const [req] = await services.client.query({ kind: "GetIntroductions", ctx: services.ctx });
    expect(req?.verification).toBe("unverified");
    const { container } = render(<MessageRequest services={services} request={req ?? { id: "x", from: asPersonId("x"), displayName: "x", verification: "unverified" }} copy={testCopy} onIgnore={() => undefined} />);
    expect(container.querySelector("[data-verification='unverified']")?.textContent).toBe("Unverified");
    cleanup();
    render(<MessageRequest services={services} request={{ id: "r", from: asPersonId("s"), displayName: "Known", verification: "bound" }} copy={testCopy} onIgnore={() => undefined} />);
    expect(document.querySelector("[data-verification]")).toBeNull();
  });

  it("a relationship that is not active shows its status; an active one shows none", async () => {
    const { services } = setup();
    const withState = (relationship: "accepted_unbound" | "active"): ConversationServices => ({ ...services, client: { ...services.client, query: (async (q: Parameters<CoreClient["query"]>[0]) => {
      const r = await services.client.query(q);
      return q.kind === "GetConversationView" ? { ...(r as object), summary: { ...(r as { summary: object }).summary, relationship } } : r;
    }) as CoreClient["query"] } });
    const { container } = render(<ConversationView services={withState("accepted_unbound")} conversationId={CONV_A} copy={testCopy} />);
    expect((await screen.findByRole("status")).textContent).toBe("Not verified yet");
    expect(container.querySelector("[data-relationship='accepted_unbound']")).toBeTruthy();
    expect(await axeViolations(container)).toEqual([]);
    cleanup();
    render(<ConversationView services={withState("active")} conversationId={CONV_A} copy={testCopy} />);
    await screen.findByText("hello alice");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a contact who closed their profile is said to have done so, above a chat that stays readable", async () => {
    const { services } = setup();
    const closed: ConversationServices = { ...services, client: { ...services.client, query: (async (q: Parameters<CoreClient["query"]>[0]) => {
      const r = await services.client.query(q);
      return q.kind === "GetConversationView" ? { ...(r as object), summary: { ...(r as { summary: object }).summary, closed: true } } : r;
    }) as CoreClient["query"] } };
    render(<ConversationView services={closed} conversationId={CONV_A} copy={testCopy} />);
    expect((await screen.findByRole("status")).textContent).toMatch(/closed this profile/);
    expect(screen.getByText("hello alice")).toBeTruthy();
  });

  it("the stranger-pressure notice is one aggregated line, shown only while requests are being dropped", async () => {
    const quiet = setup();
    const { container } = render(<StrangerPressure services={quiet.services} copy={testCopy.pressure} />);
    await Promise.resolve();
    expect(container.textContent).toBe("");
    cleanup();
    const h = createHarness({ env: {}, clock: () => 1000 });
    h.seedProfile({ profileId: ALICE, label: "Alice", introductionLoad: { throttled: true, dropped: 41 } });
    const registry = createActionRegistry();
    const services: ConversationServices = { client: h, registry, ctx: h.contextFor(ALICE) };
    const view = render(<StrangerPressure services={services} copy={testCopy.pressure} />);
    expect((await screen.findByRole("status")).textContent).toBe("Many requests from strangers");
    expect(view.container.querySelectorAll("[role='status']")).toHaveLength(1);
    expect(await axeViolations(view.container)).toEqual([]);
  });

  it("a search hit opens at the exact message and marks it; an unknown message id is ignored", async () => {
    const { services } = setup();
    const view = await services.client.query({ kind: "GetConversationView", ctx: services.ctx, conversationId: CONV_A });
    const first = view.timeline[0];
    if (first === undefined) throw new Error("the fixture conversation has no message");
    const target = first.messageId;
    const { container, rerender } = render(<ConversationView services={services} conversationId={CONV_A} copy={testCopy} focusMessageId={target} />);
    await screen.findByText("hello alice");
    await waitFor(() => { expect(container.querySelector(`#om-msg-${target}`)?.getAttribute("data-found")).toBe("true"); });
    rerender(<ConversationView services={services} conversationId={CONV_A} copy={testCopy} focusMessageId={"nope" as typeof target} />);
    await waitFor(() => { expect(container.querySelector("[data-found]")).toBeNull(); });
  });
});
