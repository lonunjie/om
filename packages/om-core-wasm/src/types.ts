// Wire types shared with crates/om-core (host.rs). Binary values are lower-case hex strings.
import type { RejectReason } from "@om/platform-api";

export type NetCall =
  | { readonly call: "publish_key_material"; readonly deviceId: string; readonly bundle: string; readonly opks: readonly string[]; readonly pqopks: readonly string[] }
  /** Best-effort deletion of an older signed-prekey generation's bundle and one-time items, queued ahead of a rotation's publish. */
  | { readonly call: "revoke_key_generation"; readonly deviceId: string; readonly generation: number }
  /**
   * `service` is the Home that holds the device's key pool (the peer's, from the accepted relationship) and `capability`
   * the per-relationship fetch capability the peer issued (hex). Both are absent only for a peer from before fetch
   * capabilities existed.
   */
  | { readonly call: "fetch_key_material"; readonly deviceId: string; readonly service?: string; readonly capability?: string }
  /** The device owner lets the holder of `capability` (hex) fetch this device's bundle: sent to the owner's own Home. */
  | { readonly call: "grant_key_fetch"; readonly deviceId: string; readonly capability: string }
  /** Introduction service (the inviter's own Home): store the descriptor and open the single-use ticket (`payloadLimit`, `expiresAt`). */
  /**
   * An invite's descriptor and its one ticket, named after it. A published address (ADR-0290) names its current ticket
   * (`ticketId`, same first 8 bytes as `inviteId`) and how many requests it takes (`maxUses`, at most 16).
   */
  | { readonly call: "put_invite"; readonly inviteId: string; readonly descriptor: string; readonly expiresAt: number; readonly payloadLimit?: number; readonly ticketId?: string; readonly maxUses?: number }
  /**
   * `GET https://<domain>/.well-known/om` (ADR-0290): no credentials, no redirects, at most 8 KiB; the body's bytes as hex.
   * Not found answers `rejected not_found`, and a domain that cannot be reached `rejected unavailable` (both final).
   */
  | { readonly call: "fetch_well_known"; readonly domain: string }
  /** `service` is the introduction service the link names (the inviter's Home); absent: the host's own Home. */
  | { readonly call: "get_invite"; readonly inviteId: string; readonly service?: string }
  /** `ticketIds`: a published address's tickets that may still be open; absent for an invite. */
  | { readonly call: "revoke_invite"; readonly inviteId: string; readonly ticketIds?: readonly string[] }
  /** A sealed MessageRequest for the introduction service named in the inviter's signed descriptor (`service`). */
  | { readonly call: "submit_intro"; readonly service: string; readonly bytes: string }
  /**
   * `mailbox` is the destination's deposit capability exactly as its RelayEntry carried it; `relayUri` is that entry's
   * relay_uri, so an adapter can refuse a destination at a Home other than the one it is configured for. Both are
   * absent/legacy only for a pass-2 destination: no `relayUri`, and `mailbox` is the bare 16-byte mailbox id.
   */
  | { readonly call: "deposit"; readonly mailbox: string; readonly relayUri?: string; readonly bytes: string; /** Never a notice for the recipient; a Home that cannot promise it answers `not_found` (ADR-0387). */ readonly quiet?: boolean; /** With `quiet`, for our own devices: a Home that will not take it quietly is sent it the ordinary way at once (ADR-0408). */ readonly orLoud?: boolean }
  /** `relayUri` names the Home that holds the mailbox (the route Core bound to it); absent for a legacy mailbox and for an introduction mailbox. */
  | { readonly call: "ack"; readonly mailbox: string; readonly seq: number; readonly kind?: MailboxKind; readonly relayUri?: string; readonly capability?: string }
  /**
   * Store one sealed attachment (`length` ciphertext bytes, handed to `perform` as `extra.ciphertext`). `ownerCap` and
   * `requestId` are Core's choice and must be used as given. Answer `bytes` = the receipt (canonical CBOR `{0: read capability, 1: [locations], 2: digest the store computed, ? 3: expires_at}`, crates/om-core host.rs `BlobReceipt`).
   */
  | { readonly call: "put_blob"; readonly blobId: string; readonly ownerCap: string; readonly requestId: string; readonly digest: string; readonly length: number }
  /** Fetch the ciphertext from the first of `locations` that answers, with `readCap` as the bearer; check it against `digest` and `length`; answer `bytes`. */
  | { readonly call: "get_blob"; readonly locations: readonly string[]; readonly readCap: string; readonly digest: string; readonly length: number }
  /** Remove a blob of ours from the store at `location`. Absent is success. */
  | { readonly call: "delete_blob"; readonly blobId: string; readonly ownerCap: string; readonly location: string }
  /** Device-link ceremony (D24): make sure the short-lived queue exists at `relayUri` and answer its receive capability as `bytes` (hex). */
  | { readonly call: "open_queue"; readonly mailbox: string; readonly relayUri: string }
  /**
   * Device admission (ADR-0377, home-api.md 3.7): have our own Home at `relayUri` accept the admission secret whose hash (hex) this is; a linked
   * device made it for itself. Answer `ok`; `not_found` when the Home predates it; `rejected` `unauthorized` when we do not hold its main secret.
   */
  | { readonly call: "admit_device"; readonly relayUri: string; readonly admissionHash: string }
  /** End that admission. Answer `ok`, also when the Home does not know it. */
  | { readonly call: "remove_device_admission"; readonly relayUri: string; readonly admissionHash: string }
  /**
   * RecoveryStore put (ADR-0199 section 6, ADR-0201): store the sealed record envelope `bytes` at `locator` of the Home at `host[:port]`,
   * with `writeCap` as the bearer. `ifMatch` is the ETag string of the envelope being replaced (absent on the first write).
   * `scope` must be the one the Home advertises, or nothing is sent and the answer is `rejected` `unsupported` (ADR-0459).
   * `requestId` is fixed per staged write: a retry sends the same id and the same bytes. Answer `bytes` = the new ETag as the UTF-8 hex of
   * its string; `rejected` `stale_state` when the ETag moved (Core then reads the record to settle it).
   */
  | { readonly call: "recovery_put"; readonly host: string; readonly port?: number; readonly scope: string; readonly locator: string; readonly writeCap: string; readonly requestId: string; readonly ifMatch?: string; readonly bytes: string }
  /** RecoveryStore get: answer `many` = [ETag string (UTF-8 hex), envelope (hex)]; a wrong capability and an absent record are both `not_found`. */
  | { readonly call: "recovery_get"; readonly host: string; readonly port?: number; readonly scope: string; readonly locator: string; readonly readCap: string }
  /** STUB (recovery): deliver a signed RecoveryRequest (`bytes`, hex) to the account's Home(s). No Home serves it yet: answer `rejected` `unsupported`. */
  | { readonly call: "recovery_request_fanout"; readonly bytes: string }
  /** STUB (recovery): deliver a signed RecoveryVeto (`bytes`, hex) the same way. Answer `rejected` `unsupported`. */
  | { readonly call: "recovery_veto_fanout"; readonly bytes: string }
  /** Owner recovery, per Home (home-api.md 8.2, `POST /v1/recovery/requests`): deliver the exact signed request (`bytes`, hex) to the Home at `host[:port]`. Answer `ok`; the Home answers alike whether or not an inbox exists. */
  | { readonly call: "recovery_request_post"; readonly host: string; readonly port?: number; readonly requestId?: string; readonly bytes: string }
  | { readonly call: "recovery_delete"; readonly host: string; readonly port?: number; readonly scope: string; readonly locator: string; readonly writeCap: string }
  /** A live controller's veto, per Home (`POST /v1/recovery/vetoes`): the signed veto (`bytes`, hex). Answer `ok`. */
  | { readonly call: "recovery_veto_post"; readonly host: string; readonly port?: number; readonly cap?: string; readonly bytes: string }
  /** Read the veto board of one request digest (public). Answer `many` of at most 24 signed vetoes (hex); Core verifies each. */
  | { readonly call: "recovery_veto_read"; readonly host: string; readonly port?: number; readonly requestDigest: string }
  /** The clock of the person's own Beacon (`GET /v1/time`). Answer `bytes`: the Posix seconds as 16 hex digits, or empty from a Beacon too old to say. */
  | { readonly call: "beacon_time"; readonly host: string; readonly port?: number }
  /** Register the controller's recovery inbox (`PUT /v1/recovery/inbox/{inbox_id}`; the inbox id is derived from `accountId`). Answer `ok`; an inbox already held is success. */
  | { readonly call: "recovery_inbox_register"; readonly host: string; readonly port?: number; readonly scope: string; readonly accountId: string; readonly cap: string; readonly recoveryEpoch?: number; readonly requestId?: string }
  /** Drain the inbox. Answer `many`: each item the canonical CBOR map `{0: item id (16 bytes), 1: kind (1 request, 2 veto), 2: signed bytes}` (hex), in arrival order. */
  | { readonly call: "recovery_inbox_drain"; readonly host: string; readonly port?: number; readonly accountId: string; readonly cap: string; readonly recoveryEpoch?: number }
  /** Acknowledge (remove) items by id (hex). An item already gone is success. Answer `ok`. */
  | { readonly call: "recovery_inbox_ack"; readonly host: string; readonly port?: number; readonly accountId: string; readonly cap: string; readonly recoveryEpoch?: number; readonly itemIds: readonly string[] };

