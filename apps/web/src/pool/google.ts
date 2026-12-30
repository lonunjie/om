// SPDX-License-Identifier: MPL-2.0
// Signing in to Google for the person's Drive (ADR-0428). No Google script runs in the app and there is no secret or lasting
// token: a separate window goes to Google, comes back to this app's address with an access token that lasts an hour, hands
// it to the waiting window over a same-origin channel and closes. The window is separate so the app stays open and unlocked.
// In the Android app the "window" is a tab of the person's own browser (ADR-0364): the page it comes back to offers to open
// the app again, and the app hands that address to the page that was waiting.
import type { HostBridge } from "@om/web-platform";
import { APP_PACKAGE, APP_STATE_PREFIX } from "../core/appReturn";

export const DRIVE_CHANNEL = "om-drive-sign-in";
const STATE_PREFIX = "drive~";
/** `state` of a sign-in begun inside the Android app; the host looks for it (SignInTab.java). */
const APP_DRIVE_PREFIX = APP_STATE_PREFIX + STATE_PREFIX;
/** The files OM makes and nothing else (ADR-0428). A scope's name, not an address anything calls. */
// eslint-disable-next-line no-restricted-syntax
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const WAIT_MS = 10 * 60_000;

export interface DriveProfile {
  readonly clientId: string;
  readonly authorizeUrl: string;
  readonly revokeUrl: string;
  readonly apiUrl: string;
  /** This app's address, exactly as registered with Google. */
  readonly redirectUri: string;
}

export interface DriveGrant {
  readonly token: string;
  /** Unix milliseconds. */
  readonly expiresAt: number;
}

type ReturnMessage = { readonly state: string; readonly token?: string; readonly expiresIn?: number };

export interface DriveEnv {
  readonly VITE_OM_GOOGLE_CLIENT_ID?: string | undefined;
  readonly VITE_OM_GOOGLE_AUTHORIZE_URL?: string | undefined;
  readonly VITE_OM_GOOGLE_REVOKE_URL?: string | undefined;
  readonly VITE_OM_GOOGLE_API_URL?: string | undefined;
}

/** Undefined where this build has no Google client ID or an endpoint is missing: Drive is then not offered. */
export function driveProfile(env: DriveEnv, origin: string): DriveProfile | undefined {
  const https = (v: string | undefined): string | undefined => {
    try { return new URL(v?.trim() ?? "").protocol === "https:" ? v?.trim().replace(/\/$/, "") : undefined; } catch { return undefined; }
  };
  const clientId = env.VITE_OM_GOOGLE_CLIENT_ID?.trim();
  const authorizeUrl = https(env.VITE_OM_GOOGLE_AUTHORIZE_URL);
  const revokeUrl = https(env.VITE_OM_GOOGLE_REVOKE_URL);
  const apiUrl = https(env.VITE_OM_GOOGLE_API_URL);
  if (!clientId || !authorizeUrl || !revokeUrl || !apiUrl) return undefined;
  return { clientId, authorizeUrl, revokeUrl, apiUrl, redirectUri: `${origin}/` };
}

export interface SignInPorts {
  /** The start of `state`: it says where the answer has to go. */
  readonly statePrefix: string;
  /** Opens Google's page. False when it could not. Must open before anything is awaited. */
  readonly open: (url: string) => Promise<boolean>;
  /** Calls `on` with each answer that arrives; returns the function that stops listening. */
  readonly listen: (on: (message: ReturnMessage) => void) => () => void;
  readonly now?: () => number;
}

export const browserSignInPorts = (channel: () => Pick<BroadcastChannel, "addEventListener" | "close"> = () => new BroadcastChannel(DRIVE_CHANNEL)): SignInPorts => ({
  statePrefix: STATE_PREFIX,
  open: (url) => Promise.resolve(window.open(url, "_blank", "popup,width=520,height=680") !== null),
  listen: (on) => {
    const c = channel();
    c.addEventListener("message", (e) => {
      const m = (e as MessageEvent<ReturnMessage | null>).data;
      if (m) on(m);
    });
    return () => { c.close(); };
  },
});

export const appSignInPorts = (host: HostBridge): SignInPorts => ({
  statePrefix: APP_DRIVE_PREFIX,
  open: (url) => host.request("signIn.open", { url }).then(() => true, () => false),
  listen: (on) => host.on("signIn.return", () => {
    void host.request("signIn.take").then((r) => {
      const m = typeof r.url === "string" ? driveReturn(r.url) : null;
      if (m) on(m);
    }).catch(() => undefined);
  }),
});

