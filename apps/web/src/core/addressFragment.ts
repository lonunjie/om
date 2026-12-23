// SPDX-License-Identifier: MPL-2.0
// Links opened in this tab arrive in the address fragment (invitations, channels). This watches for them.

type Win = Pick<Window, "location" | "history" | "addEventListener">;

/** Runs `capture` now and whenever the address changes while the app is open (a link pasted into the same tab).
 * `popstate` too: a browser fires it before `hashchange`, and the router, hearing it, rewrites the address. */
export function watchAddressFragment(win: Win, capture: () => void): void {
  capture();
  for (const event of ["popstate", "hashchange"]) win.addEventListener(event, () => { capture(); });
}