/** What a polled id names: a relay mailbox (the default), or an invite's introduction service at the host's own Home. */
export type MailboxKind = "relay" | "intro";

/** Provider-neutral failure classes. `timeout` means the bytes may have been delivered (never a rejection). */
export type NetError =
  | { readonly kind: "unavailable" }
  | { readonly kind: "timeout" }
  | { readonly kind: "not_found" }
  | { readonly kind: "rejected"; readonly reason: RejectReason };

export type NetResult =
  | { readonly result: "ok" }
  | { readonly result: "bytes"; readonly bytes: string }
  | { readonly result: "many"; readonly items: readonly string[] }
  | { readonly result: "err"; readonly error: NetError };

export interface NetOp { readonly id: number; readonly call: NetCall }
export interface Inbound { readonly seq: number; readonly bytes: string }
/** `relayUri` is the Home that holds a relay mailbox (the person may have several); absent for a legacy mailbox and for an introduction mailbox. */
export interface PollTarget { readonly mailbox: string; readonly after: number; readonly kind?: MailboxKind; readonly relayUri?: string; /** The receive capability (hex) to present when the queue is another install's (a device-link ceremony); absent for the host's own mailboxes. */ readonly capability?: string }
export interface Write { readonly key: string; readonly value: string | null }
export interface Commit { readonly id: number; readonly profileId: string; readonly writes: readonly Write[] }
export interface Record { readonly key: string; readonly value: string }

