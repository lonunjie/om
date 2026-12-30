// Devices, device linking and recovery view models (ACCOUNT_CONTINUITY_AND_CONTROL.md, RECOVERY_AND_BACKUP_POLICY.md).
// Machine codes only: Core decides every state, allowed action and timer; the UI words and renders them.
import type { DeviceId, OperationId } from "./ids";

export type DeviceRole = "control" | "messaging";
/** `quarantined` = suspended (control devices only); `revocation_pending` = permanent removal awaiting authorization. */
export type DeviceStateCode = "active" | "quarantined" | "revocation_pending" | "revoked";
export type LastSeenClass = "now" | "recent" | "this_week" | "this_month" | "long_ago" | "never";
/** Actions Core will accept for a device right now. The UI offers nothing else. */
export type DeviceActionCode = "suspend" | "revoke" | "retry_notice" | "promote" | "revoke_with_approval";
/** Whether a device has been told about the devices added to the account (ADR-0193). `owed`: a notice is owed and not yet acknowledged ("Not told yet"); `held`: the device is paused and will be told when it is active again; `not_set_up`: the approval that added it never reached it, so it holds nothing and can only be removed ("Not set up yet"). */
export type DeviceNoticeState = "told" | "owed" | "held" | "not_set_up";
export type DeviceCautionCode =
  | "suspend_would_freeze" // suspending would leave too few controllers: Core offers removal instead (§9)
  | "last_voting_controller" // the account must never be left without a voting controller (§13)
  | "history_sync_unavailable" // this device cannot share device history (ADR-0156/0157)
  | "long_idle"; // linked long ago and unused (R-166 rule 4)

export interface DeviceSummary {
  readonly id: DeviceId;
  readonly label: string;
  readonly role: DeviceRole;
  readonly state: DeviceStateCode;
  readonly isCurrent: boolean;
  readonly enrolledAt: number;
  readonly lastSeen: LastSeenClass;
  readonly actions: readonly DeviceActionCode[];
  readonly cautions: readonly DeviceCautionCode[];
  readonly noticeState: DeviceNoticeState;
  /** Wall ms of the last try to tell this device, when one was owed and tried. */
  readonly lastAttemptAt?: number;
}

/** AccountControlState condition as Core reports it. Never resolved by the UI or by last-write-wins. */
export type AccountControlStateCode = "normal" | "control_conflict" | "safety_freeze" | "fork_detected";

/** Authenticated, non-suppressible enrollment notice (R-166); the UI renders it on a reserved surface with no dismiss. */
export interface DeviceNoticeView { readonly code: "device_linked" | "agent_connected"; readonly deviceId: DeviceId; readonly label: string; readonly at: number }

export type LinkRequestState = "awaiting_approval" | "pending_authorization" | "approved" | "rejected" | "expired";
/** What the approving (existing) device sees about a device asking to be linked. */
export interface LinkRequestView {
  readonly requestId: string;
  /** The RequestDeviceLink operation that produced this request. */
  readonly operationId: OperationId;
  readonly deviceLabel: string;
  /** Short code Core derived for both sides; the UI only displays it. */
  readonly verificationCode: string;
  readonly expiresAt: number;
  readonly state: LinkRequestState;
  /** The new device asks to use this person's Beacon instead of one of its own (ADR-0377). */
  readonly sharesBeacon: boolean;
}

export type LinkOfferState = "waiting_for_scan" | "awaiting_approval" | "linked" | "rejected" | "expired";
/** What the new device shows while it waits to be linked. */
export interface LinkOfferView {
  readonly operationId: OperationId;
  readonly link: string;
  readonly expiresAt: number;
  /** `null` until an existing device has opened the offer. */
  readonly verificationCode: string | null;
  readonly state: LinkOfferState;
}

/** Progress of a `DeviceHistorySnapshot` transfer to a newly linked device. Counts only, never content. */
export interface HistoryTransferView {
  /** `sender`: this device produced the snapshot; `receiver`: this is the newly linked device. */
  readonly role: "sender" | "receiver";
  readonly chunksTotal: number;
  readonly chunksDone: number;
  /** Receiver: chunks ignored whole (a codec this implementation does not know). */
  readonly chunksIgnored: number;
  readonly messagesAdded: number;
  /** Receiver: chunk indices not yet counted. */
  readonly chunksMissing: number;
  /** `degraded`: the transfer's time ran out with chunks missing; the history is partial and nothing more will come. */
  readonly state: "in_progress" | "complete" | "degraded";
}

