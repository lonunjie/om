// SPDX-License-Identifier: MPL-2.0
/** What OM hands to the phone around it: a shared place to the maps app, and its own delivered notice back once OM is on screen. */
import type { PlatformAdapter } from "@om/platform-api";
import { mapHrefFor } from "@om/web-platform";
import { NOTICE_TAG } from "../sw/push";

/** "Open in maps" where this device is a phone with a maps app; nothing elsewhere. */
export function mapsOf(nav: Pick<Navigator, "userAgent" | "maxTouchPoints">): { readonly mapHref?: (latE7: number, lonE7: number) => string | undefined } {
  if (mapHrefFor(nav.userAgent, nav.maxTouchPoints, 0, 0) === undefined) return {};
  return { mapHref: (latE7, lonE7) => mapHrefFor(nav.userAgent, nav.maxTouchPoints, latE7, lonE7) };
}

/** Takes this device's "New message" notice off the screen, where the platform can. */
export function clearNotice(platform: Pick<PlatformAdapter, "notificationRemoval">): void {
  const removal = platform.notificationRemoval();
  if (removal.state !== "unavailable") void removal.api.remove(NOTICE_TAG).catch(() => 0);
}

/** Clears this device's "New message" notice now and each time OM comes back on screen. The Android app does the same itself. */
export function clearNoticesWhenShown(platform: Pick<PlatformAdapter, "notificationRemoval">, given?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">): () => void {
  const removal = platform.notificationRemoval();
  if (removal.state === "unavailable") return () => undefined;
  const doc = given ?? document;
  const clear = (): void => {
    if (doc.visibilityState === "visible") void removal.api.remove(NOTICE_TAG).catch(() => 0);
  };
  clear();
  doc.addEventListener("visibilitychange", clear);
  return () => { doc.removeEventListener("visibilitychange", clear); };
}
