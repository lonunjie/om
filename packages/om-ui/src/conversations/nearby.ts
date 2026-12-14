import type { ReactNode } from "react";

/**
 * The per-contact "find each other on the same Wi-Fi" choice (LAN_RENDEZVOUS_AND_OFFLINE_LOCAL_MODE section 2.1: off by default, per
 * contact, off under Hardened and Maximum Privacy). Core holds the choice and decides whether it may be on; this is only what the
 * UI needs to show it and to ask for a change. The host supplies it, behind a flag that is off in releases, so the row never
 * appears unless a host can actually carry it. Nothing here holds a key, a tag or a route.
 */
export interface NearbyView {
  /** The person turned it on for this contact and Core allows it now. */
  readonly enabled: boolean;
  /** Core would let it be turned on: the protection level allows it and the chat is active. */
  readonly available: boolean;
}

export interface NearbyService {
  /** What this device's browser or system can do (from the `localDelivery` capability row). `partial` is said, not hidden. */
  readonly platform: "available" | "partial" | "unavailable";
  state(conversationId: string): Promise<NearbyView>;
  /** Asks Core for the change and answers with what Core now says (never what was asked for). Rejects when Core could not be reached. */
  set(conversationId: string, on: boolean): Promise<NearbyView>;
  /** Connecting now by passing two codes; absent when the host cannot carry a connection. */
  readonly link?: NearbyLinkService;
}

/**
 * Connecting two devices on the same Wi-Fi by passing two codes between the screens (ADR-0158 section 3: the sealed offer and
 * answer go by QR or copy and paste; ADR-0325). One person shows a code and the other reads it, then the other way round. The
 * codes are sealed by Core for this contact only: a code from anyone else, or an old one, is refused. Nothing here holds a key.
 */
export type NearbyLinkFailure = "wrong_code" | "connection" | "not_allowed";
export type NearbyLinkStep =
  /** Show this code to the other person (as a QR code and as text to copy). */
  | { readonly kind: "show"; readonly code: string }
  | { readonly kind: "connected" }
  | { readonly kind: "failed"; readonly reason: NearbyLinkFailure };

export interface NearbyLinkAttempt {
  /** Each step in order: the code to show (once), then `connected` or `failed`, always last. Steps already reached are replayed. */
  onStep(cb: (step: NearbyLinkStep) => void): void;
  /** The code read from the other person's screen. False when the text is not a code at all, so the person can try again. */
  give(code: string): boolean;
  /** Stops the attempt; no step follows. Does nothing once connected. */
  cancel(): void;
}

export interface NearbyLinkService {
  /** `show`: this device shows its code first. `scan`: this device reads the other person's code first. */
  start(conversationId: string, first: "show" | "scan"): NearbyLinkAttempt;
  /** Draws a code as a QR code; null when it does not fit one (the text is still there to copy). */
  readonly renderQr?: (code: string) => ReactNode;
  /** Opens the camera and reads one QR code; null when the person closed it. */
  readonly scanQr?: () => Promise<string | null>;
}