/**
 * The capability a host supplies for relay/introduction/key-material access. The reference Home is one
 * implementation (provider_reference scope); nothing in Core depends on it. A rejected promise is treated as
 * `unavailable`, never as a definitive failure.
 */
export interface Provider {
  /** `extra.ciphertext` carries the staged bytes of a `put_blob`; every other call ignores it. */
  perform(call: NetCall, extra?: PerformExtra): Promise<NetResult>;
  /**
   * What the person's Home advertises for files (`om.blob.spool.v1`), or `null` when it holds none. A rejected promise
   * means "could not find out": the last answer stays in force. Core refuses attachments until this answers.
   */
  blobLimits?(): Promise<BlobLimits | null>;
  /**
   * Where this person's Home keeps recovery records (`om.recovery.store.v1`): its address and `recovery_scope_id` (hex), or `null`
   * when it offers none. A rejected promise means "could not find out". The runtime hands it to Core before an account is created.
   */
  recoveryPlace?(): Promise<RecoveryPlace | null>;
  poll(mailbox: string, after: number, kind?: MailboxKind, relayUri?: string, capability?: string): Promise<readonly Inbound[]>;
  /**
   * `poll` of one of the person's own relay mailboxes for a caller that must know whether the Home answered. It always asks the
   * Home. `complete` is false when a request failed: `items` then holds only what was read before it, and none does not mean that
   * nothing waits. A provider without it is asked with `poll`, whose rejected promise means the same.
   */
  drain?(mailbox: string, after: number, relayUri?: string): Promise<{ readonly items: readonly Inbound[]; readonly complete: boolean }>;
  /**
   * Allocates routes for `count` new mailboxes: a fresh random 16-byte `mailbox` id (hex) for Core to poll, and the
   * `relayUri` and deposit `capability` (hex) peers will use to reach it. Core binds its delivery keys to exactly
   * these. Local work only (no network). `held` names the Home (relayUri) of every offer Core already holds, so a provider with
   * several Homes can fill the thinnest one. A provider without it (none is configured) leaves Core unable to start
   * anything that needs a mailbox; there is no stand-in.
   */
  allocateRoutes?(count: number, held?: readonly string[]): Promise<readonly RouteOffer[]>;
  /**
   * Optional: the transport can tell Core that something newer may be waiting (a wake channel). The runtime then collects
   * at once instead of at its next timer tick. Purely an optimisation: the timer keeps running, so a provider that never
   * calls the listener (or has no wake channel) behaves exactly as before. Returns the unsubscribe.
   */
  onWake?(listener: () => void): () => void;
  /** Prepare a fresh, single-use Room queue and mint request without performing I/O. */
  prepareRoomRoute?(): RoomRouteMint;
  /** Retry this exact request at its named Home. An unavailable answer leaves its outcome unknown. */
  mintRoomRoute?(plan: RoomRouteMint): Promise<RoomRouteOffer | undefined>;
  /** Resolve only on success or success-equivalent not-found at the owning Home. */
  revokeDeposit?(grant: DepositRevocation): Promise<void>;
  /** Keeps or ends the guest place behind a mailbox at this device's own Beacon (ADR-0453); anything else is ignored. */
  settleGuestPlace?(place: GuestPlace): Promise<void>;
  /**
   * Retire a dedicated queue at the Home that holds it (ADR-0229 section 3). `retired` when the Home acknowledged it or says
   * the queue is already gone or tombstoned; `unsupported` when that Home does not offer the operation (nothing was sent).
   * Anything else rejects, and the same request id is retried after a backoff.
   */
  retireQueue?(retirement: QueueRetirement): Promise<"retired" | "unsupported">;
}

