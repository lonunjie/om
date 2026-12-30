import { useCallback, useEffect, useState } from "react";

/** Chromium's install prompt event (not in lib.dom). */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  readonly userChoice: Promise<{ readonly outcome: "accepted" | "dismissed" }>;
}

export type InstallState =
  | { readonly kind: "installed" }
  | { readonly kind: "promptable"; readonly install: () => void }
  | { readonly kind: "ios-manual" }
  | { readonly kind: "none" };

const isStandalone = (): boolean => {
  const nav = navigator as Navigator & { standalone?: boolean };
  return (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) || nav.standalone === true;
};

// iPadOS 13+ reports a Mac user agent; touch points tell them apart.
const isIos = (): boolean =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// The browser offers once per page load, often before the screen that shows the button exists (and the landing page's own
// button unmounts when it is left), so the offer is held here and every screen reads the same one.
let offer: BeforeInstallPromptEvent | null = null;
let added = false;
const watchers = new Set<() => void>();
const tell = (): void => { for (const w of watchers) w(); };
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); offer = e as BeforeInstallPromptEvent; tell(); });
  window.addEventListener("appinstalled", () => { added = true; offer = null; tell(); });
}

/** Where the browser supports it, hands out a one-shot install action; on iOS Safari there is none, so the caller shows a hint. */
export function useInstall(): InstallState {
  const [event, setEvent] = useState<BeforeInstallPromptEvent | null>(() => offer);
  const [installed, setInstalled] = useState<boolean>(() => added || isStandalone());
  useEffect(() => {
    const read = (): void => { setEvent(offer); if (added) setInstalled(true); };
    watchers.add(read);
    read();
    return () => { watchers.delete(read); };
  }, []);
  const install = useCallback(() => {
    const e = offer;
    if (e === null) return;
    offer = null; // the event can be used once
    tell();
    void e.prompt().catch(() => undefined);
  }, []);
  if (installed) return { kind: "installed" };
  if (event !== null) return { kind: "promptable", install };
  if (isIos()) return { kind: "ios-manual" };
  return { kind: "none" };
}

/**
 * iPhone or iPad in a browser tab, not the Home Screen app. The two keep separate storage on iOS, so setup happens only in the
 * Home Screen app (ADR-UIUX-0029). Any iOS browser counts: they all share Safari's engine and its storage split.
 */
export const isIosBrowserTab = (): boolean => {
  try { return isIos() && !isStandalone(); } catch { return false; }
};

/** An Android browser tab, not the app on the Home Screen (ADR-UIUX-0022). */
export const isAndroidBrowserTab = (): boolean => {
  try { return /android/i.test(navigator.userAgent) && !isStandalone(); } catch { return false; }
};

/** iPhone or iPad, opened from the Home Screen: its storage is empty even for someone who set OM up in Safari (ADR-0389). */
export const isIosHomeScreenApp = (): boolean => {
  try { return isIos() && isStandalone(); } catch { return false; }
};

/**
 * A browser inside another app on iPhone or iPad (a chat or social app): it cannot add to the Home Screen. Safari and the
 * other iOS browsers name "Safari/" in what they send; a view inside an app mostly does not, or names its app.
 */
export const isIosInAppBrowser = (ua: string = navigator.userAgent): boolean =>
  /FBAN|FBAV|FB_IAB|FBIOS|Instagram|MicroMessenger|Line\/|Twitter|TikTok|musical_ly|BytedanceWebview|Snapchat|LinkedInApp|Pinterest|GSA\//i.test(ua) || !/Safari\//.test(ua);

/** Older than iOS 16.4, the first that lets a Home Screen app notify. An iPad that says it is a Mac names no version: let it through. */
export const isIosTooOld = (ua: string = navigator.userAgent): boolean => {
  const v = /(?:iPhone|iPad|iPod).*? OS (\d+)_(\d+)/.exec(ua);
  return v !== null && (Number(v[1]) < 16 || (Number(v[1]) === 16 && Number(v[2]) < 4));
};

const SKIP_KEY = "om-home-screen-first-skipped-v1";
/** Set when a person passed the step: Android's "Not now". On iPhone and iPad nothing on screen sets it (ADR-UIUX-0029); tests do. */
export const homeScreenFirstSkipped = (): boolean => { try { return globalThis.localStorage.getItem(SKIP_KEY) === "1"; } catch { return false; } };
export const skipHomeScreenFirst = (): void => { try { globalThis.localStorage.setItem(SKIP_KEY, "1"); } catch { /* storage refused: asked again next time */ } };
