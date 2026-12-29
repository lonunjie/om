// @vitest-environment node
// The app's side of the agent link against the real program (apps/agent), and what each request is allowed.
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAccess, AgentsView, ConversationId, ConversationSummary, ConversationView, GroupMessageView } from "@om/platform-api";
import { isConnectCode, startAgentLink, type LinkState } from "./link";
import { readAgentRecord } from "./record";
import { answerAgent, type AgentLogEntry, type AgentPorts } from "./tools";

interface Bridge {
  readonly listen: (port: number) => Promise<number>;
  readonly close: () => Promise<void>;
  readonly call: (tool: string, args?: Record<string, unknown>) => Promise<{ readonly result?: unknown; readonly error?: string }>;
}
const bridgeModule = fileURLToPath(new URL("../../../../agent/src/bridge.mjs", import.meta.url));

const APP = "https://omchat.app";
const fromApp: typeof fetch = (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), Origin: APP } });

const carol = { id: "c1", displayName: "Carol", relationship: "active" } as unknown as ConversationSummary;
const timeline = [
  { direction: "incoming", messageId: "m1", text: "Lunch on Friday?", sentAt: 1_000 },
  { direction: "incoming", messageId: "m2", text: "secret", sentAt: 2_000, viewOnce: {} },
  { direction: "incoming", messageId: "m3", text: "gone soon", sentAt: 3_000, expiresAt: 9_000 },
  { direction: "outgoing", messageId: "m4", text: "Yes", sentAt: 4_000, retention: "ordinary" },
  // Read from a backup file (ADR-0438): never an agent's to read.
  { direction: "incoming", messageId: "restored:m0", text: "from the file", sentAt: 500, readOnly: true, fromBackup: true },
];

function ports(access: AgentAccess | null, options: { ready?: boolean; yes?: boolean; draft?: string; alone?: "sent" | "too_many" } = {}) {
  const log: AgentLogEntry[] = [];
  const sent: string[] = [];
  const alone: string[] = [];
  const asked: string[] = [];
  let draft = options.draft ?? "";
  const view: AgentsView = { canConnect: true, others: [], mine: { name: "Helper", connectedAt: 0, expiresAt: 1, marked: true, all: false, chats: access === null ? [] : [{ conversationId: "c1" as ConversationId, access, ready: options.ready ?? true }] } };
  const p: AgentPorts = {
    agents: () => Promise.resolve(view),
    conversations: () => Promise.resolve([carol, { ...carol, id: "c2" as ConversationId, displayName: "Dave" }]),
    conversation: () => Promise.resolve({ summary: carol, timeline } as unknown as ConversationView),
    rooms: () => Promise.resolve([]),
    roomTimeline: () => Promise.reject(new Error("no groups here")),
    draftOf: () => draft,
    setDraft: (_id, text) => { draft = text; },
    approve: (_id, name, text) => { asked.push(`${name}: ${text}`); return Promise.resolve(options.yes ?? false); },
    send: (_id, text) => { sent.push(text); return Promise.resolve(true); },
    sendAlone: (_id, text) => { const outcome = options.alone ?? "sent"; if (outcome === "sent") alone.push(text); return Promise.resolve(outcome); },
    log: (e) => { log.push(e); },
    now: () => 5,
  };
  return { p, log, sent, alone, asked, draft: () => draft };
}

describe("what the agent is allowed", () => {
  it("lists only chats it was given and the contact was told about", async () => {
    expect(await answerAgent(ports("read").p, { tool: "list_chats", args: {} })).toEqual({ result: [{ chat: "c1", name: "Carol", may: "read" }] });
    expect(await answerAgent(ports("read", { ready: false }).p, { tool: "list_chats", args: {} })).toEqual({ result: [] });
    expect(await answerAgent(ports("read", { ready: false }).p, { tool: "read_chat", args: { chat: "c1" } })).toEqual({ error: "You were not given this chat." });
    expect(await answerAgent(ports("read").p, { tool: "read_chat", args: { chat: "c2" } })).toEqual({ error: "You were not given this chat." });
  });

  it("reads without view-once, disappearing and restored messages, and notes it", async () => {
    const x = ports("read");
    const answer = await answerAgent(x.p, { tool: "read_chat", args: { chat: "c1" } });
    expect(answer).toEqual({ result: { name: "Carol", messages: [{ from: "them", at: "1970-01-01T00:00:01.000Z", text: "Lunch on Friday?" }, { from: "you", at: "1970-01-01T00:00:04.000Z", text: "Yes" }] } });
    expect(x.log).toEqual([{ at: 5, kind: "read", conversationId: "c1" }]);
  });

  it("keeps each level to itself and never replaces typed words", async () => {
    expect(await answerAgent(ports("read").p, { tool: "write_draft", args: { chat: "c1", text: "hi" } })).toEqual({ error: "You may only read this chat." });
    expect(await answerAgent(ports("draft").p, { tool: "send_message", args: { chat: "c1", text: "hi" } })).toEqual({ error: "You may not send in this chat." });
    const typed = ports("draft", { draft: "half a thought" });
    expect(await answerAgent(typed.p, { tool: "write_draft", args: { chat: "c1", text: "hi" } })).toHaveProperty("error");
    expect(typed.draft()).toBe("half a thought");
    const empty = ports("draft");
    expect(await answerAgent(empty.p, { tool: "write_draft", args: { chat: "c1", text: "hi" } })).toEqual({ result: { written: true } });
    expect(empty.draft()).toBe("hi");
  });

  it("sends only after the person says yes to the exact text", async () => {
    const no = ports("ask");
    expect(await answerAgent(no.p, { tool: "send_message", args: { chat: "c1", text: "See you" } })).toEqual({ error: "The person did not approve it." });
    expect([no.asked, no.sent]).toEqual([["Carol: See you"], []]);
    const yes = ports("ask", { yes: true });
    expect(await answerAgent(yes.p, { tool: "send_message", args: { chat: "c1", text: "See you" } })).toEqual({ result: { sent: true } });
    expect(yes.sent).toEqual(["See you"]);
  });

  it("sends as itself without asking only where it may send on its own", async () => {
    const x = ports("send");
    expect(await answerAgent(x.p, { tool: "send_message", args: { chat: "c1", text: "On my way" } })).toEqual({ result: { sent: true } });
    expect([x.asked, x.sent, x.alone]).toEqual([[], [], ["On my way"]]);
    expect(x.log).toEqual([{ at: 5, kind: "sent_alone", conversationId: "c1" }]);
    const full = ports("send", { alone: "too_many" });
    expect(await answerAgent(full.p, { tool: "send_message", args: { chat: "c1", text: "again" } })).toEqual({ error: "You have sent too many messages this hour." });
    expect(full.log).toEqual([]);
  });
});