/** One sign-in waits at a time: a second press gives up the first, so an answer is never taken by the wrong one. */
let giveUp: (() => void) | undefined;

/**
 * Must be called straight from a press, or the browser blocks the window. Null when the person said no, the window was
 * blocked, or nothing came back in ten minutes.
 */
export function signInDrive(profile: DriveProfile, ports: SignInPorts = browserSignInPorts()): Promise<DriveGrant | null> {
  giveUp?.();
  const state = ports.statePrefix + Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, "0")).join("");
  const url = new URL(profile.authorizeUrl);
  url.search = new URLSearchParams({ client_id: profile.clientId, redirect_uri: profile.redirectUri, response_type: "token", scope: SCOPE, state }).toString();
  return new Promise((resolve) => {
    let over = false;
    let stop: (() => void) | undefined = undefined;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const done = (grant: DriveGrant | null): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      stop?.();
      resolve(grant);
    };
    stop = ports.listen((m) => {
      if (m.state !== state) return;
      done(m.token && m.expiresIn ? { token: m.token, expiresAt: (ports.now?.() ?? Date.now()) + m.expiresIn * 1000 } : null);
    });
    giveUp = () => { done(null); };
    timer = setTimeout(() => { done(null); }, WAIT_MS);
    void ports.open(url.href).then((opened) => { if (!opened) done(null); });
  });
}

/** What an address brings back from Google, or null when it is not that. */
export function driveReturn(href: string): ReturnMessage | null {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  // Google answers in the fragment. The Android app gets it back as a query, the one part an intent address can carry.
  let q = new URLSearchParams(u.hash.slice(1));
  let state = q.get("state");
  if (state === null) {
    q = new URLSearchParams(u.search);
    state = q.get("state");
    if (!state?.startsWith(APP_DRIVE_PREFIX)) return null;
  }
  if (!(state.startsWith(STATE_PREFIX) || state.startsWith(APP_DRIVE_PREFIX)) || !(q.has("access_token") || q.has("error"))) return null;
  const token = q.get("access_token");
  const expiresIn = Number(q.get("expires_in"));
  return token && Number.isFinite(expiresIn) && expiresIn > 0 ? { state, token, expiresIn } : { state };
}

/** The address that takes this answer back into the Android app, and only into it (`package`). */
const appAddress = (href: string, m: ReturnMessage): string => {
  const u = new URL(href);
  const q = new URLSearchParams({ state: m.state, ...(m.token && m.expiresIn ? { access_token: m.token, expires_in: String(m.expiresIn) } : { error: "access_denied" }) });
  return `intent://${u.host}${u.pathname}?${q.toString()}#Intent;scheme=https;package=${APP_PACKAGE};end`;
};

/**
 * At start-up, before anything reads the address: when this load is Google's answer, take the token out of the address and
 * out of the history. In the sign-in window, hand it to the waiting one ("window": show no app here). In the browser, for
 * the Android app, give the address that opens the app with it. Inside the app there is nothing to do: the host hands a
 * return to the waiting page itself, and one that arrives by loading the app has no one waiting.
 */
export function handleDriveReturn(
  href: string,
  inApp: boolean,
  replace: (url: string) => void,
  channel: () => Pick<BroadcastChannel, "postMessage" | "close"> = () => new BroadcastChannel(DRIVE_CHANNEL),
): { readonly kind: "window" } | { readonly kind: "app"; readonly url: string } | undefined {
  const message = driveReturn(href);
  if (!message) return undefined;
  replace(new URL(href).pathname);
  if (inApp) return undefined;
  if (message.state.startsWith(APP_DRIVE_PREFIX)) return { kind: "app", url: appAddress(href, message) };
  const c = channel();
  c.postMessage(message);
  c.close();
  return { kind: "window" };
}

/** Ends the grant at Google. The answer cannot be read from a browser, and a token not revoked ends within the hour. */
export async function revokeDrive(profile: DriveProfile, token: string, send: typeof fetch = (...a) => fetch(...a)): Promise<void> {
  try {
    await send(profile.revokeUrl, { method: "POST", mode: "no-cors", credentials: "omit", referrerPolicy: "no-referrer", body: new URLSearchParams({ token }) });
  } catch { /* offline */ }
}
