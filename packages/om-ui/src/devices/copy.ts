import type {
  AccountControlStateCode, CoreIntentKind, DeviceCautionCode, DeviceRole, DeviceStateCode, LastSeenClass, LinkOfferState, LinkRequestState,
  RejectReason, UserActionCode,
} from "@om/platform-api";

/** Wording for Core outcome classes. A timeout is never terminal, so there is no "failed" for pending outcomes. */
export interface OutcomeCopy {
  readonly working: string;
  readonly pendingAuthorization: string;
  readonly pendingNetwork: string;
  readonly pendingReconciliation: string;
  readonly needsAction: Readonly<Record<UserActionCode, string>>;
  readonly rejected: Readonly<Record<RejectReason, string>>;
  /** The request could not be handed to Core at all (nothing was sent). */
  readonly failed: string;
}

export type FrozenControlState = Exclude<AccountControlStateCode, "normal">;
export type DevicePendingKind = Extract<CoreIntentKind, "OfferDeviceLink" | "ApproveDeviceLink" | "RejectDeviceLink" | "SuspendDevice" | "RevokeDevice">;
export type LinkParseError = "empty" | "too_long" | "malformed";

/**
 * Existing-device side of linking (deviation D24, docs/reports/2026-10-28-relay-status.md): this device shows a link and a QR
 * code for the new device, shows the same check code the new device shows, and a person approves or declines here.
 * The design documents assumed the opposite direction (the new device offers, the existing one scans); the operator's
 * D24 ruling of 2026-11-04 reversed it.
 */
export interface LinkCopy {
  /** The button in the device list. */
  readonly start: string;
  /** Shown in place of the button on a device that cannot add devices (a messaging-only device). */
  readonly notControl: string;
  readonly heading: string;
  readonly body: string;
  readonly show: string;
  readonly cancel: string;
  readonly qrLabel: string;
  /** A visible tag on the code's frame, so a device-link code never looks like an invite code. */
  readonly qrBadge: string;
  /** Said under the code: this adds a device to your account, it is not an invitation, and it is for your own device only. */
  readonly qrNotInvite: string;
  readonly linkLabel: string;
  /** For a new device that is this same phone: the link is copied, not scanned. Shown where the host has a clipboard. */
  readonly copyLink?: string;
  readonly copied?: string;
  readonly copyFailed?: string;
  readonly expires: (epochMs: number) => string;
  readonly nextStep: string;
  readonly offerState: Readonly<Record<LinkOfferState, string>>;
  readonly tryAgain: string;
  readonly reviewHeading: string;
  readonly who: (deviceLabel: string) => string;
  readonly codeLabel: string;
  readonly codeHint: string;
  /** Always shown before approval: only link a device you hold; every other device is told (R-166). */
  readonly warning: string;
  readonly announce: string;
  /** The new device asked to use this person's Beacon (ADR-0377). */
  readonly sharesBeacon: string;
  /** The Beacon already serves as many devices as it can, or too many devices are still to be told: either way, remove one first. */
  readonly beaconFull: string;
  readonly approve: string;
  readonly reject: string;
  readonly requestState: Readonly<Record<LinkRequestState, string>>;
  readonly linked: string;
  readonly rejectedDone: string;
  readonly done: string;
}

/** New-device side (D24): type or scan the link from the other device, then show the same check code and wait for its decision. */
export interface JoinCopy {
  readonly heading: string;
  readonly body: string;
  readonly scan: string;
  readonly scanNothing: string;
  readonly pasteLabel: string;
  readonly pasteHint: string;
  readonly open: string;
  readonly parseError: Readonly<Record<LinkParseError, string>>;
  readonly cancel: string;
  readonly codeLabel: string;
  readonly codeHint: string;
  /** Per state of the request: this device never approves itself, it waits for the other device. */
  readonly state: Readonly<Record<LinkRequestState, string>>;
  readonly joined: string;
  readonly tryAgain: string;
  readonly outcome: OutcomeCopy;
}

export interface DeviceActionCopy {
  readonly action: string;
  readonly heading: (deviceLabel: string) => string;
  /** Explicit consequences, shown before confirming. */
  readonly consequences: readonly string[];
  readonly confirm: string;
  readonly cancel: string;
  readonly done: string;
}

