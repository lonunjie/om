// SPDX-License-Identifier: MPL-2.0
// A group link that was opened in this tab (`https://<app>/#group/<token>`), handled like an invitation link (`pendingInvite.ts`):
// read once from the address fragment, removed from the address bar and kept for this tab only, so it survives first run, unlocking
// and the restart that fetches the groups files. Nothing is sent until the person asks to join.
import { useSyncExternalStore } from "react";
import { watchAddressFragment } from "../core/addressFragment";
import { groupLinkFromFragment } from "./groupLink";

const KEY = "om.pending-group-link";

let current: string | null | undefined; // undefined: not read from session storage yet
const listeners = new Set<() => void>();

export function getPendingGroupLink(): string | null {
  if (current === undefined) {
    try { current = globalThis.sessionStorage.getItem(KEY); } catch { current = null; }
  }
  return current;
}

export function setPendingGroupLink(link: string | null): void {
  current = link;
  try {
    if (link === null) globalThis.sessionStorage.removeItem(KEY);
    else globalThis.sessionStorage.setItem(KEY, link);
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
  setPendingGroupLink(link);
  try { win.history.replaceState(null, "", win.location.pathname + win.location.search); } catch { /* address stays; the link is already held */ }
  return true;
}

export function watchGroupLinkAddress(win: Window = window): void {
  watchAddressFragment(win, () => { captureGroupLinkFromAddress(win); });
}
