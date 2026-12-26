// SPDX-License-Identifier: MPL-2.0
// The mention mark in the chat list (ADR-0393): read from the group messages this device already holds. Nothing is sent.
import type { GroupDetailView, GroupMessageView } from "@om/platform-api";
import { everyoneRanges, mayMentionEveryone } from "@om/ui";

/** When each message of someone else's that mentions this person was sent. A removed message no longer counts. */
export function mentionTimes(detail: GroupDetailView | null, messages: readonly GroupMessageView[]): readonly number[] {
  const me = detail?.people.find((p) => p.you)?.account;
  if (me === undefined) return [];
  const people = detail?.people ?? [];
  const namesMe = (m: GroupMessageView): boolean => m.mentions?.some((x) => x.account === me) === true
    || (everyoneRanges(m.text, m.mentions).length > 0 && mayMentionEveryone(people, m.senderAccount));
  return messages.filter((m) => !m.outgoing && m.redacted !== true && namesMe(m)).map((m) => m.atMs);
}

/** Chats with a mention newer than what was last seen. The open chat is being read; a chat never met before starts as seen. */
export function mentionedChats<T>(times: ReadonlyMap<T, readonly number[]>, seen: ReadonlyMap<T, number> | null, selected: T | null): ReadonlySet<T> {
  const out = new Set<T>();
  for (const [id, at] of times) {
    const mark = seen?.get(id);
    if (mark !== undefined && id !== selected && at.some((t) => t > mark)) out.add(id);
  }
  return out;
}
