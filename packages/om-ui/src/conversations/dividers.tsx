// The two lines a chat draws between messages: where a new day starts, and where what arrived since you last looked begins.
import { useRef } from "react";
import "./conversations.css";

export const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

export function DayLine({ label }: { readonly label: string }) {
  return <p className="om-conv-view__day">{label}</p>;
}

/** The element the chat opens at when there is something unread. */
export const UNREAD_ID = "om-unread";

export function UnreadLine({ label }: { readonly label: string }) {
  return <p className="om-conv-view__unread" id={UNREAD_ID}>{label}</p>;
}

/**
 * The first message of theirs after `readUpTo`, fixed when the chat first shows: what arrives while you look is not marked, and
 * the line does not move. `undefined` for `items` while the chat loads.
 */
export function useFirstUnread<T>(readUpTo: number | undefined, items: readonly T[] | null, theirs: (item: T) => number | null, id: (item: T) => string): string | null {
  const since = useRef(readUpTo);
  const found = useRef<string | null | undefined>(undefined);
  if (found.current === undefined && items !== null) {
    const mark = since.current;
    const first = mark === undefined ? undefined : items.find((item) => (theirs(item) ?? -Infinity) > mark);
    found.current = first === undefined ? null : id(first);
  }
  return found.current ?? null;
}
