// How many new messages wait, on the tab's title and, where the system offers it, on the installed app's icon: a number only, never
// a name or a word of a message. Quiet chats (muted, or a kind turned off) are not counted. Cleared when OM locks.
import { useEffect, useRef, useState } from "react";
import type { ConversationId } from "@om/platform-api";
import type { ConversationDigest } from "@om/ui";

type Badge = { setAppBadge?: (count: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

const badge = (count: number): void => {
  const nav = navigator as Badge;
  const done = count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.();
  void done?.catch(() => undefined); // not installed, or the system said no: the title still says it
};

const hidden = (): boolean => typeof document !== "undefined" && document.visibilityState === "hidden";

/** Whether OM is out of sight: another tab or app is in front, or the phone is locked. */
export function useWindowHidden(): boolean {
  const [away, setAway] = useState(hidden);
  useEffect(() => {
    const changed = (): void => { setAway(hidden()); };
    changed();
    document.addEventListener("visibilitychange", changed);
    return () => { document.removeEventListener("visibilitychange", changed); };
  }, []);
  return away;
}

/** The count: unread messages in chats that may call for you, plus what reached the open chat while OM was out of sight. */
export function useUnreadCount(
  unread: ReadonlyMap<ConversationId, number>,
  quiet: ReadonlySet<ConversationId> | null,
  open: ConversationId | null,
  digests: ReadonlyMap<ConversationId, ConversationDigest>,
): number {
  const away = useWindowHidden();
  // What the open chat already held when the window was last in sight.
  const held = useRef<{ readonly chat: ConversationId | null; readonly upTo: number }>({ chat: null, upTo: 0 });
  const newest = open === null ? 0 : (digests.get(open)?.incomingAt.reduce((a, b) => Math.max(a, b), 0) ?? 0);
  if (!away || held.current.chat !== open) held.current = { chat: open, upTo: newest };
  let count = 0;
  for (const [id, n] of unread) if (quiet?.has(id) !== true) count += n;
  if (away && open !== null && quiet?.has(open) !== true) count += digests.get(open)?.incomingAt.filter((at) => at > held.current.upTo).length ?? 0;
  return count;
}

export function useAppBadge(count: number): void {
  useEffect(() => { badge(count); }, [count]);
  useEffect(() => () => { badge(0); }, []);
}

export const titleWithCount = (title: string, count: number): string => (count > 0 ? `(${count > 99 ? "99+" : String(count)}) ${title}` : title);
