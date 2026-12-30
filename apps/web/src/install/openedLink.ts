// SPDX-License-Identifier: MPL-2.0
// The link this tab was opened with, kept whole for this tab only (ADR-UIUX-0029). On iPhone and iPad the Home Screen app
// shares nothing with the browser, so a person carries an invitation across by copying this and pasting it there. It is the
// same secret the tab already holds, it goes nowhere unless the person taps Copy, and it is forgotten when the tab closes.
import { inviteTokenFromFragment } from "@om/platform-api";
import { watchAddressFragment } from "../core/addressFragment";
import { channelLinkFromFragment } from "../channels/link";
import { groupLinkFromFragment } from "../invite/groupLink";
import { testLinkFromFragment } from "../review/link";

const KEY = "om.opened-link";
let current: string | null | undefined;

/** Whether a fragment is one of OM's links: an invitation, a group link, a channel link or a test link. */
export const isOmFragment = (fragment: string): boolean => inviteTokenFromFragment(fragment) !== null || groupLinkFromFragment(fragment) !== null || channelLinkFromFragment(fragment) !== null
  || testLinkFromFragment(fragment, import.meta.env.VITE_OM_ALLOW_LOOPBACK_RELAY === "1") !== null;

export function openedLink(): string | null {
  if (current === undefined) {
    try { current = globalThis.sessionStorage.getItem(KEY); } catch { current = null; }
  }
  return current;
}

export function rememberOpenedLink(win: Pick<Window, "location">): void {
  if (!isOmFragment(win.location.hash)) return;
  current = win.location.href;
  try { globalThis.sessionStorage.setItem(KEY, current); } catch { /* blocked storage: kept until a reload */ }
}

/** Must run before the watchers that take the link out of the address. */
export function watchOpenedLink(win: Window = window): void {
  watchAddressFragment(win, () => { rememberOpenedLink(win); });
}

/** The OM link in pasted words (a link alone, or a message that holds one), as an address fragment; null if there is none. */
export function fragmentFromPaste(text: string): string | null {
  for (const word of text.split(/\s+/)) {
    const at = word.indexOf("#");
    if (at >= 0 && isOmFragment(word.slice(at))) return word.slice(at);
  }
  return null;
}
