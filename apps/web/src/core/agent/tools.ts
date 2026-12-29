// What the person's agent can ask for, decided here against what Core says it was given (ADR-0421). Every request is
// checked afresh: access that was taken away, or a chat whose contact has not been told yet, gives nothing.
import type { AgentAccess, AgentsView, ConversationId, ConversationSummary, ConversationView, GroupMessageView } from "@om/platform-api";
import type { AgentAnswer, AgentRequest } from "./link";

const DEFAULT_MESSAGES = 50;
const MAX_MESSAGES = 200;
const MAX_TEXT = 8000;
const LEVEL: Readonly<Record<AgentAccess, number>> = { read: 1, draft: 2, ask: 3, send: 4 };

export type AgentLogKind = "list" | "read" | "draft" | "sent" | "sent_alone" | "refused";
export interface AgentLogEntry { readonly at: number; readonly kind: AgentLogKind; readonly conversationId?: string }

export interface AgentRoom { readonly id: ConversationId; readonly name: string }
export interface AgentRoomTimeline { readonly messages: readonly GroupMessageView[]; readonly nameOf: (account: string) => string }

export interface AgentPorts {
  readonly agents: () => Promise<AgentsView>;
  readonly conversations: () => Promise<readonly ConversationSummary[]>;
  readonly conversation: (id: ConversationId) => Promise<ConversationView>;
  readonly rooms: () => Promise<readonly AgentRoom[]>;
  readonly roomTimeline: (id: ConversationId) => Promise<AgentRoomTimeline>;
  readonly draftOf: (id: ConversationId) => string;
  readonly setDraft: (id: ConversationId, text: string) => void;
  /** Shows the person the exact text and waits for yes or no. */
  readonly approve: (id: ConversationId, name: string, text: string) => Promise<boolean>;
  /** Sends as the person; false when Core refused it. */
  readonly send: (id: ConversationId, text: string) => Promise<boolean>;
  /** Sends as the agent itself; the reason when Core refused it. */
  readonly sendAlone: (id: ConversationId, text: string) => Promise<"sent" | "too_many" | "refused">;
  readonly log: (entry: AgentLogEntry) => void;
  readonly now: () => number;
}

const nameOf = (c: ConversationSummary): string => c.nickname ?? c.displayName;

/** Every chat there is, one-to-one and group, by id and name. */
async function everyChat(ports: AgentPorts): Promise<readonly { readonly id: ConversationId; readonly name: string; readonly group: boolean }[]> {
  const direct = (await ports.conversations()).map((c) => ({ id: c.id, name: nameOf(c), group: false }));
  const rooms = (await ports.rooms()).map((r) => ({ ...r, group: true }));
  return [...direct, ...rooms];
}

interface Line { readonly from: string; readonly at: string; readonly text: string; readonly by_agent?: true; readonly files?: number }
const line = (from: string, at: number, text: string, byAgent: boolean, files: number): Line =>
  ({ from, at: new Date(at).toISOString(), text, ...(byAgent ? { by_agent: true as const } : {}), ...(files === 0 ? {} : { files }) });

/**
 * The newest messages of a chat. Messages that are meant to go away stay out: view once, and anything with a disappearing timer.
 * So does history read from a backup file: nobody verified who wrote it, and an agent was not given it (ADR-0438).
 */
async function readLines(ports: AgentPorts, id: ConversationId, group: boolean, limit: number): Promise<readonly Line[]> {
  if (group) {
    const room = await ports.roomTimeline(id);
    return room.messages
      .filter((m) => m.viewOnce === undefined && m.expiresAt === undefined && m.redacted !== true && m.notSent !== true)
      .slice(-limit)
      .map((m) => line(m.outgoing ? "you" : room.nameOf(m.senderAccount), m.atMs, m.text, m.agent === 1, m.attachments?.length ?? 0));
  }
  const view = await ports.conversation(id);
  return view.timeline
    .filter((m) => m.fromBackup !== true && m.viewOnce === undefined && m.expiresAt === undefined && (m.retention === undefined || m.retention === "ordinary"))
    .slice(-limit)
    .map((m) => line(m.direction === "incoming" ? "them" : "you", m.sentAt, m.text, m.byAgent === true, m.attachments?.length ?? 0));
}

export async function answerAgent(ports: AgentPorts, request: AgentRequest): Promise<AgentAnswer> {
  const given = async (): Promise<ReadonlyMap<string, AgentAccess>> =>
    new Map(((await ports.agents()).mine?.chats ?? []).filter((c) => c.ready).map((c) => [c.conversationId as string, c.access]));
  const chats = await given();

  if (request.tool === "list_chats") {
    const list = await everyChat(ports);
    ports.log({ at: ports.now(), kind: "list" });
    return { result: list.filter((c) => chats.has(c.id)).map((c) => ({ chat: c.id, name: c.name, may: chats.get(c.id), ...(c.group ? { group: true } : {}) })) };
  }

  const chat = request.args["chat"];
  if (typeof chat !== "string") return { error: "Say which chat, using an id from list_chats." };
  const access = chats.get(chat);
  if (access === undefined) return { error: "You were not given this chat." };
  const id = chat as ConversationId;

  if (request.tool === "read_chat") {
    const asked = request.args["limit"];
    const limit = typeof asked === "number" && Number.isInteger(asked) ? Math.min(Math.max(asked, 1), MAX_MESSAGES) : DEFAULT_MESSAGES;
    const found = (await everyChat(ports)).find((c) => c.id === id);
    if (found === undefined) return { error: "You were not given this chat." };
    const messages = await readLines(ports, id, found.group, limit);
    ports.log({ at: ports.now(), kind: "read", conversationId: chat });
    return { result: { name: found.name, messages } };
  }

  const text = request.args["text"];
  if (request.tool !== "write_draft" && request.tool !== "send_message") return { error: "unknown tool" };
  if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TEXT) return { error: `Give the text, at most ${String(MAX_TEXT)} characters.` };

  if (request.tool === "write_draft") {
    if (LEVEL[access] < LEVEL.draft) return { error: "You may only read this chat." };
    if (ports.draftOf(id).trim() !== "") return { error: "The message box already has words. OM does not replace them." };
    ports.setDraft(id, text);
    ports.log({ at: ports.now(), kind: "draft", conversationId: chat });
    return { result: { written: true } };
  }

  if (LEVEL[access] < LEVEL.ask) return { error: "You may not send in this chat." };
  if (access === "send") {
    const outcome = await ports.sendAlone(id, text);
    if (outcome === "too_many") return { error: "You have sent too many messages this hour." };
    if (outcome === "refused") return { error: "OM could not send it." };
    ports.log({ at: ports.now(), kind: "sent_alone", conversationId: chat });
    return { result: { sent: true } };
  }
  const found = (await everyChat(ports)).find((c) => c.id === id);
  if (found === undefined) return { error: "You were not given this chat." };
  const yes = await ports.approve(id, found.name, text);
  if (!yes) {
    ports.log({ at: ports.now(), kind: "refused", conversationId: chat });
    return { error: "The person did not approve it." };
  }
  // Access may have been taken away while the question was on screen.
  if ((await given()).get(chat) !== "ask") return { error: "You may not send in this chat." };
  if (!(await ports.send(id, text))) return { error: "OM could not send it." };
  ports.log({ at: ports.now(), kind: "sent", conversationId: chat });
  return { result: { sent: true } };
}
