// Archiving a chat on this device (ADR-0316). Organizational view state only (MESSENGER_BASELINE_V1): it changes no
// conversation, delivery or read state. The host keeps the marks; these are the shared rules.
import type { ConversationId, ConversationSummary } from "@om/platform-api";

/** Stored for a chat archived before it had any message. */
export const ARCHIVED_EMPTY = -1;

/** For each archived chat, the time of its latest message when it was archived (`ARCHIVED_EMPTY` for none). */
export type ArchivedMarks = ReadonlyMap<ConversationId, number>;

/** The mark to store when archiving a chat now. */
export const archiveMark = (row: Pick<ConversationSummary, "lastMessageAt">): number => row.lastMessageAt ?? ARCHIVED_EMPTY;

/**
 * A chat stays archived while its latest message is still the one it was archived at. A new message, received or sent,
 * brings it back to the chat list, unless the chat is muted: a muted chat stays archived and counts quietly.
 */
export const isArchived = (marks: ArchivedMarks, row: Pick<ConversationSummary, "id" | "lastMessageAt">, muted: ReadonlySet<ConversationId>): boolean => {
  const mark = marks.get(row.id);
  return mark !== undefined && (muted.has(row.id) || mark === archiveMark(row));
};

/** The rows split into the chat list and the archived list, each keeping the given order. */
export function splitArchived<R extends Pick<ConversationSummary, "id" | "lastMessageAt">>(rows: readonly R[], marks: ArchivedMarks, muted: ReadonlySet<ConversationId>): { readonly shown: readonly R[]; readonly archived: readonly R[] } {
  const shown: R[] = [];
  const archived: R[] = [];
  for (const r of rows) (isArchived(marks, r, muted) ? archived : shown).push(r);
  return { shown, archived };
}

/**
 * What the stored marks should become: a muted archived chat follows its latest message (so it stays archived after an
 * unmute), and a chat a new message brought back loses its mark. Chats no longer listed keep theirs (the list may be loading).
 */
export function archiveChanges(rows: readonly Pick<ConversationSummary, "id" | "lastMessageAt">[], marks: ArchivedMarks, muted: ReadonlySet<ConversationId>): ReadonlyMap<ConversationId, number | null> {
  const out = new Map<ConversationId, number | null>();
  for (const r of rows) {
    const mark = marks.get(r.id);
    if (mark === undefined || mark === archiveMark(r)) continue;
    out.set(r.id, muted.has(r.id) ? archiveMark(r) : null);
  }
  return out;
}

/** The control the contact sheet uses: whether the chat is archived now, and a way to archive or bring it back. */
export interface ArchiveControl {
  readonly archived: boolean;
  readonly set: (archived: boolean) => void;
}
