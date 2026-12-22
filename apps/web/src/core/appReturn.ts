// SPDX-License-Identifier: MPL-2.0
// A sign-in started in the Android app normally comes back into the app through its App Link (ADR-0364). Until Android has
// verified that link, the return opens in the browser instead, which holds no pending sign-in: this hands it back to the app.
// The app marks its sign-ins in `state`; nothing else about the sign-in leaves the app's own storage.

/** The start of `state` for a sign-in begun inside the Android app. */
export const APP_STATE_PREFIX = "app~";
export const APP_PACKAGE = "org.lonunjie.om";

/** The address that reopens the app at this return, or `undefined` when this page should handle it itself. */
export function appReturnUrl(pageUrl: string, inApp: boolean): string | undefined {
  if (inApp) return undefined;
  let u: URL;
  try { u = new URL(pageUrl); } catch { return undefined; }
  const state = u.searchParams.get("state");
  if (u.protocol !== "https:" || state === null || !state.startsWith(APP_STATE_PREFIX)) return undefined;
  return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=${APP_PACKAGE};end`;
}
