// "What's new" (ADR-UIUX-0019 job 2): a few plain lines per version, written for people, not developers. Shown once after an update
// (never on a first install) and always reachable from Settings > Help and about. Each release adds its version's lines here; a
// test fails when the version in package.json has none. The technical notes stay in docs/releases/.
import { useState } from "react";

export const WHATS_NEW: Readonly<Record<string, readonly string[]>> = {
  "0.3.3": [
    "Setting up your own Beacon with the sign-in button now works on a brand-new account.",
    "OM gives back the permission it asked for as soon as setup is done.",
  ],
};

export const notesFor = (version: string): readonly string[] => WHATS_NEW[version] ?? [];

const SEEN = "om.whatsNew.seen";
const storage = (): Storage | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

/**
 * The notes to show once after an update, and a way to put them away. A first install only records the version (nothing is
 * new to someone who just arrived); a version with no notes shows nothing.
 */
export function useWhatsNewOnce(version: string): { readonly notes: readonly string[]; readonly dismiss: () => void } {
  const [seen, setSeen] = useState<string | null>(() => {
    const kv = storage();
    if (kv === undefined || version === "dev") return version;
    const last = kv.getItem(SEEN);
    if (last === null) { try { kv.setItem(SEEN, version); } catch { /* full or refused: nothing to show either way */ } return version; }
    return last;
  });
  const dismiss = (): void => {
    try { storage()?.setItem(SEEN, version); } catch { /* the card still goes away */ }
    setSeen(version);
  };
  return { notes: seen === version ? [] : notesFor(version), dismiss };
}
