// SPDX-License-Identifier: MPL-2.0
// Signing in to Google for the person's Drive (ADR-0428). No Google script runs in the app and there is no secret or lasting
// token: a separate window goes to Google, comes back to this app's address with an access token that lasts an hour, hands
// it to the waiting window over a same-origin channel and closes. The window is separate so the app stays open and unlocked.

export const DRIVE_CHANNEL = "om-drive-sign-in";
const STATE_PREFIX = "drive~";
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
  readonly open: (url: string) => unknown;
  readonly channel: () => Pick<BroadcastChannel, "addEventListener" | "close">;
  readonly now?: () => number;
}

const browser: SignInPorts = {
  open: (url) => window.open(url, "_blank", "popup,width=520,height=680"),
  channel: () => new BroadcastChannel(DRIVE_CHANNEL),
};

/**
 * Must be called straight from a press, or the browser blocks the window. Null when the person said no, the window was
 * blocked, or nothing came back in ten minutes.
 */
export function signInDrive(profile: DriveProfile, ports: SignInPorts = browser): Promise<DriveGrant | null> {
  const state = STATE_PREFIX + Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, "0")).join("");
  const url = new URL(profile.authorizeUrl);
  url.search = new URLSearchParams({ client_id: profile.clientId, redirect_uri: profile.redirectUri, response_type: "token", scope: SCOPE, state }).toString();
  const channel = ports.channel();
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const done = (grant: DriveGrant | null): void => {
      clearTimeout(timer);
      channel.close();
      resolve(grant);
    };
    channel.addEventListener("message", (e) => {
      const m = (e as MessageEvent<ReturnMessage | null>).data;
      if (m?.state !== state) return;
      done(m.token && m.expiresIn ? { token: m.token, expiresAt: (ports.now?.() ?? Date.now()) + m.expiresIn * 1000 } : null);
    });
    timer = setTimeout(() => { done(null); }, WAIT_MS);
    if (ports.open(url.href) === null) done(null);
  });
}

/** What a page load brings back from Google, or null when it is not that. */
export function driveReturn(href: string): ReturnMessage | null {
  let hash: string;
  try { hash = new URL(href).hash.slice(1); } catch { return null; }
  const q = new URLSearchParams(hash);
  const state = q.get("state");
  if (state === null || !state.startsWith(STATE_PREFIX) || !(q.has("access_token") || q.has("error"))) return null;
  const token = q.get("access_token");
  const expiresIn = Number(q.get("expires_in"));
  return token && Number.isFinite(expiresIn) && expiresIn > 0 ? { state, token, expiresIn } : { state };
}

/**
 * At start-up, before anything reads the address: when this load is Google's answer, take the token out of the address and
 * out of the history, hand it to the waiting window and say so. The caller then shows no app in this window.
 */
export function handleDriveReturn(
  href: string,
  replace: (url: string) => void,
  channel: () => Pick<BroadcastChannel, "postMessage" | "close"> = () => new BroadcastChannel(DRIVE_CHANNEL),
): boolean {
  const message = driveReturn(href);
  if (!message) return false;
  replace(new URL(href).pathname);
  const c = channel();
  c.postMessage(message);
  c.close();
  return true;
}

/** Ends the grant at Google. The answer cannot be read from a browser, and a token not revoked ends within the hour. */
export async function revokeDrive(profile: DriveProfile, token: string, send: typeof fetch = (...a) => fetch(...a)): Promise<void> {
  try {
    await send(profile.revokeUrl, { method: "POST", mode: "no-cors", credentials: "omit", referrerPolicy: "no-referrer", body: new URLSearchParams({ token }) });
  } catch { /* offline */ }
}
