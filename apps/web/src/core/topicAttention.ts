// Group topics this person follows or has muted, for themselves (ADR-0434). Kept sealed on the device and carried to their
// other devices (ADR-0429); nobody else learns it. It only changes what counts as unread and what makes a sound here.
// A reply thread is followed or muted the same way, under its first message's id (ADR-0456).
import type { TopicAttention } from "@om/ui";

/** A stored entry is "chat\ntopic\nfollow" or "chat\ntopic\nmute". */
export const attentionPrefix = (conversationId: string, topicId: string): string => `${conversationId}\n${topicId}\n`;

export type Attention = ReadonlyMap<string, ReadonlyMap<string, TopicAttention>>;

export function readAttention(stored: ReadonlySet<string>): Attention {
  const out = new Map<string, Map<string, TopicAttention>>();
  for (const entry of stored) {
    const [chat, topic, value] = entry.split("\n");
    if (chat === undefined || topic === undefined || (value !== "follow" && value !== "mute")) continue;
    let topics = out.get(chat);
    if (topics === undefined) out.set(chat, (topics = new Map<string, TopicAttention>()));
    topics.set(topic, value);
  }
  return out;
}

interface Arrived {
  readonly outgoing: boolean;
  readonly atMs: number;
  readonly topicId?: string;
  readonly threadRootId?: string;
}

/**
 * The times of the messages that count as new in one group, and of those in followed topics (which count even while the group
 * is muted). A muted topic counts only where it names this person. A choice about a thread wins over one about its topic.
 */
export function heardTimes(messages: readonly Arrived[], topics: ReadonlyMap<string, TopicAttention> | undefined, mentionedAt: readonly number[]): { readonly counted: readonly number[]; readonly followed: readonly number[] } {
  const counted: number[] = [];
  const followed: number[] = [];
  for (const m of messages) {
    if (m.outgoing) continue;
    const asked = (m.threadRootId === undefined ? undefined : topics?.get(m.threadRootId))
      ?? (m.topicId === undefined ? undefined : topics?.get(m.topicId));
    if (asked !== "mute" || mentionedAt.includes(m.atMs)) counted.push(m.atMs);
    if (asked === "follow") followed.push(m.atMs);
  }
  return { counted, followed };
}

/**
 * What may call for you: a muted group with followed topics is heard for those alone. `quiet` keeps every other quiet chat.
 */
export function followedThroughMute<Id, D extends { readonly incomingAt: readonly number[] }>(
  digests: ReadonlyMap<Id, D>,
  quiet: ReadonlySet<Id> | null,
  followed: ReadonlyMap<Id, readonly number[]>,
  muted: ReadonlySet<Id>,
): { readonly digests: ReadonlyMap<Id, D>; readonly quiet: ReadonlySet<Id> | null; readonly heard: ReadonlyMap<Id, readonly number[]> } {
  const heard = new Map([...followed].filter(([id]) => muted.has(id)));
  if (quiet === null || heard.size === 0) return { digests, quiet, heard: new Map() };
  const loud = new Map(digests);
  for (const [id, incomingAt] of heard) {
    const d = loud.get(id);
    if (d !== undefined) loud.set(id, { ...d, incomingAt });
  }
  return { digests: loud, quiet: new Set([...quiet].filter((id) => !heard.has(id))), heard };
}
