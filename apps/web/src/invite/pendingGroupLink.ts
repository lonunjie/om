// SPDX-License-Identifier: MPL-2.0
// A group link that was opened in this tab (`https://<app>/#group/<token>`), handled like an invitation link (`pendingInvite.ts`):
// read once from the address fragment, removed from the address bar and kept for this tab only, so it survives first run, unlocking
// and the restart that fetches the groups files. Nothing is sent until the person asks to join.
import { useSyncExternalStore } from "react";
import { watchAddressFragment } from "../core/addressFragment";
import { groupLinkFromFragment, groupPassesFromFragment } from "./groupLink";

const KEY = "om.pending-group-link";
const PASSES_KEY = "om.pending-group-passes";

let current: string | null | undefined; // undefined: not read from session storage yet
const listeners = new Set<() => void>();

export function getPendingGroupLink(): string | null {
  if (current === undefined) {
    try { current = globalThis.sessionStorage.getItem(KEY); } catch { current = null; }
  }
  return current;
}

/** The guest passes that came with the held link (ADR-0453), for a person who has no OM yet. */
let currentPasses: readonly string[] | undefined;
export function getPendingGroupPasses(): readonly string[] {
  if (currentPasses === undefined) {
    try { currentPasses = globalThis.sessionStorage.getItem(PASSES_KEY)?.split(".") ?? []; } catch { currentPasses = []; }
  }
  return currentPasses;
}

export function setPendingGroupLink(link: string | null, passes: readonly string[] = []): void {
  current = link;
  currentPasses = link === null ? [] : passes;
  try {
    if (link === null) globalThis.sessionStorage.removeItem(KEY);
    else globalThis.sessionStorage.setItem(KEY, link);
    if (currentPasses.length === 0) globalThis.sessionStorage.removeItem(PASSES_KEY);
    else globalThis.sessionStorage.setItem(PASSES_KEY, currentPasses.join("."));
  } catch { /* blocked storage: it still works until a reload */ }
  for (const l of listeners) l();
}

const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function usePendingGroupLink(): string | null {
  return useSyncExternalStore(subscribe, getPendingGroupLink, () => null);
}

type Win = Pick<Window, "location" | "history">;

export function captureGroupLinkFromAddress(win: Win = window): boolean {
  const link = groupLinkFromFragment(win.location.hash);
  if (link === null) return false;
  setPendingGroupLink(link, groupPassesFromFragment(win.location.hash));
  try { win.history.replaceState(null, "", win.location.pathname + win.location.search); } catch { /* address stays; the link is already held */ }
  return true;
}

export function watchGroupLinkAddress(win: Window = window): void {
  watchAddressFragment(win, () => { captureGroupLinkFromAddress(win); });
}