/** Notices owed to devices that have not been told about a newly linked device (ADR-0193). */
export interface NoticeCopy {
  /** The short tag on a device that has not acknowledged the notice. */
  readonly notTold: string;
  readonly notToldDetail: (deviceLabel: string) => string;
  readonly lastTried: (epochMs: number) => string;
  /** A paused (suspended) device: it is told when it is active again. */
  readonly held: (deviceLabel: string) => string;
  readonly tryNow: string;
  /** Turning the strict option off loosens what a link needs, so it takes one explicit confirmation. */
  readonly strictOffAsk: string;
  readonly strictOffConfirm: string;
  readonly strictOffCancel: string;
  readonly strictOption: string;
  readonly strictHelp: string;
  /** The state of a device whose approval never reached it, and what to do about it (removing it is the way out). */
  readonly notSetUp: string;
  readonly notSetUpDetail: (label: string) => string;
  /** Said when adding a device is refused because too many notices are still owed. */
  readonly tooManyOwed: string;
  /** Said when adding a device is refused because the account no longer fits one approval message. Nothing changed. */
  readonly accountTooLarge: string;
  /** Said when adding a device is refused because the account was recovered with the code alone (ADR-0374). Nothing changed. */
  readonly recoveredAlone: string;
  /** Said when adding a device is refused because a new device cannot check the account's history for another reason (ADR-0374). Nothing changed. */
  readonly historyNotCheckable: string;
}

export interface ControllerChangeCopy {
  readonly promote: string;
  readonly remove: string;
  readonly promotionBody: string;
  /** Said instead of the promotion while recovery needs a new safety code (ADR-0374). Nothing changed. */
  readonly newCodeFirst: string;
  readonly removalBody: string;
  readonly removalHere: string;
  readonly join: string;
  readonly open: string;
  readonly scan: string;
  readonly link: string;
  readonly linkHelp: string;
  readonly waiting: string;
  readonly compare: string;
  readonly confirm: string;
  readonly cancel: string;
}

export interface DevicesCopy {
  readonly controller: ControllerChangeCopy;
  readonly heading: string;
  readonly loading: string;
  readonly loadFailed: string;
  readonly controlState: Readonly<Record<FrozenControlState, string>>;
  readonly deviceLinkedNotice: (deviceLabel: string, epochMs: number) => string;
  /** Another device has an AI agent connected (ADR-0421). */
  readonly agentNotice: (deviceLabel: string) => string;
  /** Accessible name of the strip that carries the enrollment notices. */
  readonly noticesLabel: string;
  /** The person's answer on an enrollment notice; it stops showing on this device. */
  readonly noticeSeen: string;
  readonly linkRequestsHeading: string;
  readonly linkRequestRow: (deviceLabel: string) => string;
  readonly currentHeading: string;
  readonly otherHeading: string;
  readonly noOtherDevices: string;
  /** Shown in place of the add button while Core cannot link a device yet (`linking="later"`). */
  readonly linkLater: string;
  /** Said when the copy of older chats to a newly linked device ran out of time with parts missing (`HistoryTransferView.state === "degraded"`). */
  readonly historyDegraded: Readonly<Record<"sender" | "receiver", string>>;
  readonly removedHeading: string;
  readonly role: Readonly<Record<DeviceRole, string>>;
  readonly state: Readonly<Record<DeviceStateCode, string>>;
  readonly lastSeen: Readonly<Record<LastSeenClass, string>>;
  readonly cautions: Readonly<Record<DeviceCautionCode, string>>;
  readonly enrolled: (epochMs: number) => string;
  readonly thisDevice: string;
  readonly back: string;
  readonly detailsHeading: (deviceLabel: string) => string;
  readonly noActions: string;
  readonly frozenNoActions: string;
  readonly suspend: DeviceActionCopy;
  readonly revoke: DeviceActionCopy;
  readonly pendingHeading: string;
  readonly pendingKind: Readonly<Record<DevicePendingKind, string>>;
  readonly notice: NoticeCopy;
  readonly link: LinkCopy;
  readonly outcome: OutcomeCopy;
}
