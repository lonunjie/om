// SPDX-License-Identifier: MPL-2.0
// A channel link that was opened in this tab (`https://<app>/#channel/<token>`), handled like an invitation link
// (`invite/pendingInvite.ts`): read once from the address fragment, removed from the address bar and kept for this tab only, so it
// survives setup or unlocking. Nothing is asked of any Beacon until the channel screens open it.
import { useSyncExternalStore } from "react";
import { channelLinkFromFragment } from "./link";

const KEY = "om.pending-channel";

let current: string | null | undefined; // undefined: not read from session storage yet
const listeners = new Set<() => void>();

export function getPendingChannel(): string | null {
  if (current === undefined) {
    try { current = globalThis.sessionStorage.getItem(KEY); } catch { current = null; }
  }
  return current;
}

export function setPendingChannel(link: string | null): void {
  current = link;
  try {
    if (link === null) globalThis.sessionStorage.removeItem(KEY);
    else globalThis.sessionStorage.setItem(KEY, link);
  } catch { /* blocked storage: it still works until a reload */ }
  for (const l of listeners) l();
}

const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function usePendingChannel(): string | null {
  return useSyncExternalStore(subscribe, getPendingChannel, () => null);
}

type Win = Pick<Window, "location" | "history">;

export function captureChannelFromAddress(win: Win = window): boolean {
  const link = channelLinkFromFragment(win.location.hash);
  if (link === null) return false;
  setPendingChannel(link);
  try { win.history.replaceState(null, "", win.location.pathname + win.location.search); } catch { /* address stays; the link is already held */ }
  return true;
}

export function watchChannelAddress(win: Window = window): void {
  captureChannelFromAddress(win);
  // `popstate` too: a browser fires it before `hashchange`, and the router, hearing it, rewrites the address.
  for (const event of ["popstate", "hashchange"]) win.addEventListener(event, () => { captureChannelFromAddress(win); });
}
