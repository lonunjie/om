// SPDX-License-Identifier: MPL-2.0
// Client side of the optional push wake (om.relay.push.v1, ADR-0210). One browser push endpoint is registered at the person's own Home for
// every mailbox this install holds there, so the Home can send that endpoint an empty wake when something arrives and nobody is connected.
// The receive capability travels as the bearer and the owner's admission secret in its header; the endpoint is the only thing in the body.
import { FEATURES, PUSH_PATHS, WATCH_PATH, fromBase64Url, parsePushRequest, WAKE_SUBPROTOCOL, encodeWakeAuth, wakeLabel, type Watch } from "@om/home-wire";
import { exchange, type HttpOptions } from "./http";

/** Why a registration did not (fully) happen, in the words the screen needs. */
export type PushRefusal = "unsupported" | "refused" | "full" | "unreachable";

export interface PushRegistration {
  readonly registered: number;
  readonly failed: number;
  /** Set when nothing was registered although something was to be: the reason of the first failure. */
  readonly reason: PushRefusal | undefined;
}

/** What a host that listens while the page is closed needs for one mailbox (ADR-0364): exactly what the page sends itself. */
export interface BackgroundSocket {
  readonly url: string;
  readonly protocols: readonly string[];
  /** The first frame; it carries the mailbox's receive capability. */
  readonly auth: Uint8Array;
}

export interface PushClient {
  /**
   * The wake sockets of every mailbox held here that is not muted, at most 16; `undefined` when the Home has no wake channel.
   */
  background?(): Promise<readonly BackgroundSocket[] | undefined>;
  /** The Home advertises om.relay.push.v1. */
  supported(): Promise<boolean>;
  /** The Home also takes a hosted guest's registration (om.relay.push.guest.v1); an older one does not. */
  guestSupported?(): Promise<boolean>;
  /** The Home's public signing key (65-byte P-256 point), the `applicationServerKey` of the browser subscription; `undefined` when unavailable or malformed. */
  publicKey(): Promise<Uint8Array | undefined>;
  /** Registers `endpoint` for every mailbox held here and for each one opened while enabled. */
  register(endpoint: string, allowed?: () => boolean): Promise<PushRegistration>;
  /** Stop scheduling puts. Existing registrations retain their original lease. */
  pause(): void;
  /** Removes `endpoint` from every mailbox held here. Never throws; a Home that is unreachable forgets it when the registration lapses. */
  unregister(endpoint: string): Promise<void>;
  /** A mailbox was just opened: registers the kept endpoint for it, if any and not quiet. Never throws. */
  opened(mailbox: string, receiveCap: Uint8Array): void;
  /**
   * The mailboxes of muted chats (ADR-0311, lowercase hex): the kept endpoint is removed from each newly quiet one held here and put back
   * on each one that is no longer quiet; later registrations skip them. Never throws.
   */
  quiet(mailboxes: ReadonlySet<string>): Promise<void>;
  /**
   * Asks the Home to look at these channel pages and wake `endpoint` when one grows (ADR-0365 amendment); an empty list ends it.
   * `unsupported`: the Home cannot, for example an older one.
   */
  watch?(endpoint: string, watches: readonly Watch[]): Promise<PushRefusal | undefined>;
  watchSupported?(): Promise<boolean>;
}

export interface MailboxCap { readonly mailbox: string; readonly cap: Uint8Array }

export interface PushClientOptions {
  readonly base: string;
  readonly http: HttpOptions;
  /** Every mailbox held at this Home (lowercase hex) with its receive capability. */
  readonly receiveCaps: () => Promise<readonly MailboxCap[]>;
  /** The Home's advertised features, or `undefined` when its capabilities cannot be read. */
  readonly features: () => Promise<readonly unknown[] | undefined>;
}

const JSON_HEADERS = { "content-type": "application/json" } as const;

const WAKE_PATH = "/v1/relay/wake";

