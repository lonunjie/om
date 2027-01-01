// SPDX-License-Identifier: MPL-2.0
// The host route for the sealed LAN offer and answer (ADR-0158 section 3: copy and paste or QR; ADR-0325). It turns one
// "Connect now" attempt of the contact sheet into a `Signaller` for `LocalLinkService.open`: the envelope this device seals is
// shown as a code, and the code read from the other screen is the envelope it receives. Core seals and opens both for this
// contact only, so a code from anyone else, an old one or one for another attempt is refused by Core, not judged here.
// The code is the envelope's bytes in base64url behind a short prefix: a third shorter than hex, so a usual offer fits one
// QR code. Nothing here holds a key, guesses a route or retries by itself.
import type { NearbyLinkAttempt, NearbyLinkFailure, NearbyLinkService, NearbyLinkStep } from "../../../../../packages/om-ui/src/conversations/nearby";
import { LanSessionError, type SessionPeer } from "../../../../../packages/om-core-wasm/src/lan-session";
import type { LocalLink, LocalLinkBytes, LocalLinkService } from "./local-link";

/** Every code starts with this, so a pasted link, message or empty clipboard is told apart from a code at once. */
export const CODE_PREFIX = "OMWIFI1:";

export function encodeCode(envelopeHex: string): string {
  const bytes = envelopeHex.match(/../gu)?.map((h) => Number.parseInt(h, 16)) ?? [];
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return CODE_PREFIX + btoa(bin).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

/** The envelope hex, or null when the text is not a code (spaces and line breaks from copying are ignored). */
export function decodeCode(text: string): string | null {
  const t = text.replace(/\s+/gu, "");
  if (!t.startsWith(CODE_PREFIX)) return null;
  const body = t.slice(CODE_PREFIX.length);
  if (body === "" || !/^[A-Za-z0-9_-]+$/u.test(body) || body.length % 4 === 1) return null;
  try {
    const bin = atob(body.replace(/-/gu, "+").replace(/_/gu, "/") + "=".repeat((4 - (body.length % 4)) % 4));
    return Array.from(bin, (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

export interface NearbyLinkOptions {
  readonly localLink: Pick<LocalLinkService, "open">;
  /** A fresh `om-lan-v1` peer for each attempt (`createLanPeer(browserLanEnvironment())`). */
  readonly newPeer: () => SessionPeer<LocalLinkBytes>;
  /** The channel is open: the host hands `link.rest` to its other drivers (direct transfer, typing). */
  readonly onLink?: (conversationId: string, link: LocalLink) => void;
  /** This device has no 1:1 session with the contact (ADR-0323 rule 3). False when the host cannot tell. */
  readonly needSession?: (conversationId: string) => boolean;
  readonly renderQr?: NearbyLinkService["renderQr"];
  readonly scanQr?: NearbyLinkService["scanQr"];
}

class Abandoned extends Error {}

export function createNearbyLinkService(o: NearbyLinkOptions): NearbyLinkService {
  function start(conversationId: string, first: "show" | "scan"): NearbyLinkAttempt {
    const steps: NearbyLinkStep[] = [];
    const listeners: ((s: NearbyLinkStep) => void)[] = [];
    let over = false;
    let waiting: { resolve: (hex: string) => void; reject: (e: Error) => void } | null = null;
    let given: string | null = null;
    const emit = (s: NearbyLinkStep): void => {
      if (over) return;
      if (s.kind !== "show") over = true;
      steps.push(s);
      for (const l of listeners) l(s);
    };
    const peer = o.newPeer();
    const signaller = {
      send: (hex: string): Promise<void> => { emit({ kind: "show", code: encodeCode(hex) }); return Promise.resolve(); },
      receive: (): Promise<string> => {
        if (given !== null) { const g = given; given = null; return Promise.resolve(g); }
        return new Promise<string>((resolve, reject) => { waiting = { resolve, reject }; });
      },
    };
    const fail = (reason: NearbyLinkFailure): void => { emit({ kind: "failed", reason }); };
    void o.localLink.open(conversationId, {
      role: first === "show" ? "initiate" : "respond", signaller, peer,
      needSession: o.needSession?.(conversationId) === true,
    }).then((link) => {
      if (link === null) { peer.close(); fail("not_allowed"); return; }
      if (over) { link.rest.close(); return; }
      o.onLink?.(conversationId, link);
      emit({ kind: "connected" });
    }, (e: unknown) => {
      if (e instanceof Abandoned) return;
      fail(e instanceof LanSessionError ? "wrong_code" : "connection");
    });
    return {
      onStep(cb) {
        listeners.push(cb);
        for (const s of steps) cb(s);
      },
      give(code) {
        if (over) return false;
        const hex = decodeCode(code);
        if (hex === null) return false;
        const w = waiting;
        if (w !== null) { waiting = null; w.resolve(hex); } else given = hex;
        return true;
      },
      cancel() {
        if (over) return;
        over = true;
        const w = waiting;
        waiting = null;
        w?.reject(new Abandoned("cancelled"));
        peer.close();
      },
    };
  }
  return {
    start,
    ...(o.renderQr === undefined ? {} : { renderQr: o.renderQr }),
    ...(o.scanQr === undefined ? {} : { scanQr: o.scanQr }),
  };
}