export interface PerformExtra { readonly ciphertext?: Uint8Array }

/**
 * One record of a direct transfer between two devices (bytes are lower-case hex). The host maps whatever ordered, reliable
 * channel it has to these; there is no wire codec here and no transport in this package.
 */
export type DirectFrame =
  | { readonly kind: "fetch_blob"; readonly requestId: string; readonly readCap: string; readonly blobId: string; readonly digest: string }
  | { readonly kind: "begin"; readonly transferId: string; readonly totalBytes: number; readonly sha256: string }
  | { readonly kind: "chunk"; readonly transferId: string; readonly offset: number; readonly bytes: string }
  | { readonly kind: "end"; readonly transferId: string }
  | { readonly kind: "ack"; readonly transferId: string; readonly offset: number }
  | { readonly kind: "error"; readonly id: string; readonly code: 1 | 2 | 3 }
  /** ADR-0194: the receiver's authenticated confirmation of a completed transfer (`tag` is 32 bytes). Sent only after the host's durable commit. */
  | { readonly kind: "receipt"; readonly transferId: string; readonly tag: string };

/** Where a direct fetch stands (`null` from the runtime when none is open). */
export interface DirectFetchProgress { readonly state: "idle" | "requested" | "receiving" | "complete" | "committed" | "failed"; readonly held: number }

