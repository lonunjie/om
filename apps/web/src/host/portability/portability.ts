// SPDX-License-Identifier: MPL-2.0
import { CoreCallError, fromHex, toHex } from "@om/core-wasm";
import { encode, map, type CborValue } from "@om/home-wire";
import {
  asConversationId, captureProfileContext, type ConversationTimelineItem, type CoreClient,
  type GetConversationList, type GetConversationView, type GetDevices, type ProfileExecutionContext,
} from "@om/platform-api";
import { deriveBackupKey } from "@om/web-platform";
import type {
  ExportContent, ExportFormat, ExportIntent, ExportChoices, HistoryTarget, ImportSource, PortabilityDetail,
  PortabilityFailure, PortabilityReport, PortabilityService, PortabilityView,
} from "../../../../../packages/om-ui/src/portability/portability";
import { checkNewPassphrase } from "../../../../../packages/om-ui/src/onboarding/passphrase";
import { formatRecoveryKey, parseRecoveryKey } from "../../../../../packages/om-ui/src/portability/recoveryKey";
import type {
  PortabilityCandidate, PortabilityControlVersion, PortabilityEngine, PortabilityExportInput, PortabilityImportView,
  PortabilityInspection, PortabilityKdf, PortabilityKey, PortabilityProtect, PortabilityReadableConversation, PortabilityRefusal,
  PortabilityVerdict,
} from "../../../../../packages/om-core-wasm/src/portability";
import { MAX_WASM_COMMAND_BYTES } from "../../../../../packages/om-core-wasm/src/wasm";

interface FileEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface FileHost {
  pick(ctx: ProfileExecutionContext): Promise<FileEntry | null>;
  save(ctx: ProfileExecutionContext, format: ExportFormat, files: readonly FileEntry[]): Promise<"saved" | "cancelled">;
}

interface HistorySelection {
  readonly targets: readonly HistoryTarget[];
  readonly from?: number;
  readonly to?: number;
  readonly contents: readonly ExportContent[];
}

interface ReadableCandidate {
  readonly target: HistoryTarget;
  readonly title: string;
  readonly omittedRetention?: readonly number[];
  readonly messages: readonly {
    readonly timestamp: number;
    readonly message: PortabilityReadableConversation["messages"][number];
  }[];
}

interface ReadOnlyHistory {
  /** The verifier's verdicts and live control facts already held by the captured profile. */
  facts(ctx: ProfileExecutionContext): Promise<{
    readonly liveControl: readonly PortabilityControlVersion[];
    readonly verdicts: readonly PortabilityVerdict[];
  }>;
  /**
   * Atomically stage eligible items in the archive-only view. The source bytes are transient.
   * Enforce original expiry and drop ineligible items. Repeating the same handle must be harmless.
   */
  stage(ctx: ProfileExecutionContext, archive: {
    readonly handle: string;
    readonly archiveHex: string;
    readonly view: PortabilityImportView;
  }): Promise<void>;
}

export interface HistorySource {
  readonly projectionOnly?: true;
  choices(ctx: ProfileExecutionContext): Promise<PortabilityView["formats"]>;
  /** Supply candidates only for the selected content categories. Core applies the archive's scope and retention rules. */
  archive?(ctx: ProfileExecutionContext, selection: HistorySelection): Promise<HistoryArchive>;
  readable?(ctx: ProfileExecutionContext, selection: HistorySelection): Promise<readonly ReadableCandidate[]>;
  readonly readOnly?: ReadOnlyHistory;
}

interface HistoryArchive extends Pick<PortabilityExportInput, "candidates" | "meta"> {
  /** Attachments for which the projection has no plaintext or plaintext digest to declare. */
  readonly missingMedia?: number;
  readonly unknownRetention?: number;
}

const unavailableFormats = Object.freeze({
  archive: "device_unavailable", readable: "device_unavailable",
} as const);

export const emptyHistory: HistorySource = Object.freeze({
  choices: (): Promise<PortabilityView["formats"]> => Promise.resolve({ ...unavailableFormats }),
});

const MAX_HISTORY_CONVERSATIONS = 128;
const MAX_HISTORY_MESSAGES = 4096;
const LOCAL_PROJECTION = "om.local_projection";

class HistorySourceError extends Error {
  constructor(readonly reason: PortabilityFailure) {
    super(reason);
  }
}

