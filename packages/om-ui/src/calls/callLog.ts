// This device's call history (ADR-0432): answered, outgoing and missed calls. Core shows the current call and its missed-call
// notices; this keeps what was seen of them. It is presentation state: device-local, never sent, synced or backed up.
import type { CallNotice, CallReason, CallView, ConversationId } from "@om/platform-api";

export interface CallEntry {
  /** The call session id, or a group call's call id. */
  readonly id: string;
  readonly conversationId: ConversationId;
  /** Absent for a missed call this device only has Core's notice of: a notice does not say voice or video. */
  readonly video?: boolean;
  readonly outgoing: boolean;
  readonly group?: true;
  readonly at: number;
  readonly answeredAt?: number;
  readonly endedAt?: number;
  readonly reason?: CallReason;
  /** Several unanswered calls in one notice. */
  readonly several?: true;
}

export interface CallLog {
  /** Newest first. */
  readonly entries: readonly CallEntry[];
  /** When the history was last cleared: older notices are not taken in again. */
  readonly clearedAt: number;
  /** When each chat was last cleared: its earlier calls leave the chat, and stay under Calls. */
  readonly clearedChats: Readonly<Record<string, number>>;
}

export const EMPTY_CALL_LOG: CallLog = { entries: [], clearedAt: 0, clearedChats: {} };
export const MAX_CALL_LOG = 500;

const REASONS: ReadonlySet<unknown> = new Set<CallReason>(["busy", "declined", "answered_elsewhere", "timeout", "failed", "hangup", "canceled"]);
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is string => typeof v === "string" && v !== "" && v.length <= 256;

/** A stored history, checked on the way in: anything malformed is dropped. */
export function readCallLog(raw: unknown): CallLog {
  if (typeof raw !== "object" || raw === null) return EMPTY_CALL_LOG;
  const { entries, clearedAt, clearedChats } = raw as Record<string, unknown>;
  const out: CallEntry[] = [];
  for (const x of Array.isArray(entries) ? (entries as readonly unknown[]) : []) {
    if (out.length >= MAX_CALL_LOG) break;
    if (typeof x !== "object" || x === null) continue;
    const r = x as Record<string, unknown>;
    if (!isId(r["id"]) || !isId(r["conversationId"]) || typeof r["outgoing"] !== "boolean" || !isTime(r["at"])) continue;
    out.push({
      id: r["id"], conversationId: r["conversationId"] as ConversationId, outgoing: r["outgoing"], at: r["at"],
      ...(typeof r["video"] === "boolean" ? { video: r["video"] } : {}),
      ...(r["group"] === true ? { group: true as const } : {}),
      ...(isTime(r["answeredAt"]) ? { answeredAt: r["answeredAt"] } : {}),
      ...(isTime(r["endedAt"]) ? { endedAt: r["endedAt"] } : {}),
      ...(REASONS.has(r["reason"]) ? { reason: r["reason"] as CallReason } : {}),
      ...(r["several"] === true ? { several: true as const } : {}),
    });
  }
  const chats: Record<string, number> = {};
  if (typeof clearedChats === "object" && clearedChats !== null) {
    for (const [id, at] of Object.entries(clearedChats as Record<string, unknown>)) if (isId(id) && isTime(at)) chats[id] = at;
  }
  return { entries: out, clearedAt: isTime(clearedAt) ? clearedAt : 0, clearedChats: chats };
}

function withEntry(log: CallLog, entry: CallEntry): CallLog {
  const at = log.entries.findIndex((e) => e.id === entry.id);
  if (at >= 0) {
    if (JSON.stringify(log.entries[at]) === JSON.stringify(entry)) return log;
    return { ...log, entries: log.entries.map((e, i) => (i === at ? entry : e)) };
  }
  const oldest = log.entries[log.entries.length - 1];
  if (log.entries.length >= MAX_CALL_LOG && oldest !== undefined && entry.at <= oldest.at) return log;
  return { ...log, entries: [entry, ...log.entries].sort((a, b) => b.at - a.at).slice(0, MAX_CALL_LOG) };
}

const over = (view: CallView): boolean => view.state === "ended" || view.state === "failed";

/**
 * A one-to-one call as Core shows it now. `watched`: this app run saw the call before it was over, so "now" is when it ended.
 * A call first seen already over is not added (its time is unknown); a missed one comes with Core's notice.
 */
