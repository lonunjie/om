// SPDX-License-Identifier: MPL-2.0

export type ExportFormat = "archive" | "readable";
export type ImportMode = "read_only" | "same_account";
export type HistoryKind = "chat" | "space" | "publication";

export const exportContent = [
  "media",
  "contacts",
  "aliases",
  "provenance",
  "local_preferences",
] as const;
export type ExportContent = (typeof exportContent)[number];

export interface HistoryTarget {
  readonly id: string;
  readonly kind: HistoryKind;
}

export interface HistoryChoice extends HistoryTarget {
  readonly name: string;
}

export type UnavailableReason =
  | "device_unavailable"
  | "unsupported"
  | "policy_denied"
  | "unauthorized_device"
  | "wrong_account";

export type Availability = "available" | UnavailableReason;

export interface ExportChoices {
  readonly history: readonly HistoryChoice[];
  readonly contents: Readonly<Record<ExportContent, Availability>>;
}

export interface PortabilityView {
  readonly formats: Readonly<
    Record<ExportFormat, ExportChoices | UnavailableReason>
  >;
  readonly import: Availability;
}

export interface ExportScope {
  readonly history: "all" | readonly HistoryTarget[];
  /** Local calendar dates as entered. The adapter owns conversion and Core validates the range. */
  readonly from: string | null;
  readonly to: string | null;
  readonly contents: readonly ExportContent[];
}

/** An explicit save action after the warning. The service revalidates the scope and retention rules. */
export type ExportIntent = { readonly scope: ExportScope } & (
  | {
      readonly format: "archive";
      /**
       * The passphrase that protects the archive (ADR-0310 `OMA-ENC-1`), or null for an unprotected archive the
       * person chose after the warning. The host derives the key from it and never hands the passphrase to Core.
       */
      readonly passphrase: string | null;
      /**
       * With a passphrase only: also protect the archive with a fresh recovery key (ADR-0333), returned once in the
       * saved answer for the screen to show. Off unless the person turns it on.
       */
      readonly recoveryKey?: boolean;
    }
  | { readonly format: "readable"; readonly includeDisappearing: boolean }
);

export type PortabilityFailure =
  | UnavailableReason
  | "invalid_scope"
  | "not_an_archive"
  | "key_required"
  | "wrong_passphrase"
  | "wrong_recovery_key"
  | "recovery_key_format"
  | "invalid_archive"
  | "integrity_failure"
  | "too_large"
  | "read_failed"
  | "write_failed";

export type PortabilityDetailCode =
  | "history"
  | "media"
  | "contacts"
  | "aliases"
  | "provenance"
  | "local_preferences"
  | "canonical_evidence"
  | "canonical_evidence_absent"
  | "retention_unclassified"
  | "outside_scope"
  | "private_material"
  | "view_once"
  | "disappearing"
  | "expired"
  | "stale_control"
  | "control_needs_live_validation"
  | "unverified_objects"
  | "unverified_authorship"
  | "quarantined_records"
  | "missing_media"
  | "unverified_timestamps"
  | "reactions_flattened"
  | "edits_unavailable"
  | "topics_unavailable"
  | "deletion_history_unknown";

export interface PortabilityDetail {
  readonly code: PortabilityDetailCode;
  readonly count?: number;
}

export const reportSections = [
  "preserved",
  "lossy",
  "unverifiableAuthorship",
  "missingMedia",
  "timestampLimitations",
  "unsupportedFeatures",
] as const;
export type ReportSection = (typeof reportSections)[number];

export interface PortabilityReport {
  readonly source: "local_history" | "archive";
  readonly destination: ExportFormat | ImportMode;
  readonly details: Readonly<
    Partial<Record<ReportSection, readonly PortabilityDetail[]>>
  >;
}

type Rejected = {
  readonly status: "rejected";
  readonly reason: PortabilityFailure;
};
type Cancelled = { readonly status: "cancelled" };

export type ExportAnswer =
  | Rejected
  | Cancelled
  | {
      readonly status: "saved";
      readonly report: PortabilityReport;
      /** The recovery key in its text form (13 groups of 4), when one was asked for. Shown once, never stored. */
      readonly recoveryKey?: string;
    };

/** A platform-owned file reference and Core's inspection of the available modes for this file. */
export interface ImportSource {
  readonly handle: string;
  readonly name: string;
  readonly modes: Readonly<Record<ImportMode, Availability>>;
  /** True while the archive is protected and not yet opened: ask for its passphrase before offering modes. */
  readonly locked?: boolean;
  /** How a locked source can be opened, in the order to offer them. Absent means by passphrase only. */
  readonly unlockWith?: readonly UnlockMethod[];
  /** True for a protected archive that is open: an updated copy must be protected too. */
  readonly protected?: boolean;
}

/**
 * Save an updated copy of the selected archive in the newest format and protection (ADR-0348). `passphrase` protects
 * the copy; it is required when the source is protected and optional for a plain one. The original file is untouched.
 */
export interface RepackIntent {
  readonly handle: string;
  readonly passphrase: string | null;
  readonly recoveryKey?: boolean;
}

export type RepackAnswer =
  | Rejected
  | Cancelled
  | {
      readonly status: "saved";
      /** The new copy's recovery key in its text form, when one was asked for. Shown once, never stored. */
      readonly recoveryKey?: string;
    };

export type UnlockMethod = "passphrase" | "recovery_key";

/**
 * The passphrase or the recovery key (text form, as typed) for a locked source. The host derives or decodes the key
 * and keeps it only for this source.
 */
export type UnlockIntent =
  | { readonly handle: string; readonly passphrase: string }
  | { readonly handle: string; readonly recoveryKey: string };

export type ImportSourceAnswer =
  | Rejected
  | Cancelled
  | { readonly status: "selected"; readonly source: ImportSource };

export interface ImportIntent {
  readonly handle: string;
  readonly mode: ImportMode;
}

export type ImportAnswer =
  | Rejected
  | Cancelled
  | {
      readonly status: "imported";
      readonly mode: ImportMode;
      readonly report: PortabilityReport;
    };

/**
 * One service per captured profile context, supplied only by a supporting host. Core owns
 * validation, staging, authority and fidelity. The host owns file picking and saving.
 * Mutation promises stay pending through reconciliation and reject only if no operation
 * started. A completed answer means the operation committed and the host finished its part.
 */
/**
 * What a copy of a secret did (ADR-0333 amendment): `copied` when the platform marked it sensitive, `copied_open` when it
 * could not (the web) and the copy went through anyway because the person asked for it, `failed` when nothing was copied.
 */
export type SecretCopyResult = "copied" | "copied_open" | "failed";

export interface PortabilityService {
  state(): Promise<PortabilityView>;
  exportHistory(intent: ExportIntent): Promise<ExportAnswer>;
  chooseImportSource(): Promise<ImportSourceAnswer>;
  /** Opens a locked source. Absent on a host that cannot open protected archives. */
  unlockImportSource?(intent: UnlockIntent): Promise<ImportSourceAnswer>;
  importHistory(intent: ImportIntent): Promise<ImportAnswer>;
  /** Saves an updated copy of the selected (and opened) archive. Absent on a host that cannot repack. */
  repackImportSource?(intent: RepackIntent): Promise<RepackAnswer>;
}
