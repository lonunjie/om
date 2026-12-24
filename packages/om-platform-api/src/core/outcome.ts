// Stable outcome classes (UI_CORE_PLATFORM_CONTRACT.md). Provider-neutral; never free provider text.
export type RejectReason =
  | "invalid"
  | "unsupported"
  | "unauthorized"
  | "revoked"
  | "expired"
  | "stale_state"
  | "conflict"
  | "policy_denied"
  | "quota"
  | "rate_limited"
  | "integrity_failure"
  | "unavailable"
  | "not_found"
  /** One file is bigger than the delivery service takes. Said before anything is sent; an exact retry cannot succeed. */
  | "too_large"
  /** The contact is recovering their account (ADR-0190 section 5): this kind of message (a file, a place) is not kept for later, and a text past the hold limit is not either. A plain text is kept and shown as waiting (D131). */
  | "peer_recovering"
  /** The Beacon runs a release that cannot admit another device (ADR-0377): it has to be updated first. */
  | "beacon_too_old"
  /** Only the device that set the Beacon up can admit another to it (ADR-0377). */
  | "not_beacon_owner";

export type UserActionCode = "authorize_with_device" | "confirm_security_change" | "reauthenticate" | "update_client";

export type OutcomeClass =
  | { readonly kind: "Committed" }
  | { readonly kind: "PendingAuthorization" }
  | { readonly kind: "PendingNetwork" }
  | { readonly kind: "PendingReconciliation" }
  | { readonly kind: "NeedsUserAction"; readonly action: UserActionCode }
  | { readonly kind: "Rejected"; readonly reason: RejectReason };

export type TerminalOutcome = Extract<OutcomeClass, { kind: "Committed" | "Rejected" }>;

export const isTerminalOutcome = (o: OutcomeClass): o is TerminalOutcome => o.kind === "Committed" || o.kind === "Rejected";