type HistoryQuery = GetDevices | GetConversationList | GetConversationView;
function retention(message: ConversationTimelineItem) {
  switch (message.retention) {
    case "ordinary": return { disappearing: false, viewOnce: false };
    case "disappearing": return { disappearing: true, viewOnce: false };
    case "view_once": return { disappearing: false, viewOnce: true };
    default: return null;
  }
}

function inDateRange(timestamp: number, { from, to }: HistorySelection): boolean {
  return (from === undefined || timestamp >= from) && (to === undefined || timestamp <= to);
}

export function createCoreHistorySource({ ctx: inputCtx, client }: {
  readonly ctx: ProfileExecutionContext;
  readonly client: Pick<CoreClient, "query">;
}): HistorySource {
  const ctx = captureProfileContext(inputCtx.profileId, inputCtx.generation);

  function requireContext(caller: ProfileExecutionContext): void {
    if (caller.profileId !== ctx.profileId || caller.generation !== ctx.generation) {
      throw new HistorySourceError("device_unavailable");
    }
  }

  async function query<Q extends HistoryQuery>(request: Q) {
    try {
      const result = await client.query(request);
      if ("refused" in result) throw new HistorySourceError("device_unavailable");
      return result;
    } catch {
      throw new HistorySourceError("device_unavailable");
    }
  }

  async function readHistory(caller: ProfileExecutionContext, { targets }: HistorySelection) {
    requireContext(caller);
    if (targets.some(({ kind }) => kind !== "chat")) throw new HistorySourceError("invalid_scope");
    const ids = new Set(targets.map(({ id }) => asConversationId(id)));
    if (ids.size > MAX_HISTORY_CONVERSATIONS) throw new HistorySourceError("too_large");
    let messageCount = 0;
    const history = [];
    for (const id of ids) {
      // The public query returns a whole timeline. Refuse oversized exports before mapping
      // the results instead of silently saving a truncated history.
      const { summary, timeline } = await query({ kind: "GetConversationView", ctx, conversationId: id });
      if (summary.id !== id) throw new HistorySourceError("device_unavailable");
      messageCount += timeline.length;
      if (messageCount > MAX_HISTORY_MESSAGES) throw new HistorySourceError("too_large");
      history.push({ id, title: summary.nickname ?? summary.displayName, timeline });
    }
    return history;
  }

  const author = (direction: ConversationTimelineItem["direction"], title: string) => direction === "outgoing" ? "You" : title;

  return {
    projectionOnly: true,
    async choices(caller) {
      try {
        requireContext(caller);
        const { devices } = await query({ kind: "GetDevices", ctx });
        if (!devices.some(({ isCurrent }) => isCurrent)) return unavailableFormats;
        const conversations = await query({ kind: "GetConversationList", ctx });
        if (conversations.length === 0) return unavailableFormats;
        const archive: ExportChoices = {
          history: conversations.map(({ id, displayName, nickname }) => ({ kind: "chat", id, name: nickname ?? displayName })),
          contents: {
            media: "available", contacts: "unsupported", aliases: "unsupported",
            provenance: "unsupported", local_preferences: "unsupported",
          },
        };
        return { archive, readable: { ...archive, contents: { ...archive.contents, media: "unsupported" } } };
      } catch {
        return unavailableFormats;
      }
    },
    async archive(caller, selection) {
      const history = await readHistory(caller, selection);
      const archiveId = toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
      const includeMedia = selection.contents.includes("media");
      const candidates: PortabilityCandidate[] = [];
      const blobs = new Map<string, PortabilityCandidate>();
      const missingBlobs = new Set<string>();
      let unknownRetention = 0;
      for (const { id, title, timeline } of history) {
        for (const message of timeline) {
          const { messageId, sentAt } = message;
          const flags = retention(message);
          if (flags === null) {
            if (inDateRange(sentAt, selection)) unknownRetention += 1;
            continue;
          }
          const { disappearing, viewOnce } = flags;
          const scope = { conversation: id, time: sentAt, disappearing, viewOnce };
          const attachments: CborValue[] = [];
          if (!viewOnce && !disappearing && includeMedia && inDateRange(sentAt, selection)) {
            for (const attachment of message.attachments ?? []) {
              const { blobId, mediaType, size } = attachment;
              if (!/^[0-9a-f]{64}$/.test(blobId)) throw new HistorySourceError("device_unavailable");
              attachments.push(map([["blob_id", blobId]]));
              if (blobs.has(blobId)) continue;
              // Only plaintext already supplied by the projection is eligible. Opening an
              // attachment through the client can fetch it and change its delivery state.
              if ("bytes" in attachment && attachment.bytes instanceof Uint8Array && attachment.bytes.byteLength === size) {
                blobs.set(blobId, { ...scope, item: { kind: "blob", blobId, mediaType, bytesHex: toHex(attachment.bytes) } });
                missingBlobs.delete(blobId);
              } else {
                missingBlobs.add(blobId);
              }
            }
          }
          // Retain exclusion metadata for the writer's report without copying protected text.
          const records = viewOnce || disappearing ? [] : [map([
            ["imported_record_id", JSON.stringify([id, messageId])],
            ["source_network_namespace", LOCAL_PROJECTION],
            ["source_export_fingerprint", archiveId],
            ["source_conversation_ref", id],
            ["source_time_hint", sentAt],
            ["display_metadata", map([["conversation", title], ["author", author(message.direction, title)]])],
            ["content", map([["text", message.text]])],
            ["attachments", attachments],
            ["provenance_level", "foreign_export_label"],
          ])];
          candidates.push({ ...scope, item: {
            kind: "record", recordType: "imported_history", stem: `message-${String(candidates.length)}`, bytesHex: toHex(encode(records)),
          } });
        }
      }
      return {
        candidates: [...candidates, ...blobs.values()],
        meta: {
          archiveId,
          exportScopeHex: toHex(encode(map([["from", selection.from], ["to", selection.to], ["include_media", includeMedia]]))),
          includedConversations: history.map(({ id }) => id),
          generatedAtHint: Date.now(),
          provenanceProfiles: ["foreign_export_label"],
        },
        missingMedia: missingBlobs.size,
        unknownRetention,
      };
    },
    async readable(caller, selection) {
      return (await readHistory(caller, selection)).map(({ id, title, timeline }) => {
        const omittedRetention: number[] = [];
        const messages = timeline.flatMap((item) => {
          const { sentAt, direction, text } = item;
          const flags = retention(item);
          if (flags === null) {
            omittedRetention.push(sentAt);
            return [];
          }
          return [{
            timestamp: sentAt,
            message: {
              time: new Date(sentAt).toISOString(), author: author(direction, title), ...flags,
              text: flags.viewOnce || flags.disappearing ? "" : text,
            },
          }];
        });
        return { target: { kind: "chat", id }, title, messages, omittedRetention };
      });
    },
  };
}

