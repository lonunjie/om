// SPDX-License-Identifier: MPL-2.0

import type {
  ExportContent,
  ExportFormat,
  HistoryKind,
  ImportMode,
  PortabilityDetailCode,
  PortabilityFailure,
  PortabilityReport,
  ReportSection,
} from "./portability";

export interface PortabilityCopy {
  readonly title: string;
  readonly loading: string;
  readonly loadFailed: string;
  readonly retry: string;
  readonly back: string;
  readonly reasons: Readonly<Record<PortabilityFailure, string>>;
  readonly format: Readonly<Record<ExportFormat, string>>;
  readonly mode: Readonly<Record<ImportMode, string>>;
  readonly export: {
    readonly title: string;
    readonly scope: string;
    readonly format: string;
    readonly formatHint: Readonly<Record<ExportFormat, string>>;
    readonly history: string;
    readonly historyKind: Readonly<Record<HistoryKind, string>>;
    readonly allHistory: string;
    readonly chooseHistory: string;
    readonly noHistory: string;
    readonly dates: string;
    readonly dateHint: string;
    readonly from: string;
    readonly to: string;
    readonly contents: string;
    readonly content: Readonly<Record<ExportContent, string>>;
    readonly noFormats: string;
    readonly chooseFormat: string;
    readonly chooseScope: string;
    readonly review: string;
    readonly plaintext: string;
    readonly archiveRetention: string;
    readonly readableRetention: string;
    readonly includeDisappearing: string;
    readonly disappearingWarning: string;
    readonly protect: string;
    readonly protectHint: string;
    readonly passphrase: string;
    readonly confirmPassphrase: string;
    /** Strength guidance shown under the passphrase field; `min` is counted in characters (code points). */
    readonly passphraseGuidance: (min: number) => string;
    readonly passphraseTooShort: (min: number) => string;
    readonly passphraseTooLong: (max: number) => string;
    readonly passphraseMismatch: string;
    readonly protectedNotice: string;
    readonly saveProtected: string;
    readonly protectedSaved: string;
    readonly recoveryKeyOption: string;
    readonly recoveryKeyOptionHint: string;
    readonly recoveryKeyTitle: string;
    readonly recoveryKeyKeep: string;
    readonly recoveryKeyCopy: string;
    /** After a copy the platform marked sensitive. */
    readonly recoveryKeyCopied: string;
    /** After a copy that could not be marked sensitive: other apps may be able to read the clipboard. */
    readonly recoveryKeyCopiedOpen: string;
    readonly recoveryKeyCopyFailed: string;
    readonly save: string;
    readonly saving: string;
    readonly cancelled: string;
    readonly failed: string;
    readonly saved: string;
    readonly again: string;
  };
  readonly import: {
    readonly title: string;
    readonly chooseFile: string;
    readonly changeFile: string;
    readonly choosing: string;
    readonly chooseFirst: string;
    readonly locked: string;
    readonly passphrase: string;
    readonly unlock: string;
    readonly unlocking: string;
    readonly unlockFailed: string;
    readonly lockedRecoveryKey: string;
    readonly recoveryKey: string;
    /** Under the recovery key field; `count` is the number of letters and digits in a key. */
    readonly recoveryKeyHint: (count: number) => string;
    readonly useRecoveryKey: string;
    readonly usePassphrase: string;
    readonly mode: string;
    readonly modeHint: Readonly<Record<ImportMode, string>>;
    readonly start: string;
    readonly importing: string;
    readonly fileCancelled: string;
    readonly cancelled: string;
    readonly chooseFailed: string;
    readonly failed: string;
    readonly imported: Readonly<Record<ImportMode, string>>;
  };
  /** Saving an updated copy of an opened archive in the newest format (ADR-0348). */
  readonly repack: {
    readonly title: string;
    readonly hint: string;
    readonly protectedHint: string;
    readonly plainHint: string;
    readonly passphrase: string;
    readonly confirmPassphrase: string;
    readonly recoveryKeyOption: string;
    readonly start: string;
    readonly working: string;
    readonly cancelled: string;
    readonly failed: string;
    readonly saved: string;
  };
  readonly report: {
    readonly title: string;
    readonly source: string;
    readonly destination: string;
    readonly from: Readonly<Record<PortabilityReport["source"], string>>;
    readonly section: Readonly<Record<ReportSection, string>>;
    readonly detail: Readonly<Record<PortabilityDetailCode, string>>;
    readonly count: (label: string, count: number) => string;
    readonly empty: string;
  };
}
