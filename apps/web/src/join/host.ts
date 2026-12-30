// The page's way to join on an inviter's service (ADR-0354). Set once by the entry that knows the page's storage and fetch; read by the first-run
// page and the connected shell. Nothing here runs unless an invite or group link with a guest pass was opened.
import { saveRelayUrl, type ProviderEnv } from "../core/providerConfig";
import { groupLinkHost, inviteBeacon, joinOnBeacon, type RedeemOutcome } from "./guest";

export interface JoinHost {
  readonly beacon: (token: string) => string | null;
  /** The same for a group link: its sharer's service and the group's name (ADR-0451). */
  readonly group: (link: string) => { readonly beacon: string; readonly name: string | null } | null;
  readonly join: (beacon: string, pass: string) => Promise<"joined" | RedeemOutcome>;
  /** Stores the inviter's service as this install's service (the secret was already bound to it). */
  readonly save: (beacon: string) => Promise<boolean>;
  readonly reconnect: () => void;
}

let current: JoinHost | undefined;
export const setJoinHost = (h: JoinHost | undefined): void => { current = h; };
export const getJoinHost = (): JoinHost | undefined => current;

export function createJoinHost(env: ProviderEnv, reconnect: () => void): JoinHost {
  const loopback = env.allowLoopbackHttp === true;
  return {
    beacon: (token) => inviteBeacon(token, loopback),
    group: (link) => groupLinkHost(link, loopback),
    join: (beacon, pass) => joinOnBeacon({ indexedDB: env.indexedDB, ...(env.fetch === undefined ? {} : { fetch: env.fetch }), allowLoopbackHttp: loopback }, beacon, pass),
    save: (beacon) => saveRelayUrl(env, beacon).catch(() => false),
    reconnect,
  };
}
