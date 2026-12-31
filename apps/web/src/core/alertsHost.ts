// Wires the alerts decisions (pushAlerts.ts) to this browser: the service worker, the Notification API, a per-device preference and the notice the
// worker shows. Nothing here runs until the person opens Settings > Alerts (or alerts were already on, at start).
import type { PushClient } from "@om/provider-http";
import type { AlertsServices } from "@om/ui";
import { hostBridge } from "@om/web-platform";
import { alertsListening, alertsNotice } from "../copy/en";
import { browserGuest, readGuest } from "../join/guest";
import { idbKv } from "../sw/idb-kv";
import { NOTICE_KEY } from "../sw/push";
import { createHostAlerts } from "./hostAlerts";
import { createAlertsServices, matchesPushKey, type RegistrationLike } from "./pushAlerts";
import { diagLog } from "./diagLog";

type Win = typeof globalThis & { navigator: Navigator & { standalone?: boolean }; Notification?: { readonly permission: string; requestPermission(): Promise<string> } };

/** Withdraw the browser's registration from the previous primary Home after a configuration change. */
export async function retireBrowserPush(push: PushClient): Promise<void> {
  push.pause();
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription === null) return;
    const key = await push.publicKey();
    if (key !== undefined && matchesPushKey(subscription, key)) await push.unregister(subscription.endpoint);
  } catch { /* the registration retains its original lease */ }
}

/** The alerts for this page, or `undefined` where there is no page (tests, workers). `profileCount` is read each time it matters. */
export function browserAlerts(provider: { readonly push: PushClient } | null, profileCount: () => number): AlertsServices | undefined {
  const w = globalThis as Win;
  if (typeof w.navigator === "undefined") return undefined;
  const nav = w.navigator;
  const ua = nav.userAgent;
  const store = (() => { try { return w.localStorage; } catch { return undefined; } })();
  const sw = "serviceWorker" in nav && typeof PushManager !== "undefined" ? { ready: nav.serviceWorker.ready as unknown as Promise<RegistrationLike> } : undefined;
  const keep = {
    get: (k: string) => { try { return store?.getItem(k) ?? null; } catch { return null; } },
    set: (k: string, v: string) => { try { store?.setItem(k, v); } catch { /* the choice lasts until the page closes only */ } },
    remove: (k: string) => { try { store?.removeItem(k); } catch { /* nothing to remove */ } },
  };
  // The Android app has no Web Push: its host keeps the Home's wake sockets instead (ADR-0364).
  const bridge = hostBridge();
  const services = bridge !== undefined ? createHostAlerts({
    bridge, provider, profileCount, store: keep, text: { ...alertsNotice, listening: alertsListening },
    onHidden: (listener) => { w.document.addEventListener("visibilitychange", () => { if (w.document.visibilityState === "hidden") listener(); }); },
  }) : createAlertsServices({
    provider,
    serviceWorker: sw,
    notification: typeof w.Notification === "undefined" ? undefined : w.Notification,
    store: keep,
    isIos: /iPad|iPhone|iPod/.test(ua) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1),
    standalone: nav.standalone === true || (typeof w.matchMedia === "function" && w.matchMedia("(display-mode: standalone)").matches),
    profileCount,
    saveNotice: async (json) => { await idbKv.set(NOTICE_KEY, json); },
    noticeText: alertsNotice,
  });
  // A browser guest (ADR-0354 decision 5, amended 2026-12-31) gets message alerts from the inviter's Beacon while the place lasts, if that
  // Beacon is new enough. What it would hear about "your Beacon" is said without the word: a guest has none.
  // Finishing setup ends the guest's record at once, but these alerts still speak to the inviter's Beacon until the app connects again with new
  // ones: once a guest's, never a channel list.
  let hosted = browserGuest();
  const guestNow = (): boolean => { const now = browserGuest(); hosted ||= now; return now; };
  const neverChannels = (): boolean => guestNow() || hosted;
  const guestOver = (): boolean => readGuest()?.closesAt !== undefined;
  const guestAvailability = async (): ReturnType<AlertsServices["availability"]> => {
    if (guestOver()) return "unfinished";
    const can = await services.availability();
    if (can !== "ready") return can === "no_home" ? "unfinished" : can;
    return (await provider?.push.guestSupported?.().catch(() => false)) === true ? "ready" : "unfinished";
  };
  const guestEnable = async (o: Parameters<AlertsServices["enable"]>[0]): ReturnType<AlertsServices["enable"]> => {
    if (guestOver()) return "unavailable";
    const r = await services.enable(o);
    return r === "refused" || r === "unreachable" ? "failed" : r;
  };
  // The diagnostic log keeps the outcome word only ("enabled", "denied"), never an address or a token.
  return {
    ...services,
    ...(services.channels === undefined ? {} : { channels: {
      state: async () => (neverChannels() ? "none" : (await services.channels?.state()) ?? "none"),
      // Never sent for a guest: the list itself is what the inviter must not learn.
      set: async (watches) => !neverChannels() && ((await services.channels?.set(watches)) ?? false),
    } }),
    availability: () => (guestNow() ? guestAvailability() : services.availability()),
    enable: async (o) => { const r = await (guestNow() ? guestEnable(o) : services.enable(o)); diagLog.add("notifications", { result: r }); return r; },
    disable: async () => { await services.disable(); diagLog.add("notifications", { result: "off" }); },
  };
}
