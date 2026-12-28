// What the person's agent can ask for, decided here against what Core says it was given (ADR-0421). Every request is
// checked afresh: access that was taken away, or a chat whose contact has not been told yet, gives nothing.
import type { AgentAccess, AgentsView, ConversationId, ConversationSummary, ConversationView } from "@om/platform-api";
import type { AgentAnswer, AgentRequest } from "./link";

const DEFAULT_MESSAGES = 50;
const MAX_MESSAGES = 200;
const MAX_TEXT = 8000;
const LEVEL: Readonly<Record<AgentAccess, number>> = { read: 1, draft: 2, ask: 3, send: 4 };

export type AgentLogKind = "list" | "read" | "draft" | "sent" | "sent_alone" | "refused";
export interface AgentLogEntry { readonly at: number; readonly kind: AgentLogKind; readonly conversationId?: string }

export interface AgentPorts {
  readonly agents: () => Promise<AgentsView>;
  readonly conversations: () => Promise<readonly ConversationSummary[]>;
  readonly conversation: (id: ConversationId) => Promise<ConversationView>;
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

export async function answerAgent(ports: AgentPorts, request: AgentRequest): Promise<AgentAnswer> {
  const given = async (): Promise<ReadonlyMap<string, AgentAccess>> =>
    new Map(((await ports.agents()).mine?.chats ?? []).filter((c) => c.ready).map((c) => [c.conversationId as string, c.access]));
  const chats = await given();

  if (request.tool === "list_chats") {
    const list = await ports.conversations();
    ports.log({ at: ports.now(), kind: "list" });
    return { result: list.filter((c) => chats.has(c.id)).map((c) => ({ chat: c.id, name: nameOf(c), may: chats.get(c.id) })) };
  }

  const chat = request.args["chat"];
  if (typeof chat !== "string") return { error: "Say which chat, using an id from list_chats." };
  const access = chats.get(chat);
  if (access === undefined) return { error: "You were not given this chat." };
  const id = chat as ConversationId;

  if (request.tool === "read_chat") {
    const asked = request.args["limit"];
    const limit = typeof asked === "number" && Number.isInteger(asked) ? Math.min(Math.max(asked, 1), MAX_MESSAGES) : DEFAULT_MESSAGES;
    const view = await ports.conversation(id);
    // Messages that are meant to go away stay out: view once, and anything with a disappearing timer.
    const messages = view.timeline
      .filter((m) => m.viewOnce === undefined && m.expiresAt === undefined && (m.retention === undefined || m.retention === "ordinary"))
      .slice(-limit)
      .map((m) => ({
        from: m.direction === "incoming" ? "them" : "you",
        at: new Date(m.sentAt).toISOString(),
        text: m.text,
        ...(m.byAgent === true ? { by_agent: true } : {}),
        ...(m.attachments === undefined || m.attachments.length === 0 ? {} : { files: m.attachments.length }),
      }));
    ports.log({ at: ports.now(), kind: "read", conversationId: chat });
    return { result: { name: nameOf(view.summary), messages } };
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
  const summary = (await ports.conversations()).find((c) => c.id === chat);
  if (summary === undefined) return { error: "You were not given this chat." };
  const yes = await ports.approve(id, nameOf(summary), text);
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
