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

/** Where the browser supports it, hands out a one-shot install action; on iOS Safari there is none, so the caller shows a hint. */
export function useInstall(): InstallState {
  const [event, setEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState<boolean>(() => isStandalone());
  useEffect(() => {
    const onPrompt = (e: Event): void => { e.preventDefault(); setEvent(e as BeforeInstallPromptEvent); };
    const onInstalled = (): void => { setInstalled(true); setEvent(null); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);
  const install = useCallback(() => {
    if (event === null) return;
    setEvent(null); // the event can be used once
    void event.prompt().catch(() => undefined);
  }, [event]);
  if (installed) return { kind: "installed" };
  if (event !== null) return { kind: "promptable", install };
  if (isIos()) return { kind: "ios-manual" };
  return { kind: "none" };
}

/**
 * iPhone or iPad in a browser tab, not the Home Screen app (ADR-UIUX-0020). The two keep separate storage on iOS, so first run asks
 * for the Home Screen app before any setup. Any iOS browser counts: they all share Safari's engine and its storage split.
 */
export const isIosBrowserTab = (): boolean => {
  try { return isIos() && !isStandalone(); } catch { return false; }
};

/** iPhone or iPad, opened from the Home Screen: its storage is empty even for someone who set OM up in Safari (ADR-0389). */
export const isIosHomeScreenApp = (): boolean => {
  try { return isIos() && isStandalone(); } catch { return false; }
};

const SKIP_KEY = "om-home-screen-first-skipped-v1";
/** The person chose to set up in the browser anyway: not asked again in this browser. */
export const homeScreenFirstSkipped = (): boolean => { try { return globalThis.localStorage.getItem(SKIP_KEY) === "1"; } catch { return false; } };
export const skipHomeScreenFirst = (): void => { try { globalThis.localStorage.setItem(SKIP_KEY, "1"); } catch { /* storage refused: asked again next time */ } };
