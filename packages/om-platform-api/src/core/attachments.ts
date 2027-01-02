import type { ConversationId, MessageId, ProfileExecutionContext } from "./ids";

/** What the sender knows about a file besides its bytes (untrusted display data on the receiving side). */
export interface AttachmentMeta {
  readonly mediaType: string;
  readonly filename?: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  /** One piece of a large file (ADR-0422): it may be offered directly however small it is. */
  readonly piece?: boolean;
}

/** What the person's delivery service advertises for files (`om.blob.spool.v1`); `null` from `limits()` means it offers none. */
export interface AttachmentLimits {
  /** Largest single object in bytes (the file plus a fixed 16 bytes). */
  readonly maxBlobBytes: number;
  readonly maxSpoolBytes?: number;
  readonly maxBlobs?: number;
}

/** Typed refusals before anything leaves the device. The UI owns the words. */
export type AttachmentRefusal =
  | { readonly error: "too_large"; /** Largest allowed file in bytes. */ readonly max: number }
  | { readonly error: "storage_full" | "no_blob_store" | "empty" | "invalid" | "not_found" | "integrity_failure" | "unsupported" | "unavailable" }
  /** ADR-0407: opening only. The file is gone from the Beacon and another of the person's own devices was asked for it. */
  | { readonly error: "asked_own_device" };

export type AttachmentPrepareResult =
  | { readonly ok: true; readonly blobId: string }
  | { readonly ok: false; readonly refusal: AttachmentRefusal };

/** The file of an existing message, for forwarding it (ADR-0410). */
export interface ForwardedFile {
  readonly sourceConversationId: ConversationId;
  /** The source message, as `ForwardMessage` names it. */
  readonly messageId: MessageId;
  /** The id `open` takes for that message's files (in a group, `attachmentMessageId`). */
  readonly fileMessageId: MessageId;
  readonly index: number;
}

export type AttachmentOpenResult =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly mediaType: string; readonly filename?: string }
  | { readonly ok: false; readonly refusal: AttachmentRefusal };

/**
 * The file path of a CoreClient: seal on this device (`prepare`), send with the `SendAttachments` intent, fetch and open
 * on the receiving side (`open`; never automatic). All crypto is Core's; the host only moves ciphertext.
 */
export interface AttachmentApi {
  /** The advertised limits, or `null` when the delivery service holds no files (then every `prepare` is refused). */
  limits(): AttachmentLimits | null;
  prepare(ctx: ProfileExecutionContext, bytes: Uint8Array, meta: AttachmentMeta): Promise<AttachmentPrepareResult>;
  /**
   * Seal a file that is too big for the delivery service so it can be offered straight to the other person
   * (`SendAttachmentsDirect`). Nothing is stored anywhere; Core holds the sealed object while this app runs. Refused with a
   * typed reason when the file would fit the delivery service (use `prepare`) or cannot be sent at all.
   */
  prepareDirect?(ctx: ProfileExecutionContext, bytes: Uint8Array, meta: AttachmentMeta): Promise<AttachmentPrepareResult>;
  /**
   * Seal one file of a message again for `ForwardMessage` (ADR-0410): Core fetches, checks and re-seals it, and the bytes
   * never reach the UI in the clear.
   */
  prepareForward?(ctx: ProfileExecutionContext, file: ForwardedFile): Promise<AttachmentPrepareResult>;
  /** Fetch from the sender's store, check the digest, decrypt. Resolves with a typed refusal, never partial content. */
  /** With `keptOnly`, answers from this device's kept copy or not at all: nothing is fetched (ADR-0473). */
  open(ctx: ProfileExecutionContext, messageId: MessageId, index: number, options?: { readonly keptOnly?: boolean }): Promise<AttachmentOpenResult>;
}
