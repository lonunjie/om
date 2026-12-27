// SPDX-License-Identifier: MPL-2.0
import type { LiveCopy, StatusCopy } from "@om/ui";

/** Live location and status (ADR-0405). Kept beside en.ts so the two features read as one piece. */
const clock = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });

/** "Ana", or "Ana and 2 more". */
const people = (first: string, others: number): string => (others > 0 ? `${first} and ${String(others)} more` : first);

export const liveEn: LiveCopy = {
  offer: "Or share where you are as you move",
  for15Minutes: "15 minutes",
  for1Hour: "1 hour",
  for8Hours: "8 hours",
  hint: "OM can only do this while it is open on your screen. You can stop at any time.",
  note: "Sharing my live location",
  endedNote: "Live location ended",
  card: "Live location",
  ended: "Live location ended",
  until: (at) => `Until ${clock.format(new Date(at))}`,
  updated: (at) => `last updated ${clock.format(new Date(at))}`,
  stop: "Stop sharing",
  stopFailed: "Could not stop it. Try again.",
  refused: "Their delivery service needs an update before your place can move. They see where you started.",
  already: "You are already sharing your live location here. Stop it first.",
  sharing: (first, others) => `Sharing your live location with ${people(first, others)}`,
  noPlace: "Your place cannot be read right now",
};

export const statusEn: StatusCopy = {
  title: "Status",
  about: "Short updates that disappear after a day",
  unseen: (n) => `${String(n)} new`,
  back: "Back",
  add: "New status",
  words: "Your status",
  placeholder: "What is happening?",
  who: "Who can see it",
  all: "Everyone here",
  post: "Post",
  cancel: "Cancel",
  privacy: "Only the people you pick get it. OM does not show who has looked.",
  noPeople: "Once you have someone to chat with, you can post a status for them.",
  failed: (first, others) => `It did not go to ${people(first, others)}. Try again.`,
  yours: "Yours",
  others: "From your people",
  empty: "Nothing new",
  sentTo: (n) => (n === 1 ? "Sent to 1 person" : `Sent to ${String(n)} people`),
  remove: "Delete",
  removeFailed: "Could not delete it for everyone. Try again.",
  reply: "Reply",
  left: (ms) => {
    const minutes = Math.max(1, Math.round(ms / 60_000));
    return minutes < 60 ? `${String(minutes)} min left` : `${String(Math.round(minutes / 60))} h left`;
  },
};
