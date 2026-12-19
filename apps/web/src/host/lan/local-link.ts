// SPDX-License-Identifier: MPL-2.0
// The host side of the LAN key fetch (ADR-0321, host policy in ADR-0323). Two things only:
//  - Grants: for a contact whose "find each other on the same Wi-Fi" choice is on, Core issues a fetch capability and sends it
//    inside the encrypted 1:1 conversation (in-session kind 21). At most one per contact per day from this host, 7 days long.
//    A contact with the choice off gets none; there is no new setting.
//  - Channels: when an `om-lan-v1` channel to that contact is open (or the host opens one with its own signal route), the key
//    fetch is bound to it, the contact gets a fresh grant, and, when the host says this device has no session with them, the
//    held grant is used once to start the session from a LAN-fetched bundle.
//  - Messages (ADR-0336): on that channel, 1:1 messages waiting for the contact go as the sealed envelopes the Home deposit
//    carries, when the channel opens and after each change in Core; envelopes that arrive are opened by Core on the ordinary
//    receive path. The Home deposit is still sent. Every other frame (files, typing) goes on to the host's drivers as `rest`.
// Authority, sealing, verification and the session start stay in Core. Grants survive a restart on both sides in the encrypted
// profile record (ADR-0334); Core sends nothing on a refresh while the contact still has an unused grant issued within a day.
import { captureProfileContext, type ProfileExecutionContext } from "@om/platform-api";
import {
  attachLanAsyncKey, type LanAsyncKeyChannel, type LanAsyncKeySessionResult,
} from "../../../../../packages/om-core-wasm/src/lan-async-key-transfer";
import { attachLanDelivery } from "../../../../../packages/om-core-wasm/src/lan-delivery";
import { lanInitiate, lanRespond, type SessionPeer, type Signaller } from "../../../../../packages/om-core-wasm/src/lan-session";
import type { ScopeEngines } from "../../../../../packages/om-core-wasm/src/scope-engines";
import type { WasmCore } from "../../../../../packages/om-core-wasm/src/wasm";

/** The longest grant Core accepts (ADR-0321 rule 2). */
export const GRANT_DAYS = 7;
/** A contact gets at most one new grant per this many milliseconds from this host while nothing restarts. */
export const GRANT_EVERY_MS = 24 * 60 * 60 * 1000;