export function noteCall(log: CallLog, view: CallView, now: number, watched: boolean): CallLog {
  const old = log.entries.find((e) => e.id === view.callSessionId);
  if (old === undefined && over(view)) return log;
  if (old?.reason !== undefined) return log;
  const answeredAt = old?.answeredAt ?? (view.state === "active" || view.state === "reconnecting" ? now : undefined);
  return withEntry(log, {
    id: view.callSessionId, conversationId: view.conversationId, video: view.media === "video", outgoing: view.outgoing, at: old?.at ?? now,
    ...(answeredAt === undefined ? {} : { answeredAt }),
    ...(over(view) ? { reason: view.reason ?? "hangup", ...(watched ? { endedAt: now } : {}) } : {}),
  });
}

/** Core's missed-call notices not in the history yet. */
export function noteMissed(log: CallLog, notices: readonly CallNotice[]): CallLog {
  let next = log;
  for (const n of notices) {
    if (n.atMs <= log.clearedAt || next.entries.some((e) => e.id === n.callSessionId)) continue;
    next = withEntry(next, { id: n.callSessionId, conversationId: n.conversationId, outgoing: false, at: n.atMs, reason: n.reason, ...(n.folded ? { several: true as const } : {}) });
  }
  return next;
}

/** A group call this device joined, and then left. */
export function noteGroupJoined(log: CallLog, callId: string, conversationId: ConversationId, video: boolean, now: number): CallLog {
  const old = log.entries.find((e) => e.id === callId);
  // Joined again: the same call stays one row.
  return withEntry(log, { id: callId, conversationId, video, outgoing: false, group: true, at: old?.at ?? now, answeredAt: old?.answeredAt ?? now });
}

export function noteGroupLeft(log: CallLog, callId: string, now: number): CallLog {
  const old = log.entries.find((e) => e.id === callId);
  return old === undefined || old.endedAt !== undefined ? log : withEntry(log, { ...old, endedAt: now });
}

export const clearCalls = (log: CallLog, now: number): CallLog => ({ entries: [], clearedAt: now, clearedChats: log.clearedChats });
export const clearChatCalls = (log: CallLog, conversationId: ConversationId, now: number): CallLog =>
  ({ ...log, clearedChats: { ...log.clearedChats, [conversationId]: now } });

/** The one-to-one calls shown inside a chat, oldest first. */
export function callsInChat(log: CallLog, conversationId: ConversationId): readonly CallEntry[] {
  const since = log.clearedChats[conversationId] ?? 0;
  return log.entries.filter((e) => e.group !== true && e.conversationId === conversationId && e.at > since).reverse();
}

export type CallOutcome = "outgoing" | "incoming" | "missed" | "noAnswer" | "declined" | "busy" | "canceled" | "elsewhere" | "failed";

export function outcomeOf(entry: CallEntry): CallOutcome {
  const { outgoing, answeredAt, reason } = entry;
  if (answeredAt !== undefined || reason === undefined) return outgoing ? "outgoing" : "incoming";
  if (reason === "answered_elsewhere") return "elsewhere";
  if (reason === "failed") return "failed";
  if (reason === "declined") return "declined";
  if (!outgoing) return "missed";
  if (reason === "busy") return "busy";
  return reason === "canceled" ? "canceled" : "noAnswer";
}

/** How long an answered call lasted, as 3:05 or 1:02:09. */
export function callDuration(entry: CallEntry): string | undefined {
  if (entry.answeredAt === undefined || entry.endedAt === undefined) return undefined;
  const s = Math.max(0, Math.round((entry.endedAt - entry.answeredAt) / 1000));
  const two = (n: number): string => String(n).padStart(2, "0");
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  return hours > 0 ? `${String(hours)}:${two(minutes)}:${two(s % 60)}` : `${String(minutes)}:${two(s % 60)}`;
}

export interface CallLogCopy {
  readonly outcome: Readonly<Record<CallOutcome, string>>;
  readonly missedSeveral: string;
  readonly time: (ms: number) => string;
}

/** "Outgoing · 3:05", "Missed calls". */
export function callSummary(entry: CallEntry, copy: CallLogCopy): string {
  const outcome = outcomeOf(entry);
  const said = outcome === "missed" && entry.several === true ? copy.missedSeveral : copy.outcome[outcome];
  const length = callDuration(entry);
  return length === undefined ? said : `${said} · ${length}`;
}