/** The Home's recovery place (maps to `set_recovery_place`): host name, optional port, 32-byte scope id (hex). */
export interface RecoveryPlace { readonly host: string; readonly port?: number; readonly scope: string }

/** What the store advertises (maps to `set_blob_limits`). `maxBlobBytes` is the largest single ciphertext object. */
export interface BlobLimits { readonly maxBlobBytes: number; readonly maxSpoolBytes?: number; readonly maxBlobs?: number }

/** One new mailbox and the route to it (see Provider.allocateRoutes). */
export interface RouteOffer {
  readonly mailbox: string;
  readonly relayUri: string;
  readonly capability: string;
  /** How much the person prefers this Home: 0 (the default) is their active Home, higher numbers are fallbacks. */
  readonly priority?: number;
}

export interface RoomRouteMint {
  readonly mailbox: string;
  readonly relayUri: string;
  readonly requestId: string;
  readonly ttlSeconds: number;
}

export interface DepositRevocation {
  readonly relayUri: string;
  readonly mailbox: string;
  readonly id: string;
}

/** A dedicated queue to retire: its Home, its mailbox and the durable 128-bit request id every retry reuses. */
export interface QueueRetirement {
  readonly relayUri: string;
  readonly mailbox: string;
  readonly requestId: string;
}

export interface RoomRouteOffer extends RouteOffer, DepositRevocation {
  readonly expiresAt: number;
}

/** Password-hashing settings for a backup file (Argon2id). The host derives the key with exactly these. */
export interface BackupKdf { readonly mKib: number; readonly t: number; readonly p: number }
/** The settings and fresh random salt (hex) for the next backup file. */
export interface BackupPlan { readonly kdf: BackupKdf; readonly salt: string }
/** The public header of a backup file: what the host needs to derive the key for it. */
export interface BackupHeader { readonly version: number; readonly profile: number; readonly kdf: BackupKdf; readonly salt: string; readonly ciphertextLen: number }
/** What a restore did. */
export interface ImportSummary { readonly chatsAdded: number; readonly chatsUpdated: number; readonly chatsSkipped: number; readonly messagesAdded: number }
/** Every reason a backup file is refused, as Core names it (the error code is `backup_<reason>`). */
export const BACKUP_REFUSALS = ["not_a_backup", "unsupported_version", "unsupported_profile", "unsupported_parameters", "truncated", "malformed", "wrong_password", "tampered", "invalid_content", "too_large"] as const;
export type BackupRefusal = typeof BACKUP_REFUSALS[number];

export class CoreCallError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "CoreCallError";
  }
}
/** The host store refused a commit: nothing was released and the operation does not exist. */
export class CoreStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoreStorageError";
  }
}

const HEX = "0123456789abcdef";
export function toHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += HEX.charAt(x >> 4) + HEX.charAt(x & 15);
  return s;
}
export function fromHex(s: string): Uint8Array<ArrayBuffer> {
  if (s.length % 2 !== 0 || !/^[0-9a-f]*$/.test(s)) throw new CoreCallError("invalid", "bad hex");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** The reason behind a backup refusal, or undefined when the error is something else. */
export function backupRefusal(e: unknown): BackupRefusal | undefined {
  if (!(e instanceof CoreCallError) || !e.code.startsWith("backup_")) return undefined;
  const reason = e.code.slice("backup_".length);
  return (BACKUP_REFUSALS as readonly string[]).includes(reason) ? (reason as BackupRefusal) : undefined;
}

export interface GuestPlace { readonly relayUri: string; readonly capability: string; readonly keep: boolean }