/** What the service needs of an open channel; `LanDataChannel` of `@om/web-platform/lan` satisfies it. */
export interface LocalLinkBytes {
  send(bytes: Uint8Array): void;
  canSend(): boolean;
  onDrain(cb: () => void): void;
  onMessage(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

export interface LocalLinkServiceOptions {
  readonly ctx: ProfileExecutionContext;
  /** The key fetch also moves its reply through `lanTransfer`. */
  readonly engines: ScopeEngines;
  readonly core: Pick<WasmCore, "call">;
  /** The runtime's `runEngineStep` for this profile: the grant and the session start are made durable and sent through it. */
  readonly runStep: <T>(call: () => T) => Promise<T>;
  /** Lowercase hex SHA-256, synchronous (`sha256Hex` of `@om/web-platform/lan`). */
  readonly sha256: (bytes: Uint8Array) => string;
  /** Milliseconds since the epoch. */
  readonly now?: () => number;
  /** Replaceable in tests. */
  readonly attach?: typeof attachLanAsyncKey;
  /** Core's change signal for this profile (the runtime's `onChange`): waiting messages are offered on open channels after
   *  each change. Absent, they are offered only when a channel opens. */
  readonly onCoreChange?: (listener: () => void) => () => void;
}

export interface LocalLink {
  /** The rest of the channel, for the host's other drivers (`lanDirectChannel`, typing): frames the key fetch did not take. */
  readonly rest: LocalLinkBytes;
  /** Uses a held grant once to start the session from the contact's bundle; `null` when none is held or it did not work. */
  startSession(): Promise<LanAsyncKeySessionResult | null>;
}

export interface OpenLinkOptions {
  readonly role: "initiate" | "respond";
  /** Fresh for each attempt; only the initiator names it. A random 16-byte id when left out. */
  readonly sessionId?: string;
  /** The host's route for the sealed offer and answer (copy and paste, QR, a shared screen). */
  readonly signaller: Signaller;
  /** A new `om-lan-v1` peer (`createLanPeer` of `@om/web-platform/lan`). */
  readonly peer: SessionPeer<LocalLinkBytes>;
  /** This device has no 1:1 session with the contact, so the held grant should be used once the channel opens. */
  readonly needSession?: boolean;
}

export interface LocalLinkService {
  /** Sends a grant inside the conversation when the contact's choice is on and none went out from here in the last day.
   *  True when one was sent. Never throws: a refusal just means no grant. */
  offerGrant(conversationId: string): Promise<boolean>;
  /** `offerGrant` for each conversation the host knows (at start, after a restart voided every grant). */
  refresh(conversationIds: readonly string[]): Promise<void>;
  /** A channel to this contact is open: binds the key fetch on it and sends the contact a grant. */
  attach(conversationId: string, channel: LocalLinkBytes, opts?: { readonly needSession?: boolean }): LocalLink;
  /** Opens the channel with the host's signal route and attaches it. Refused (`null`) when the contact's choice is off. */
  open(conversationId: string, o: OpenLinkOptions): Promise<LocalLink | null>;
  /** The contact's choice was turned off, or they were blocked: no more grants from here. Core drops what it holds itself. */
  forget(conversationId: string): void;
}

/** Core's answer to "does this device lack a 1:1 session with the contact" (ADR-0323 rule 3); false when Core refuses or
 *  cannot be reached, so a held grant is never spent on a guess. */
export function needsSession(engines: Pick<ScopeEngines, "lanAsyncKey">, ctx: ProfileExecutionContext, conversationId: string): boolean {
  try {
    const r = engines.lanAsyncKey.needsSession(ctx, conversationId);
    return !("refused" in r) && r.needsSession;
  } catch {
    return false;
  }
}

function freshSessionId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function createLocalLinkService(o: LocalLinkServiceOptions): LocalLinkService {
  const ctx = captureProfileContext(o.ctx.profileId, o.ctx.generation);
  const now = o.now ?? Date.now;
  const attach = o.attach ?? attachLanAsyncKey;
  const lastGrant = new Map<string, number>();
  const enabled = (id: string): boolean => {
    try { return o.engines.lanNearby.state(ctx, id).enabled; } catch { return false; }
  };

  async function offerGrant(id: string): Promise<boolean> {
    if (!enabled(id)) return false;
    const t = now();
    const last = lastGrant.get(id);
    if (last !== undefined && t - last < GRANT_EVERY_MS) return false;
    lastGrant.set(id, t); // claimed before the await, so two callers never send two
    const expiresAt = Math.floor(t / 1000) + GRANT_DAYS * 24 * 60 * 60;
    try {
      const r = await o.runStep(() => o.engines.lanAsyncKey.grant(ctx, id, expiresAt));
      if ("refused" in r || !r.sent) {
        lastGrant.delete(id);
        return false;
      }
      return true;
    } catch {
      lastGrant.delete(id);
      return false;
    }
  }

  function bind(id: string, channel: LocalLinkBytes, needSession: boolean): LocalLink {
    let other: ((bytes: Uint8Array) => void) | undefined;
    const early: Uint8Array[] = [];
    const keys: LanAsyncKeyChannel = attach({
      core: o.core, engines: o.engines, ctx, conversationId: id, channel, sha256: o.sha256, runStep: o.runStep,
      onOtherFrame: (bytes) => { delivery.onFrame(bytes); },
    });
    const pass = (bytes: Uint8Array): void => { if (other) other(bytes); else early.push(bytes); };
    const delivery = bindDelivery(id, channel, pass);
    const rest: LocalLinkBytes = {
      send: (b) => { channel.send(b); },
      canSend: () => channel.canSend(),
      onDrain: (cb) => { channel.onDrain(cb); },
      onMessage: (cb) => { other = cb; for (const b of early.splice(0)) cb(b); },
      onClose: (cb) => { channel.onClose(cb); },
      close: () => { channel.close(); },
    };
    void offerGrant(id);
    const startSession = (): Promise<LanAsyncKeySessionResult | null> => keys.startSessionFromHeldGrant().catch(() => null);
    if (needSession) void startSession();
    return { rest, startSession };
  }

  /** Messages on the channel (ADR-0336): takes the frames of message transfers and passes the rest on. */
  function bindDelivery(id: string, channel: LocalLinkBytes, pass: (bytes: Uint8Array) => void): { onFrame(bytes: Uint8Array): void } {
    let handler: ((bytes: Uint8Array) => void) | undefined;
    const d = attachLanDelivery({
      core: o.core, engines: o.engines, ctx, conversationId: id, sha256: o.sha256, runStep: o.runStep, onOtherFrame: pass,
      channel: { send: (b) => { channel.send(b); }, onMessage: (cb) => { handler = cb; } },
    });
    const stop = o.onCoreChange?.(() => { d.push(); });
    if (stop) channel.onClose(stop);
    d.push();
    return { onFrame: (bytes) => { handler?.(bytes); } };
  }

  return {
    offerGrant,
    async refresh(ids) {
      for (const id of ids) await offerGrant(id);
    },
    attach: (id, channel, opts) => bind(id, channel, opts?.needSession === true),
    async open(id, x) {
      if (!enabled(id)) return null;
      const base = { lanSignal: o.engines.lanSignal, ctx, conversationId: id, peer: x.peer, signaller: x.signaller };
      const channel = x.role === "initiate"
        ? await lanInitiate({ ...base, sessionId: x.sessionId ?? freshSessionId() })
        : await lanRespond(base);
      return bind(id, channel, x.needSession === true);
    },
    forget(id) {
      lastGrant.delete(id);
    },
  };
}