describe("groups", () => {
  it("lists a group it was given and reads who said what, without what is meant to go away", async () => {
    const x = ports("read");
    const messages = [
      { senderAccount: "d", atMs: 1_000, text: "Dinner?", outgoing: false },
      { senderAccount: "d", atMs: 2_000, text: "gone soon", outgoing: false, expiresAt: 9_000 },
      { senderAccount: "d", atMs: 3_000, text: "removed", outgoing: false, redacted: true },
      { senderAccount: "me", atMs: 4_000, text: "Sure", outgoing: true, agent: 1 },
    ] as unknown as GroupMessageView[];
    const p: AgentPorts = {
      ...x.p,
      conversations: () => Promise.resolve([]),
      rooms: () => Promise.resolve([{ id: "c1" as ConversationId, name: "Family" }]),
      roomTimeline: () => Promise.resolve({ messages, nameOf: () => "Dana" }),
    };
    expect(await answerAgent(p, { tool: "list_chats", args: {} })).toEqual({ result: [{ chat: "c1", name: "Family", may: "read", group: true }] });
    expect(await answerAgent(p, { tool: "read_chat", args: { chat: "c1" } })).toEqual({ result: { name: "Family", messages: [{ from: "Dana", at: "1970-01-01T00:00:01.000Z", text: "Dinner?" }, { from: "you", at: "1970-01-01T00:00:04.000Z", text: "Sure", by_agent: true }] } });
  });
});

describe("the link to the program", () => {
  const stops: (() => unknown)[] = [];
  afterEach(async () => { for (const stop of stops.splice(0)) await stop(); });

  async function setUp(code: (secret: string) => string) {
    const secret = randomBytes(32);
    const { createBridge } = (await import(/* @vite-ignore */ bridgeModule)) as { createBridge: (o: { secret: Buffer; apiKey: string; pollMs: number }) => Bridge };
    const bridge = createBridge({ secret, apiKey: "k", pollMs: 200 });
    const port = await bridge.listen(0);
    stops.push(() => bridge.close());
    const states: LinkState[] = [];
    const x = ports("read");
    const stop = startAgentLink({ code: code(secret.toString("base64url")), handle: (r) => answerAgent(x.p, r), onState: (s) => { states.push(s); }, fetch: fromApp, base: `http://127.0.0.1:${String(port)}`, retryMs: 50 });
    stops.unshift(stop);
    const until = async (s: LinkState): Promise<void> => { for (let i = 0; i < 200 && !states.includes(s); i++) await new Promise((r) => setTimeout(r, 10)); expect(states).toContain(s); };
    return { bridge, until };
  }

  it("answers the program's requests once both sides have proved the code", async () => {
    const { bridge, until } = await setUp((secret) => secret);
    await until("connected");
    expect(await bridge.call("list_chats")).toEqual({ result: [{ chat: "c1", name: "Carol", may: "read" }] });
    // Past one long poll, it is still there.
    await new Promise((r) => setTimeout(r, 450));
    expect(await bridge.call("read_chat", { chat: "c2" })).toEqual({ error: "You were not given this chat." });
  });

  it("gives a program with another code nothing", async () => {
    const { bridge, until } = await setUp(() => randomBytes(32).toString("base64url"));
    await until("wrong_code");
    expect((await bridge.call("list_chats")).error).toMatch(/not connected/);
  });
});

describe("the connect code and the record", () => {
  it("takes only a 32-byte code and drops anything else kept", () => {
    expect(isConnectCode(randomBytes(32).toString("base64url"))).toBe(true);
    expect(isConnectCode("short")).toBe(false);
    expect(readAgentRecord({ code: "nope", log: [{ at: 1, kind: "read" }, { at: "x", kind: "read" }, { at: 2, kind: "other" }] })).toEqual({ code: null, log: [{ at: 1, kind: "read" }] });
    expect(readAgentRecord(null)).toEqual({ code: null, log: [] });
  });
});
