// What this device keeps for its agent connection: the connect code and what the agent did. Sealed with the identity's
// other private state (draftStore); never synced, backed up or sent.
import { isConnectCode } from "./link";
import type { AgentLogEntry, AgentLogKind } from "./tools";

export const MAX_AGENT_LOG = 100;
export interface AgentRecord { readonly code: string | null; readonly log: readonly AgentLogEntry[] }
export const EMPTY_AGENT_RECORD: AgentRecord = { code: null, log: [] };

const KINDS: ReadonlySet<unknown> = new Set<AgentLogKind>(["list", "read", "draft", "sent", "sent_alone", "refused"]);

export function readAgentRecord(raw: unknown): AgentRecord {
  if (typeof raw !== "object" || raw === null) return EMPTY_AGENT_RECORD;
  const { code, log } = raw as { readonly code?: unknown; readonly log?: unknown };
  const entries = Array.isArray(log) ? log.filter((e: unknown): e is AgentLogEntry => {
    const x = e as Partial<AgentLogEntry> | null;
    return typeof x === "object" && x !== null && typeof x.at === "number" && KINDS.has(x.kind) && (x.conversationId === undefined || typeof x.conversationId === "string");
  }) : [];
  return { code: typeof code === "string" && isConnectCode(code) ? code : null, log: entries.slice(-MAX_AGENT_LOG) };
}
