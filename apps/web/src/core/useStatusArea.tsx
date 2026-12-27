// SPDX-License-Identifier: MPL-2.0
/** Status (ADR-0405): the row above the chat list and the screen it opens. */
import { useEffect, useState, type ReactNode } from "react";
import type { ConversationId, ConversationSummary } from "@om/platform-api";
import { StatusRow, StatusScreen, statusesOf, type ConversationServices, type StatusCopy } from "@om/ui";

/** Only the time of the newest status looked at, on this device. */
const seenKey = (profileId: string): string => `om.status.seen.${profileId}`;
const readSeen = (profileId: string): number => {
  try { return Number(globalThis.localStorage.getItem(seenKey(profileId))) || 0; } catch { return 0; }
};

/** Whose Status is on screen. Kept outside the component, which is made again when the identity changes. */
let shownFor: string | null = null;

/** `open` is the address (`/status`), so Back leaves Status for the chat list and a reload stays on it. */
export function useStatusArea(services: ConversationServices, chats: readonly ConversationSummary[], copy: StatusCopy, { open, onOpen, onClose, onLeave, openChat }: {
  readonly open: boolean; readonly onOpen: () => void; readonly onClose: () => void; /** Replaces the address with the chat list; safe to repeat. */ readonly onLeave: () => void; readonly openChat: (conversationId: ConversationId) => void;
}): { readonly row: ReactNode; readonly screen: ReactNode } {
  const profileId = services.ctx.profileId;
  const [picked, setPicked] = useState<{ readonly profileId: string; readonly ids: ReadonlySet<ConversationId> }>({ profileId, ids: new Set() });
  const [seen, setSeen] = useState<{ readonly profileId: string; readonly upTo: number }>(() => ({ profileId, upTo: readSeen(profileId) }));
  const seenUpTo = seen.profileId === profileId ? seen.upTo : readSeen(profileId);
  const look = (): void => {
    const upTo = Math.max(seenUpTo, ...statusesOf(chats, Date.now()).theirs.map((s) => s.sentAt));
    setSeen({ profileId, upTo });
    try { globalThis.localStorage.setItem(seenKey(profileId), String(upTo)); } catch { /* the count comes back after a reload */ }
  };
  // Status belongs to one identity: after a switch the next one starts at its chat list, with its statuses still new.
  const leaving = open && shownFor !== null && shownFor !== profileId;
  useEffect(() => {
    if (leaving) onLeave();
    shownFor = open && !leaving ? profileId : null;
  }, [leaving, open, profileId, onLeave]);
  // Looked at while it is open: what arrives then is not "new" the next time.
  const newest = Math.max(0, ...statusesOf(chats, Date.now()).theirs.map((x) => x.sentAt));
  useEffect(() => { if (open && !leaving && newest > seenUpTo) look(); });
  return {
    row: chats.length === 0 ? null : <StatusRow chats={chats} seenUpTo={seenUpTo} copy={copy} onOpen={onOpen} />,
    screen: !open || leaving ? null : (
      <StatusScreen services={services} chats={chats} copy={copy} picked={picked.profileId === profileId ? picked.ids : new Set()}
        onPicked={(ids) => { setPicked({ profileId, ids }); }} onBack={onClose} onReply={openChat} />
    ),
  };
}
