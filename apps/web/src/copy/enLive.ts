// SPDX-License-Identifier: MPL-2.0
import { t } from "../i18n/i18n";
import type { LiveCopy, StatusCopy } from "@om/ui";

/** Live location and status (ADR-0405). Kept beside en.ts so the two features read as one piece. */
const clock = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });

/** "Ana", or "Ana and 2 more". */
const people = (first: string, others: number): string => (others > 0 ? t("people", "{first} and {others} more", { first, others: String(others) }) : first);

export const liveEn: LiveCopy = {
  offer: t("liveEn.offer", "Or share where you are as you move"),
  for15Minutes: t("liveEn.for15Minutes", "15 minutes"),
  for1Hour: t("liveEn.for1Hour", "1 hour"),
  for8Hours: t("liveEn.for8Hours", "8 hours"),
  hint: t("liveEn.hint", "OM can only do this while it is open on your screen. You can stop at any time."),
  note: t("liveEn.note", "Sharing my live location"),
  endedNote: t("liveEn.endedNote", "Live location ended"),
  card: t("liveEn.card", "Live location"),
  ended: t("liveEn.ended", "Live location ended"),
  until: (at) => t("liveEn.until", "Until {value}", { value: clock.format(new Date(at)) }),
  updated: (at) => t("liveEn.updated", "last updated {value}", { value: clock.format(new Date(at)) }),
  stop: t("liveEn.stop", "Stop sharing"),
  stopFailed: t("liveEn.stopFailed", "Could not stop it. Try again."),
  refused: t("liveEn.refused", "Their delivery service needs an update before your place can move. They see where you started."),
  already: t("liveEn.already", "You are already sharing your live location here. Stop it first."),
  sharing: (first, others) => t("liveEn.sharing", "Sharing your live location with {first}", { first: people(first, others) }),
  noPlace: t("liveEn.noPlace", "Your place cannot be read right now"),
};

export const statusEn: StatusCopy = {
  title: t("statusEn.title", "Status"),
  about: t("statusEn.about", "Short updates that disappear after a day"),
  unseen: (n) => t("statusEn.unseen", "{n} new", { n: String(n) }),
  back: t("statusEn.back", "Back"),
  add: t("statusEn.add", "New status"),
  words: t("statusEn.words", "Your status"),
  placeholder: t("statusEn.placeholder", "What is happening?"),
  who: t("statusEn.who", "Who can see it"),
  all: t("statusEn.all", "Everyone here"),
  post: t("statusEn.post", "Post"),
  cancel: t("statusEn.cancel", "Cancel"),
  privacy: t("statusEn.privacy", "Only the people you pick get it. OM does not show who has looked."),
  noPeople: t("statusEn.noPeople", "Once you have someone to chat with, you can post a status for them."),
  failed: (first, others) => t("statusEn.failed", "It did not go to {first}. Try again.", { first: people(first, others) }),
  yours: t("statusEn.yours", "Yours"),
  others: t("statusEn.others", "From your people"),
  empty: t("statusEn.empty", "Nothing new"),
  sentTo: (n) => (n === 1 ? t("statusEn.sentTo", "Sent to 1 person") : t("statusEn.sentTo.2", "Sent to {n} people", { n: String(n) })),
  remove: t("statusEn.remove", "Delete"),
  removeFailed: t("statusEn.removeFailed", "Could not delete it for everyone. Try again."),
  reply: t("statusEn.reply", "Reply"),
  left: (ms) => {
    const minutes = Math.max(1, Math.round(ms / 60_000));
    return minutes < 60 ? t("statusEn.left", "{minutes} min left", { minutes: String(minutes) }) : t("statusEn.left.2", "{value} h left", { value: String(Math.round(minutes / 60)) });
  },
};