export interface ControllerChangeView {
  readonly requestId: string;
  readonly deviceId: DeviceId;
  readonly remove: boolean;
  readonly host: boolean;
  readonly waiting: boolean;
  readonly verificationCode: string | null;
  readonly link: string | null;
}

export interface DevicesView {
  readonly canJoinControllerChange?: boolean;
  readonly recoveryKeyReplacementNeeded?: boolean;
  /** Recovery needs a new safety code, which comes before a second main device (ADR-0374, amendment 2026-12-24). */
  readonly newCodeBeforeMainDevice?: boolean;
  readonly controllerChange?: ControllerChangeView;
  readonly controlState: AccountControlStateCode;
  readonly devices: readonly DeviceSummary[];
  readonly linkRequests: readonly LinkRequestView[];
  readonly notices: readonly DeviceNoticeView[];
  /** The strict reading of ADR-0193 section 8 is on for this device: a link is approved only when every other device can be told right away. */
  readonly strictNotice: boolean;
  /** This identity's AccountID in hex: the target of a `CloseIdentity` confirmation (ADR-0294). */
  readonly accountId?: string;
  /** This device alone can close the identity ("Delete this identity", ADR-0294); absent when it cannot. */
  readonly canCloseIdentity?: boolean;
}

export type RecoveryPolicyState = "on" | "pending" | "off_explicit";
export type RecoveryCustodianCode = "synced_passkey" | "recovery_key" | "trusted_contacts" | "spare_device";
/** Identity, history and provider recovery stay distinct (RECOVERY_AND_BACKUP_POLICY.md §2). */
export type RecoveryScope = "identity" | "history" | "provider";
/** `stale`: the account moved on (a device was enrolled or revoked, the head changed) and the request was dropped. */
export type RecoveryRequestState = "waiting" | "completed" | "vetoed" | "cancelled" | "stale";

export interface RecoveryCustodianView {
  readonly code: RecoveryCustodianCode;
  /** Passkey custody bound to this client distribution's origin (not portable recovery). */
  readonly distributionBound: boolean;
}

export interface RecoveryRequestView {
  readonly requestId: string;
  /** The StartRecovery operation, when this device started it. */
  readonly operationId: OperationId | null;
  /** `incoming`: someone is recovering this account elsewhere; `outgoing`: this device started it. */
  readonly direction: "incoming" | "outgoing";
  readonly scope: RecoveryScope;
  readonly custodian: RecoveryCustodianCode;
  readonly startedAt: number;
  /** This device's own earliest completion time (verifier-local, ADR-0131); `null` while Core cannot say yet. */
  readonly activatesAt: number | null;
  readonly state: RecoveryRequestState;
  /** Core accepts VetoRecovery for it now. */
  readonly canStop: boolean;
  /** Waiting, and this verifier's own interval has run: only a successor to apply is missing. */
  readonly ready?: boolean;
}

export interface RecoveryStatusView {
  readonly policy: RecoveryPolicyState;
  readonly custodians: readonly RecoveryCustodianView[];
  /** Scopes this policy can recover. */
  readonly scopes: readonly RecoveryScope[];
  /** Policy delay before an uncontested recovery completes alone. */
  readonly activationDelayMs: number;
  /** A recovery key exists. It is display-once and can never be shown again. */
  readonly recoveryKeySaved: boolean;
  readonly requests: readonly RecoveryRequestView[];
  /** Set only on a recovering device that has entered its key (`BeginRecovery`): the restricted recovery state. */
  readonly recovering?: RecoveringView;
  /** How far the recovery record kept at the Home is; absent when this device keeps none (no recovery place or no kit). Only `ready` may be shown as on (ADR-0375). */
  readonly record?: "finishing_setup" | "ready" | "needs_attention" | "needs_new_key" | "too_large";
  /** Current recovery inbox health on a main device. */
  readonly alerts?: "checking" | "ready" | "needs_attention";
  /** A verified request arrived for an earlier safety code. */
  readonly earlierCodeUsed?: boolean;
  /** Maximum Privacy keeps contacts out of the saved record: reaching them again after a recovery is limited (ADR-0225 section 4.3). */
  readonly reconnectionLimited?: boolean;
  /** The current safety code has a second code: contacts come back only with it (ADR-0443). */
  readonly relationshipCode?: boolean;
  /** A recovery finished with the contacts still sealed: the second code opens them. */
  readonly lockedContacts?: boolean;
}