/**
 * Derives the 32-byte key-encryption key from a passphrase (NFKC, Argon2id with the archive's salt and cost), or
 * `undefined` for an empty passphrase. The caller wipes the result. ADR-0310: the passphrase never reaches Core.
 */
export type ArchiveKeyDerivation = (passphrase: string, kdf: PortabilityKdf, salt: Uint8Array<ArrayBuffer>) =>
  Promise<Uint8Array | undefined>;

export interface PortabilityServiceOptions {
  readonly ctx: ProfileExecutionContext;
  readonly engine: PortabilityEngine;
  readonly files: FileHost;
  readonly history?: HistorySource;
  /** Defaults to the backup file's derivation (`deriveBackupKey`), which is the same NFKC and Argon2id. */
  readonly derive?: ArchiveKeyDerivation;
}

/** The product reader's own ceiling (ADR-0310 item 5), checked here too so a hostile header never starts a costly KDF. */
const MAX_IMPORT_KDF = { mKib: 256 * 1024, p: 4 } as const;
const MAX_PASSPHRASE_RECIPIENTS = 4;
const MAX_RECOVERY_KEY_RECIPIENTS = 4;

const cancelled = { status: "cancelled" } as const;
const rejected = (reason: PortabilityFailure) => ({ status: "rejected", reason } as const);
// A wrong key can only come from a passphrase this host derived. A weak-protection refusal means Core refused the
// export cost this host passed on from its own plan, which the person cannot change, so it reads as a failed write.
const failure = ({ refused }: PortabilityRefusal) => rejected(
  refused === "malformed_request" ? "invalid_scope"
    : refused === "wrong_key" ? "wrong_passphrase"
    : refused === "weak_protection" ? "write_failed"
    : refused);
