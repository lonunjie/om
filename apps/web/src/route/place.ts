// Where in the app a person is, as a web address. Changing place pushes a history entry, so the phone's Back button,
// the browser's Back/Forward and a reload all do what a person expects; acting inside a place (a sheet, a dialog) does not.
//
//   /                  chats (the root)          /settings/profile        Settings > Profile
//   /chats#<id>        one chat                  /settings/notifications  Settings > Notifications
//   /requests          message requests
//   /communities       your communities and their groups (ADR-0415)
//   /status            statuses (ADR-0405)
//   /calls /people /files   the optional destinations, tabs when the person shows them (ADR-0159)
//   /qr                your QR code and the scanner
//   /settings/<page>/more  a page's less used settings, on a screen of their own (ADR-UIUX-0024)
//   /settings          Settings                  /settings/privacy        Settings > Privacy and safety
//   /safety-code       the safety-code steps     /settings/storage        Settings > Chats and storage
//                                                /settings/devices        Settings > Devices
//                                                /settings/appearance     Settings > Appearance
//                                                /settings/beacon         Settings > Your Beacon
//                                                /settings/help           Settings > Help and about
//                                                /settings/advanced       Settings > Advanced
//
// The pages before ADR-UIUX-0019 (/settings/lock, /recovery, /protection, /backup, /history, /alerts, /delivery, /display,
// /plugins, /delete) still open: each lands on its new page with the section it became, and the bar shows the new address.
//
// A chat's id goes in the fragment, not the path: a fragment never leaves the device, so no host log learns which chat is open.
// Invitation links use `/#invite/<token>` and are read and removed by `invite/pendingInvite.ts` before anything else.
import { useCallback, useSyncExternalStore } from "react";

/** The Settings pages (ADR-UIUX-0019): the profile page, the seven main-list pages and Advanced. */
export type SettingsPage = "menu" | "profile" | "notifications" | "privacy" | "storage" | "devices" | "appearance" | "beacon" | "help" | "advanced";
/** A part of a Settings page: the pages that existed before ADR-UIUX-0019, now headed sections. */
export type SettingsSection = "alerts" | "lock" | "protection" | "recovery" | "backup" | "history" | "devices" | "display" | "delivery" | "help" | "madeOf" | "support" | "about" | "plugins" | "diagnostics" | "rawEditor" | "beaconSees" | "storageUsed" | "addProfile" | "delete" | "photo" | "pool" | "agent" | "bots";
export type Place =
  | { readonly kind: "chats"; readonly chat: string | null }
  | { readonly kind: "settings"; readonly page: SettingsPage; /** The page's second screen (Tier 2). */ readonly more?: true; /** Only from an old address: the section to bring into view. Never part of the address. */ readonly section?: SettingsSection }
  | { readonly kind: "qr" }
  | { readonly kind: "safety-code" }
  | { readonly kind: "requests" }
  | { readonly kind: "communities" }
  | { readonly kind: "status" }
  | { readonly kind: "calls" }
  | { readonly kind: "people" }
  | { readonly kind: "files" };

export const CHATS: Place = { kind: "chats", chat: null };
const SETTINGS_PATH: Readonly<Record<SettingsPage, string>> = {
  menu: "/settings", profile: "/settings/profile", notifications: "/settings/notifications", privacy: "/settings/privacy", storage: "/settings/storage",
  devices: "/settings/devices", appearance: "/settings/appearance", beacon: "/settings/beacon", help: "/settings/help", advanced: "/settings/advanced",
};
/** Old addresses (before ADR-UIUX-0019) and where each now lives. Links people saved or shared keep working. */
export const LEGACY_SETTINGS: Readonly<Record<string, { readonly page: SettingsPage; readonly section: SettingsSection }>> = {
  "/settings/alerts": { page: "notifications", section: "alerts" },
  "/settings/lock": { page: "privacy", section: "lock" },
  "/settings/protection": { page: "privacy", section: "protection" },
  "/settings/recovery": { page: "privacy", section: "recovery" },
  "/settings/backup": { page: "storage", section: "backup" },
  "/settings/history": { page: "storage", section: "history" },
  "/settings/display": { page: "appearance", section: "display" },
  "/settings/delivery": { page: "beacon", section: "delivery" },
  "/settings/plugins": { page: "advanced", section: "plugins" },
  "/settings/delete": { page: "profile", section: "delete" },
};
const trim = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, "") : p);

