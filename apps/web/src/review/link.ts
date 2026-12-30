// SPDX-License-Identifier: MPL-2.0
// A review or tester link opened in this tab (`#test/<token>.<Beacon address>`, ADR-0461). Read from the address fragment, taken out of the
// address bar and kept for this tab only, so it survives a reload. Both parts are base64url; the token never reaches a web server.
import { useSyncExternalStore } from "react";
import { fromBase64Url } from "@om/home-wire";
import { checkProviderUrl } from "@om/provider-http";
import { watchAddressFragment } from "../core/addressFragment";

const KEY = "om.pending-test-link";

export interface TestLink { readonly token: string; readonly beacon: string }

export function testLinkFromFragment(fragment: string, allowLoopbackHttp = false): TestLink | null {
  const m = /^#test\/([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{8,400})$/.exec(fragment);
  if (m === null) return null;
  try {
    const r = checkProviderUrl(new TextDecoder("utf-8", { fatal: true }).decode(fromBase64Url(m[2] as string)), { allowLoopbackHttp });
    return r.ok ? { token: m[1] as string, beacon: r.config.baseUrl } : null;
  } catch { return null; }
}

let current: string | null | undefined; // the fragment; undefined: not read from session storage yet
const listeners = new Set<() => void>();

export function getPendingTestLink(): string | null {
  if (current === undefined) { try { current = globalThis.sessionStorage.getItem(KEY); } catch { current = null; } }
  return current;
}

export function setPendingTestLink(fragment: string | null): void {
  current = fragment;
  try {
    if (fragment === null) globalThis.sessionStorage.removeItem(KEY);
    else globalThis.sessionStorage.setItem(KEY, fragment);
  } catch { /* blocked storage: it still works until a reload */ }
  for (const l of listeners) l();
}

const subscribe = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const usePendingTestLink = (): string | null => useSyncExternalStore(subscribe, getPendingTestLink, () => null);

type Win = Pick<Window, "location" | "history" | "addEventListener">;

export function watchTestLinkAddress(win: Win = window, allowLoopbackHttp = false): void {
  watchAddressFragment(win, () => {
    if (testLinkFromFragment(win.location.hash, allowLoopbackHttp) === null) return;
    setPendingTestLink(win.location.hash);
    try { win.history.replaceState(null, "", win.location.pathname + win.location.search); } catch { /* the address stays; the link is already held */ }
  });
}