function commandFailure(error: unknown, fallback: PortabilityFailure) {
  if (error instanceof HistorySourceError) return rejected(error.reason);
  return rejected(error instanceof CoreCallError && error.code === "size_limit" ? "too_large" : fallback);
}

function sameTarget(left: HistoryTarget, right: HistoryTarget): boolean {
  return left.kind === right.kind && left.id === right.id;
}

function localDay(value: string | null, end: boolean): number | undefined {
  if (value === null) return undefined;
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (parts === null) return NaN;
  const [year, month, day] = parts.slice(1).map(Number) as [number, number, number];
  const date = new Date(0);
  date.setHours(0, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return NaN;
  if (!end) return date.getTime();
  date.setHours(24, 0, 0, 0);
  return date.getTime() - 1;
}

function selectionFor(intent: ExportIntent, choices: ExportChoices): HistorySelection | PortabilityFailure {
  const targets = intent.scope.history === "all"
    ? choices.history
    : intent.scope.history;
  if (targets.length === 0 || targets.some((target) => !choices.history.some((choice) => sameTarget(choice, target)))) {
    return "invalid_scope";
  }
  for (const content of intent.scope.contents) {
    if (!Object.hasOwn(choices.contents, content)) return "invalid_scope";
    const availability = choices.contents[content];
    if (availability !== "available") return availability;
  }
  const from = localDay(intent.scope.from, false);
  const to = localDay(intent.scope.to, true);
  if ((from !== undefined && (!Number.isFinite(from) || from < 0)) ||
      (to !== undefined && (!Number.isFinite(to) || to < (from ?? 0)))) return "invalid_scope";
  return {
    targets,
    contents: intent.scope.contents,
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

function details(code: PortabilityDetail["code"], count: number): PortabilityDetail[] {
  return count === 0 ? [] : [{ code, count }];
}

type PassphraseRecipient = { readonly saltHex: string; readonly kdf: PortabilityKdf };

/** What can open a protected archive here: its passphrase recipients this host may derive for, and a recovery key. */
interface Lock {
  readonly passphrase: readonly PassphraseRecipient[];
  readonly recoveryKey: boolean;
}

interface Selected {
  readonly handle: string;
  readonly name: string;
  readonly archiveHex: string;
  /** Present while the archive is protected and not yet opened. */
  readonly locked?: Lock;
  /** The key that opened it. A hex string cannot be wiped; it is dropped with the selection. */
  readonly keys?: readonly PortabilityKey[];
}

export function createPortabilityService({
  ctx: inputCtx, engine, files, history = emptyHistory, derive = deriveBackupKey,
}: PortabilityServiceOptions): PortabilityService {
  const ctx = captureProfileContext(inputCtx.profileId, inputCtx.generation);
  let selected: Selected | undefined;
  let selecting = 0;

  const sourceOf = ({ handle, name, locked, keys: selectedKeys }: Selected, inspection?: PortabilityInspection): ImportSource => locked
    ? {
      handle, name, locked: true, modes: { read_only: "unsupported", same_account: "unsupported" },
      unlockWith: [
        ...(locked.passphrase.length > 0 ? ["passphrase" as const] : []),
        ...(locked.recoveryKey ? ["recovery_key" as const] : []),
      ],
    }
    : {
      handle, name,
      ...(selectedKeys === undefined ? {} : { protected: true }),
      modes: {
        read_only: history.readOnly === undefined || inspection === undefined ? "device_unavailable" : inspection.modes.read_only,
        same_account: "unsupported",
      },
    };

  /**
   * How this host can open a protected archive, or null when it needs a key the host cannot offer. Passphrase recipients
   * count only when there are at most four and every one is within the reader's KDF ceiling; a recovery key is offered
   * when the archive has one to four raw-key recipients (opening one costs no KDF).
   */
  function lockOf(archiveHex: string): Lock | null {
    const protection = engine.protection(archiveHex);
    if ("refused" in protection || !protection.protected) return null;
    let passphrase = protection.recipients.flatMap((r) => r.type === "passphrase" ? [{ saltHex: r.saltHex, kdf: r.kdf }] : []);
    if (passphrase.length > MAX_PASSPHRASE_RECIPIENTS ||
        passphrase.some(({ kdf }) => kdf.mKib > MAX_IMPORT_KDF.mKib || kdf.p > MAX_IMPORT_KDF.p)) passphrase = [];
    const raw = protection.recipients.filter((r) => r.type === "raw_key").length;
    const recoveryKey = raw > 0 && raw <= MAX_RECOVERY_KEY_RECIPIENTS;
    return passphrase.length === 0 && !recoveryKey ? null : { passphrase, recoveryKey };
  }

  async function kekFor(passphrase: string, { saltHex, kdf }: PassphraseRecipient): Promise<string | undefined> {
    const kek = await derive(passphrase, kdf, fromHex(saltHex));
    if (kek === undefined) return undefined;
    try {
      return toHex(kek);
    } finally {
      kek.fill(0);
    }
  }

  async function formats(): Promise<PortabilityView["formats"]> {
    const choices = await history.choices(ctx);
    return {
      archive: typeof choices.archive === "string" || history.archive !== undefined ? choices.archive : "device_unavailable",
      readable: typeof choices.readable === "string" || history.readable !== undefined ? choices.readable : "device_unavailable",
    };
  }

  return {
    async state() {
      return { formats: await formats(), import: history.readOnly === undefined ? "device_unavailable" : "available" };
    },
    async exportHistory(inputIntent) {
      const intent = {
        ...inputIntent,
        scope: {
          ...inputIntent.scope,
          history: inputIntent.scope.history === "all" ? "all" : inputIntent.scope.history.map((target) => ({ ...target })),
          contents: [...inputIntent.scope.contents],
        },
      } satisfies ExportIntent;
      const choices = (await formats())[intent.format];
      if (typeof choices === "string") return rejected(choices);
      const selection = selectionFor(intent, choices);
      if (typeof selection === "string") return rejected(selection);
      const projectionEvidence: PortabilityDetail[] = history.projectionOnly ? [{ code: "canonical_evidence_absent" }] : [];
      let output: readonly FileEntry[];
      let report: PortabilityReport["details"];
      let recoveryKey: string | undefined;
      try {
        if (intent.format === "archive") {
          if (history.archive === undefined) return rejected("device_unavailable");
          let protect: Parameters<PortabilityEngine["export"]>[1];
          if (intent.passphrase !== null) {
            if (checkNewPassphrase(intent.passphrase, intent.passphrase) !== null) return rejected("invalid_scope");
            const plan = engine.protectPlan();
            if ("refused" in plan) return failure(plan);
            const kekHex = await kekFor(intent.passphrase, plan);
            if (kekHex === undefined) return rejected("invalid_scope");
            protect = {
              saltHex: plan.saltHex, kdf: plan.kdf, kekHex, ...(intent.recoveryKey === true ? { recoveryKey: true } : {}),
            };
          } else if (intent.recoveryKey === true) {
            return rejected("invalid_scope");
          }
          const { missingMedia = 0, unknownRetention = 0, ...input } = await history.archive(ctx, selection);
          const exportInput: PortabilityExportInput = {
            ...input,
            selection: {
              conversations: [...new Set(selection.targets.map(({ id }) => id))],
              ...(selection.from === undefined ? {} : { from: selection.from }),
              ...(selection.to === undefined ? {} : { to: selection.to }),
              includeBlobs: selection.contents.includes("media"),
            },
          };
          const result = protect === undefined ? engine.export(exportInput) : engine.export(exportInput, protect);
          if ("refused" in result) return failure(result);
          if (protect?.recoveryKey === true) {
            // Core checked that the finished archive opens with this key on its own. Without it, save nothing.
            const shown = result.recoveryKeyHex === undefined ? null : formatRecoveryKey(result.recoveryKeyHex);
            if (shown === null) return rejected("write_failed");
            recoveryKey = shown;
          }
          output = [{ name: "om-history.zip", bytes: fromHex(result.archiveHex) }];
          const { objects, blobs, records, omittedBlobs, excluded } = result.report;
          report = {
            preserved: [...details("canonical_evidence", history.projectionOnly ? 0 : objects),
              ...details("media", blobs - omittedBlobs.length),
              ...details("history", records)],
            lossy: [
              ...projectionEvidence, ...details("retention_unclassified", unknownRetention),
              ...details("private_material", excluded.secret_type ?? 0), ...details("view_once", excluded.view_once ?? 0),
              ...details("disappearing", excluded.disappearing ?? 0), ...details("outside_scope", excluded.not_selected ?? 0),
            ],
            missingMedia: details("missing_media", omittedBlobs.length + missingMedia),
          };
        } else {
          if (history.readable === undefined) return rejected("device_unavailable");
          const candidates = await history.readable(ctx, selection);
          const selected = candidates.filter(({ target }) => selection.targets.some((chosen) => sameTarget(chosen, target)));
          const unknownRetention = selected.flatMap(({ omittedRetention }) => omittedRetention ?? [])
            .filter((timestamp) => inDateRange(timestamp, selection)).length;
          const conversations = selected.map(({ title, messages }) => ({
              title,
              messages: messages.filter(({ timestamp }) => inDateRange(timestamp, selection)).map(({ message }) => message),
            }));
          const result = engine.readableExport(conversations, !history.projectionOnly && intent.includeDisappearing);
          if ("refused" in result) return failure(result);
          output = result.files.map(({ path, bytesHex }) => ({ name: path, bytes: fromHex(bytesHex) }));
          report = {
            lossy: [...projectionEvidence, ...details("retention_unclassified", unknownRetention),
              ...details("view_once", result.excludedViewOnce), ...details("disappearing", result.excludedDisappearing)],
          };
        }
      } catch (error) {
        return commandFailure(error, "read_failed");
      }
      try {
        return await files.save(ctx, intent.format, output) === "cancelled" ? cancelled
          : {
            status: "saved", report: { source: "local_history", destination: intent.format, details: report },
            ...(recoveryKey === undefined ? {} : { recoveryKey }),
          };
      } catch {
        return rejected("write_failed");
      }
    },
    async chooseImportSource() {
      const request = ++selecting;
      selected = undefined;
      try {
        const file = await files.pick(ctx);
        if (file === null || request !== selecting) return cancelled;
        if (file.bytes.byteLength * 2 >= MAX_WASM_COMMAND_BYTES) return rejected("too_large");
        const archiveHex = toHex(file.bytes);
        const result = engine.inspect(archiveHex);
        const handle = globalThis.crypto.randomUUID();
        if ("refused" in result) {
          const locked = result.refused === "key_required" ? lockOf(archiveHex) : null;
          if (locked === null) return failure(result);
          selected = { handle, name: file.name, archiveHex, locked };
          return { status: "selected", source: sourceOf(selected) };
        }
        selected = { handle, name: file.name, archiveHex };
        return { status: "selected", source: sourceOf(selected, result) };
      } catch (error) {
        return commandFailure(error, "read_failed");
      }
    },
    async unlockImportSource(intent) {
      const source = selected;
      if (source === undefined || source.handle !== intent.handle) return rejected("read_failed");
      if (source.locked === undefined) {
        const result = engine.inspect(source.archiveHex, source.keys);
        return "refused" in result ? failure(result) : { status: "selected", source: sourceOf(source, result) };
      }
      const open = (keys: readonly PortabilityKey[], inspection: PortabilityInspection) => {
        selected = { handle: source.handle, name: source.name, archiveHex: source.archiveHex, keys };
        return { status: "selected", source: sourceOf(selected, inspection) } as const;
      };
      if ("recoveryKey" in intent) {
        if (!source.locked.recoveryKey) return rejected("key_required");
        const keyHex = parseRecoveryKey(intent.recoveryKey);
        if (keyHex === null) return rejected("recovery_key_format");
        try {
          const keys = [{ rawKey: { keyHex } }];
          const result = engine.inspect(source.archiveHex, keys);
          if ("refused" in result) return result.refused === "wrong_key" ? rejected("wrong_recovery_key") : failure(result);
          return open(keys, result);
        } catch (error) {
          return commandFailure(error, "read_failed");
        }
      }
      const { passphrase } = intent;
      if (source.locked.passphrase.length === 0) return rejected("key_required");
      const request = selecting;
      try {
        // One recipient at a time: each derivation costs the archive's full Argon2id, so stop at the first that opens it.
        for (const recipient of source.locked.passphrase) {
          const kekHex = await kekFor(passphrase, recipient);
          if (kekHex === undefined) return rejected("wrong_passphrase");
          if (request !== selecting || selected !== source) return cancelled;
          const keys = [{ passphraseKek: { saltHex: recipient.saltHex, kdf: recipient.kdf, kekHex } }];
          const result = engine.inspect(source.archiveHex, keys);
          if ("refused" in result) {
            if (result.refused === "wrong_key") continue;
            return failure(result);
          }
          return open(keys, result);
        }
        return rejected("wrong_passphrase");
      } catch (error) {
        return commandFailure(error, "read_failed");
      }
    },
    async repackImportSource({ handle, passphrase, recoveryKey: withRecoveryKey }) {
      // ADR-0348: an updated copy of the opened archive in the newest format. The original file is never touched; the
      // passphrase stays here (only its derived key reaches Core), and a protected archive stays protected.
      const source = selected;
      if (source === undefined || source.handle !== handle) return rejected("read_failed");
      if (source.locked !== undefined) return rejected("key_required");
      if (passphrase === null ? source.keys !== undefined || withRecoveryKey === true
        : checkNewPassphrase(passphrase, passphrase) !== null) return rejected("invalid_scope");
      let bytes: Uint8Array;
      let recoveryKey: string | undefined;
      try {
        let protect: PortabilityProtect | undefined;
        if (passphrase !== null) {
          const plan = engine.protectPlan();
          if ("refused" in plan) return failure(plan);
          const kekHex = await kekFor(passphrase, plan);
          if (kekHex === undefined) return rejected("invalid_scope");
          protect = { saltHex: plan.saltHex, kdf: plan.kdf, kekHex, ...(withRecoveryKey === true ? { recoveryKey: true } : {}) };
        }
        if (selected !== source) return cancelled;
        const result = engine.repack(source.archiveHex, source.keys ?? [], protect);
        if ("refused" in result) return failure(result);
        if (protect?.recoveryKey === true) {
          const shown = result.recoveryKeyHex === undefined ? null : formatRecoveryKey(result.recoveryKeyHex);
          if (shown === null) return rejected("write_failed");
          recoveryKey = shown;
        }
        bytes = fromHex(result.archiveHex);
      } catch (error) {
        return commandFailure(error, "read_failed");
      }
      const base = source.name.replace(/\.zip$/i, "");
      try {
        return await files.save(ctx, "archive", [{ name: `${base}-updated.zip`, bytes }]) === "cancelled" ? cancelled
          : { status: "saved", ...(recoveryKey === undefined ? {} : { recoveryKey }) };
      } catch {
        return rejected("write_failed");
      }
    },
    async importHistory({ handle, mode }) {
      const source = selected;
      if (source === undefined || source.handle !== handle) return rejected("read_failed");
      if (source.locked !== undefined) return rejected("key_required");
      if (mode !== "read_only") return rejected("unsupported");
      const readOnly = history.readOnly;
      if (readOnly === undefined) return rejected("device_unavailable");
      let imported: PortabilityImportView;
      try {
        const { liveControl, verdicts } = await readOnly.facts(ctx);
        const result = source.keys === undefined
          ? engine.importReadonly(source.archiveHex, liveControl, verdicts)
          : engine.importReadonly(source.archiveHex, liveControl, verdicts, source.keys);
        if ("refused" in result) return failure(result);
        imported = result;
      } catch (error) {
        return commandFailure(error, "read_failed");
      }
      if (selected !== source) return cancelled;
      try {
        await readOnly.stage(ctx, { handle: source.handle, archiveHex: source.archiveHex, view: imported });
      } catch {
        return rejected("write_failed");
      }
      if (selected === source) selected = undefined;
      const count = (kind: PortabilityImportView["objects"][number]["status"]["kind"]) =>
        imported.objects.filter(({ status }) => status.kind === kind).length;
      return {
        status: "imported",
        mode,
        report: {
          source: "archive", destination: mode,
          details: {
            preserved: details("canonical_evidence", count("verified_history")),
            lossy: [
              ...details("unverified_objects", count("unverified")), ...details("stale_control", count("stale_control")),
              ...details("control_needs_live_validation", count("control_needs_live_validation")),
              ...details("quarantined_records", imported.quarantined.length),
            ],
            unverifiableAuthorship: details("unverified_authorship", imported.records.filter(({ downgraded }) => downgraded).length),
            missingMedia: details("missing_media", imported.missingBlobs.length),
          },
        },
      };
    },
  };
}