export function parsePlace(pathname: string, hash: string): Place {
  const path = trim(pathname);
  for (const page of Object.keys(SETTINGS_PATH) as SettingsPage[]) {
    if (SETTINGS_PATH[page] === path) return { kind: "settings", page };
    if (page !== "menu" && `${SETTINGS_PATH[page]}/more` === path) return { kind: "settings", page, more: true };
  }
  const legacy = LEGACY_SETTINGS[path];
  if (legacy !== undefined) return { kind: "settings", page: legacy.page, section: legacy.section };
  if (path === "/safety-code") return { kind: "safety-code" };
  if (path === "/requests") return { kind: "requests" };
  if (path === "/communities") return { kind: "communities" };
  if (path === "/status") return { kind: "status" };
  if (path === "/calls") return { kind: "calls" };
  if (path === "/people") return { kind: "people" };
  if (path === "/files") return { kind: "files" };
  if (path === "/qr") return { kind: "qr" };
  if (path === "/chats") {
    let id = "";
    try { id = decodeURIComponent(hash.replace(/^#/, "")); } catch { /* a malformed fragment is no chat */ }
    return { kind: "chats", chat: id === "" || id.startsWith("invite/") ? null : id };
  }
  return CHATS; // "/", "/index.html" and anything unknown: the root, never an error page
}

export function placeUrl(place: Place): string {
  switch (place.kind) {
    case "settings": return place.more === true ? `${SETTINGS_PATH[place.page]}/more` : SETTINGS_PATH[place.page];
    case "qr": return "/qr";
    case "safety-code": return "/safety-code";
    case "requests": return "/requests";
    case "communities": return "/communities";
    case "status": return "/status";
    case "calls": return "/calls";
    case "people": return "/people";
    case "files": return "/files";
    case "chats": return place.chat === null ? "/" : `/chats#${encodeURIComponent(place.chat)}`;
  }
}

export const samePlace = (a: Place, b: Place): boolean => placeUrl(a) === placeUrl(b);

/** The tab title for a place. Never a chat name: titles show in task switchers and history lists. */
export const placeTitle = (place: Place, names: { readonly app: string; readonly chats: string; readonly settings: string; readonly safetyCode: string; readonly calls?: string; readonly people?: string; readonly files?: string }): string => {
  const named = place.kind === "calls" || place.kind === "people" || place.kind === "files" ? names[place.kind] : undefined;
  const head = place.kind === "settings" ? names.settings : place.kind === "safety-code" ? names.safetyCode : (named ?? names.chats);
  return `${head} · ${names.app}`;
};

const EVENT = "om:place";
interface HistoryMark { readonly om: number }
const depth = (): number => ((globalThis.history.state as Partial<HistoryMark> | null)?.om ?? 0);

/** Which way the last change of place went, for the arrival motion (shell.css): deeper slides in from the end, back from the start. */
export type Motion = "forward" | "back";
let lastDepth = 0;
const setMotion = (motion: Motion | null): void => {
  const root = (globalThis as Partial<typeof globalThis>).document?.documentElement;
  if (root === undefined) return;
  if (motion === null) delete root.dataset["nav"];
  else root.dataset["nav"] = motion;
};
// Registered before any subscriber, so the direction is set before the new place renders.
if (typeof globalThis.addEventListener === "function") {
  globalThis.addEventListener("popstate", () => {
    const now = depth();
    setMotion(now < lastDepth ? "back" : "forward");
    lastDepth = now;
  });
}

const snapshot = (): string => globalThis.location.pathname + globalThis.location.hash;
const subscribe = (notify: () => void): (() => void) => {
  globalThis.addEventListener("popstate", notify);
  globalThis.addEventListener("hashchange", notify);
  globalThis.addEventListener(EVENT, notify);
  return () => {
    globalThis.removeEventListener("popstate", notify);
    globalThis.removeEventListener("hashchange", notify);
    globalThis.removeEventListener(EVENT, notify);
  };
};

/** Go to a place: a new history entry, or (replace) the current one when the old address should not stay reachable. */
export function navigate(place: Place, opts: { readonly replace?: boolean; readonly motion?: Motion } = {}): void {
  const url = placeUrl(place);
  if (url === snapshot()) return;
  setMotion(opts.motion ?? (opts.replace === true ? null : "forward"));
  try {
    if (opts.replace === true) globalThis.history.replaceState({ om: depth() }, "", url);
    else globalThis.history.pushState({ om: depth() + 1 }, "", url);
  } catch {
    return; // a sandbox that forbids history leaves the person where they are
  }
  lastDepth = depth();
  globalThis.dispatchEvent(new Event(EVENT));
}

/** Back to where the person came from inside the app; when this address was opened directly, to `fallback` instead of out of the app. */
export function goBack(fallback: Place): void {
  if (depth() > 0) globalThis.history.back();
  else navigate(fallback, { replace: true, motion: "back" });
}

export function usePlace(): { readonly place: Place; /** The address as it is in the bar, before it is made canonical. */ readonly raw: string; readonly go: typeof navigate; readonly back: typeof goBack } {
  const addr = useSyncExternalStore(subscribe, snapshot, () => "/");
  const hashAt = addr.indexOf("#");
  const place = parsePlace(hashAt < 0 ? addr : addr.slice(0, hashAt), hashAt < 0 ? "" : addr.slice(hashAt));
  const go = useCallback(navigate, []);
  return { place, raw: addr, go, back: goBack };
}
