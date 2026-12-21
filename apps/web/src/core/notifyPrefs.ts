// Which kinds of chat may wake this device (Settings > Notifications > More; ADR-UIUX-0019 amendment, 2026-12-21). A per-device
// preference, not a secret, kept in this browser. Both start on. A kind that is off is applied the way a mute is (ADR-0311): its
// chats' mailboxes are quieted at the Beacon, so no wake comes for them. Messages still arrive and show when OM is opened.
// Calls and mentions are not offered: a wake carries nothing, so this device cannot tell a call or a mention from any other message
// while OM is closed (NOTIFICATIONS_AND_PUSH sections 1 and 4, ADR-0210).
export interface NotifyTypes { readonly chats: boolean; readonly rooms: boolean }
export const DEFAULT_NOTIFY_TYPES: NotifyTypes = { chats: true, rooms: true };
const KEY = "om.notify-types-v1";

const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

/** The stored choice; anything but exactly "off" for a kind reads as on. */
export function readNotifyTypes(): NotifyTypes {
  try {
    const raw = storage()?.getItem(KEY);
    if (raw === null || raw === undefined) return DEFAULT_NOTIFY_TYPES;
    const v = JSON.parse(raw) as Record<string, unknown>;
    return { chats: v["chats"] !== "off", rooms: v["rooms"] !== "off" };
  } catch { return DEFAULT_NOTIFY_TYPES; }
}

export function writeNotifyTypes(t: NotifyTypes): void {
  try {
    if (t.chats && t.rooms) storage()?.removeItem(KEY);
    else storage()?.setItem(KEY, JSON.stringify({ chats: t.chats ? "on" : "off", rooms: t.rooms ? "on" : "off" }));
  } catch { /* a browser that refuses storage keeps the choice for this visit only */ }
}

/** The chats that stay quiet: the muted ones, plus every chat of a kind that is turned off. */
export function quietSet<T>(muted: ReadonlySet<T>, oneToOne: readonly T[], groups: readonly T[], types: NotifyTypes): ReadonlySet<T> {
  if (types.chats && types.rooms) return muted;
  const out = new Set(muted);
  if (!types.chats) for (const id of oneToOne) out.add(id);
  if (!types.rooms) for (const id of groups) out.add(id);
  return out;
}