export function createPushClient(opts: PushClientOptions): PushClient {
  let kept: { endpoint: string; allowed: () => boolean } | undefined;
  let revision = 0;
  let quieted: ReadonlySet<string> = new Set();
  const pause = (): void => { revision++; kept = undefined; };
  const supported = async (): Promise<boolean> => (await opts.features())?.includes(FEATURES.relayPush) === true;
  const bodyOf = (endpoint: string): Uint8Array => new TextEncoder().encode(JSON.stringify({ endpoint }));

  const remove = (endpoint: string, cap: Uint8Array): Promise<unknown> =>
    exchange(opts.http, `${opts.base}${PUSH_PATHS.subscription}`, { method: "DELETE", body: bodyOf(endpoint), bearer: cap, headers: JSON_HEADERS }).catch(() => undefined);

  const refusal = (r: Exclude<Awaited<ReturnType<typeof exchange>>, { kind: "ok" }>): PushRefusal => {
    if (r.kind === "network") return "unreachable";
    if (r.kind === "home") return r.error.name === "quota" || r.error.name === "rate_limited" ? "full" : "refused";
    return r.status === 429 ? "full" : r.status === 404 ? "unsupported" : "unreachable";
  };

  async function put(endpoint: string, cap: Uint8Array): Promise<PushRefusal | undefined> {
    const r = await exchange(opts.http, `${opts.base}${PUSH_PATHS.subscription}`, { method: "PUT", body: bodyOf(endpoint), bearer: cap, headers: JSON_HEADERS });
    return r.kind === "ok" ? undefined : refusal(r);
  }

  return {
    supported,
    async guestSupported() { return (await opts.features())?.includes(FEATURES.relayPushGuest) === true; },
    async watchSupported() { return (await opts.features())?.includes(FEATURES.relayWatch) === true; },
    async watch(endpoint, watches) {
      if (!(await opts.features())?.includes(FEATURES.relayWatch)) return "unsupported";
      const r = await exchange(opts.http, `${opts.base}${WATCH_PATH}`, { method: "PUT", body: new TextEncoder().encode(JSON.stringify({ endpoint, watches })), headers: JSON_HEADERS });
      return r.kind === "ok" ? undefined : refusal(r);
    },
    async background() {
      if (!(await opts.features())?.includes(FEATURES.relayWake)) return undefined;
      const url = `${opts.base.replace(/^http/, "ws")}${WAKE_PATH}`;
      return (await opts.receiveCaps()).filter((c) => !quieted.has(c.mailbox)).slice(0, 16)
        .map(({ cap }) => ({ url, protocols: [WAKE_SUBPROTOCOL, wakeLabel(cap.subarray(0, 16))], auth: encodeWakeAuth({ cap }) }));
    },
    async publicKey() {
      const r = await exchange(opts.http, `${opts.base}${PUSH_PATHS.key}`, { method: "GET" });
      if (r.kind !== "ok") return undefined;
      try {
        const k = (JSON.parse(new TextDecoder().decode(r.body)) as { key?: unknown }).key;
        if (typeof k !== "string") return undefined;
        const raw = fromBase64Url(k);
        return raw.length === 65 && raw[0] === 4 ? raw : undefined;
      } catch { return undefined; }
    },
    async register(endpoint, allowed = () => true) {
      const current = ++revision;
      if (parsePushRequest(JSON.stringify({ endpoint })) === undefined || !(await supported())) return { registered: 0, failed: 0, reason: "unsupported" };
      if (revision !== current || !allowed()) return { registered: 0, failed: 0, reason: undefined };
      kept = { endpoint, allowed };
      let registered = 0, failed = 0;
      let reason: PushRefusal | undefined;
      for (const { mailbox, cap } of await opts.receiveCaps()) {
        if (revision !== current || !allowed()) break;
        if (quieted.has(mailbox)) continue;
        const r = await put(endpoint, cap);
        if (r === undefined) registered++; else { failed++; reason ??= r; }
      }
      return { registered, failed, reason: registered === 0 ? reason : undefined };
    },
    pause,
    async unregister(endpoint) {
      pause();
      if (!(await supported())) return;
      for (const { cap } of await opts.receiveCaps()) await remove(endpoint, cap);
    },
    opened(mailbox, cap) {
      const e = kept;
      if (e?.allowed() && !quieted.has(mailbox)) void put(e.endpoint, cap).catch(() => undefined);
    },
    async quiet(mailboxes) {
      const before = quieted;
      quieted = new Set(mailboxes);
      const e = kept;
      if (e === undefined || !e.allowed()) return;
      try {
        if (!(await supported())) return;
        for (const { mailbox, cap } of await opts.receiveCaps()) {
          if (kept !== e) return; // paused or registered again meanwhile: that pass decides
          const now = quieted.has(mailbox);
          if (now && !before.has(mailbox)) await remove(e.endpoint, cap);
          else if (!now && before.has(mailbox) && e.allowed()) await put(e.endpoint, cap).catch(() => undefined);
        }
      } catch { /* the next start registers again with the quiet set */ }
    },
  };
}
