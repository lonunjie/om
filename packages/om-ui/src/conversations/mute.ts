// Muting a chat on this device (ADR-0311). The host keeps the times; these are the shared constants and the one rule for "muted now".
import type { ConversationId } from "@om/platform-api";

/** Stored for "until I turn it back on". */
export const MUTE_ALWAYS = Number.MAX_SAFE_INTEGER;
export const MUTE_HOURS_MS = 8 * 3600_000;
export const MUTE_WEEK_MS = 7 * 24 * 3600_000;

/** Until when each chat is muted on this device (ms since the epoch, or `MUTE_ALWAYS`). */
export type MutedUntil = ReadonlyMap<ConversationId, number>;

/** The chats muted at `now`. */
export const mutedAt = (until: MutedUntil, now: number): ReadonlySet<ConversationId> => new Set([...until].filter(([, t]) => t > now).map(([id]) => id));

/** When the next mute ends after `now`, or `undefined` when none will by itself. */
export const nextMuteEnd = (until: MutedUntil, now: number): number | undefined => {
  let next: number | undefined;
  for (const t of until.values()) if (t > now && t !== MUTE_ALWAYS && (next === undefined || t < next)) next = t;
  return next;
};

/** The control the contact sheet uses: the current end of the mute (`undefined` when not muted) and a way to change it (`null` unmutes). */
export interface MuteControl {
  readonly until: number | undefined;
  readonly set: (until: number | null) => void;
}
