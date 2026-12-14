// Whether the composer offers link previews (ADR-0320 section 6, ADR-0327): a per-device preference, not a secret, so it lives
// in this browser's localStorage. Off unless the stored value is exactly "on"; anything else is ignored, never trusted.
const KEY = "om.link-previews";

const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

export function readLinkPreviews(): boolean {
  try { return storage()?.getItem(KEY) === "on"; } catch { return false; }
}

/** Saves the choice; off is stored as nothing at all. */
export function writeLinkPreviews(on: boolean): void {
  try {
    if (on) storage()?.setItem(KEY, "on"); else storage()?.removeItem(KEY);
  } catch { /* a browser that refuses storage keeps the choice for this visit only */ }
}
