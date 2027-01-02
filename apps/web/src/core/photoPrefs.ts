// SPDX-License-Identifier: MPL-2.0
// Whether photos are shown without a tap (ADR-0473): a per-device preference, not a secret, so it lives in this browser's
// localStorage. Off unless the stored value is exactly "on"; anything else is ignored, never trusted.
const KEY = "om.show-photos";

const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

export function readAutoShowPhotos(): boolean {
  try { return storage()?.getItem(KEY) === "on"; } catch { return false; }
}

/** Saves the choice; off is stored as nothing at all. */
export function writeAutoShowPhotos(on: boolean): void {
  try {
    if (on) storage()?.setItem(KEY, "on"); else storage()?.removeItem(KEY);
  } catch { /* a browser that refuses storage keeps the choice for this visit only */ }
}
