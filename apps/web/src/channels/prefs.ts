// SPDX-License-Identifier: MPL-2.0
// The blanket choices for channels (ADR-0365 amendment 2026-12-30). Each channel can override them; this device keeps both.
// Alerts for followed channels and showing a name start off; alerts for posters' posts in the person's own channels start on.
export interface ChannelPrefs {
  readonly followAlerts: boolean;
  readonly showName: boolean;
  readonly ownAlerts: boolean;
}

export const DEFAULT_CHANNEL_PREFS: ChannelPrefs = { followAlerts: false, showName: false, ownAlerts: true };
const KEY = "om.channel-prefs";

const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };
let held: ChannelPrefs | undefined;
const listeners = new Set<() => void>();

/** Only the exact stored values change a default; anything else is ignored. */
function read(): ChannelPrefs {
  try {
    const v = JSON.parse(storage()?.getItem(KEY) ?? "null") as Partial<Record<keyof ChannelPrefs, unknown>> | null;
    return { followAlerts: v?.followAlerts === true, showName: v?.showName === true, ownAlerts: v?.ownAlerts !== false };
  } catch { return DEFAULT_CHANNEL_PREFS; }
}

export const channelPrefs = {
  get: (): ChannelPrefs => (held ??= read()),
  set: (next: ChannelPrefs): void => {
    held = next;
    try { storage()?.setItem(KEY, JSON.stringify(next)); } catch { /* the choice lasts until the page closes */ }
    for (const l of [...listeners]) l();
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  /** Tests start from what is stored. */
  forget: (): void => { held = undefined; },
};