/** A device that entered a recovery key but has no account yet: it cannot send as the identity. */
export interface RecoveringView {
  /** The Home address the person entered, or the one the key sheet names. */
  readonly home: string;
  /**
   * How the lookup of the account's record stands (ADR-0200 section 8): `needs_place` (the key does not say where the account is saved),
   * `checking` (also while the Home cannot be reached: the request is retried), `found` (the record was read and checked),
   * `not_found` (the same answer for a wrong key and an unknown record), `cant_read` (there, but not usable with this key).
   */
  readonly stage: "needs_place" | "checking" | "found" | "not_found" | "cant_read" | "out_of_date" | "conflict" | "floor_table_full";
  /** Always true while this view exists: the device cannot send as the identity until the account is adopted. */
  readonly restricted: boolean;
  /**
   * What the record's evidence amounts to against the owner's own checkpoint (ADR-0202): `unpinned` (no checkpoint: stays restricted even
   * after the timer), `needs_evidence`, `pinned` (the only state that can finish) or `conflict` (the record contradicts the checkpoint).
   */
  readonly evidence?: "unpinned" | "needs_evidence" | "pinned" | "conflict";
  /** Where this device's own attempt stands once one was asked for. */
  readonly attempt?: "waiting" | "vetoed" | "stale" | "cancelled" | null;
  readonly cancelledAttemptId?: OperationId;
  readonly floorCleanupPending?: boolean;
  readonly vetoCheckIncomplete?: boolean;
  /** Milliseconds of this device's own interval still to run (monotonic credit only). */
  readonly remainingMs?: number | null;
  readonly retryFromVerifiedHead?: boolean;
  /** The approval exchange with a surviving controller, once this device joined one (ADR-0203). */
  readonly approval?: RecoveryApprovalView | null;
  /** The sealed contact list of a two-code record (ADR-0443); absent when there is none. */
  readonly contactList?: "locked" | "open" | "unreadable";
}

/** The restricted device's side of the approval exchange: where it stands and the six digits to compare with the controller's. */
export interface RecoveryApprovalView {
  readonly state: "waiting_for_controller" | "receiving" | "done" | "failed" | "expired";
  readonly verificationCode?: string | null;
  readonly expiresAt: number;
}

/** What the surviving controller shows: the link while it waits, then the code and the request id `ConfirmRecovery` names. */
export interface RecoveryApprovalOfferView {
  readonly operationId: string;
  readonly link?: string | null;
  readonly expiresAt: number;
  readonly verificationCode?: string | null;
  readonly requestId?: string | null;
  readonly state: "waiting_for_device" | "awaiting_confirmation" | "approved" | "declined" | "failed" | "expired";
}

// Strict `om:link/` grammar for device-link offers. Parsing never fetches or resolves anything.
export const DEVICE_LINK_MAX_LENGTH = 256;
const LINK_VERSION = 2;
const DEVICE_LINK = /^om:link\/([A-Za-z0-9_-]{16,200})$/;

export type DeviceLinkResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: "empty" | "too_long" | "malformed" };

export function parseDeviceLink(input: string): DeviceLinkResult {
  const s = input.trim();
  if (s === "") return { ok: false, reason: "empty" };
  if (s.length > DEVICE_LINK_MAX_LENGTH) return { ok: false, reason: "too_long" };
  const m = DEVICE_LINK.exec(s);
  return m?.[1] === undefined ? { ok: false, reason: "malformed" } : { ok: true, token: m[1] };
}

/**
 * The address of the Beacon a device link names, as the other device wrote it: the new device may then use that same Beacon (ADR-0377).
 * It is only read here. The caller checks it like any typed address before asking anything of it. `undefined`: not a link of this version.
 */
export function deviceLinkBeacon(input: string): string | undefined {
  const parsed = parseDeviceLink(input);
  if (!parsed.ok) return undefined;
  try {
    const bytes = Uint8Array.from(atob(parsed.token.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    if (bytes[0] !== LINK_VERSION) return undefined;
    // version (1), expiry (4), one-time secret (16), then two capabilities, each with its length in front, then the address.
    let at = 21;
    for (let i = 0; i < 2; i++) {
      const length = bytes[at];
      if (length === undefined) return undefined;
      at += 1 + length;
    }
    const uri = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(at));
    return uri === "" ? undefined : uri;
  } catch { return undefined; }
}
