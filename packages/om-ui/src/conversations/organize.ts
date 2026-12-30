// Pinned chats and chats marked unread on this device (ADR-0384). Organizational view state only: it changes no conversation,
// delivery or read state, and nothing is sent to anyone. The host keeps the marks; these are the shared rules.
import type { ConversationId, ConversationSummary } from "@om/platform-api";
import type { ArchiveControl } from "./archive";

/** What the row menu and the chat's details can do with one chat. */
export interface OrganizeControl {
  readonly pinned: boolean;
  readonly setPinned: (pinned: boolean) => void;
  /** Marked unread by the person (not the count of new messages). Opening the chat clears it. */
  readonly markedUnread: boolean;
  readonly setMarkedUnread: (unread: boolean) => void;
  /** Archiving from the list (ADR-0316); without it neither the row menu nor a swipe offers it. */
  readonly archive?: ArchiveControl | undefined;
  /** Opens the folders this chat is in (ADR-0386); without it no folders are offered. */
  readonly openFolders?: (() => void) | undefined;
  /** Blocking or unblocking the person in a one-to-one chat (ADR-0319); without it the row menu offers neither. */
  readonly block?: { readonly blocked: boolean; readonly ask: () => void } | undefined;
}

/** Pinned chats first, then the rest; each part keeps the given order. */
export function pinnedFirst<R extends Pick<ConversationSummary, "id">>(rows: readonly R[], pinned: ReadonlySet<ConversationId>): readonly R[] {
  if (pinned.size === 0) return rows;
  return [...rows.filter((r) => pinned.has(r.id)), ...rows.filter((r) => !pinned.has(r.id))];
}
