// SPDX-License-Identifier: MPL-2.0
import type { ConversationSummary } from "@om/platform-api";

const when = (row: Pick<ConversationSummary, "lastMessageAt" | "addedAt">): number => row.lastMessageAt ?? row.addedAt ?? 0;

/** People, groups and channels in one list, newest first. One without a message yet stands where it came in, not at the end. */
export const newestFirst = <R extends Pick<ConversationSummary, "lastMessageAt" | "addedAt">>(rows: readonly R[]): readonly R[] =>
  [...rows].sort((a, b) => when(b) - when(a));
