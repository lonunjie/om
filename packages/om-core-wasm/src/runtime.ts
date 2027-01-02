// The async driver around the sans-IO Core: persists every Commit through the profile's EncryptedKv BEFORE telling
// Core it may release anything, performs the persisted network outbox through a Provider (exact retry, same
// identity), polls mailboxes, and fans changes out to observers and subscribers.
import { captureProfileContext, isTerminalOutcome, PACK_FILE_MAX_BYTES } from "@om/platform-api";
import type {
  CallRoute, CallView, AttachmentApi, AttachmentLimits, AttachmentMeta, AttachmentOpenResult, AttachmentPrepareResult, AttachmentRefusal, ForwardedFile,
  CoreClient, CoreIntent, CoreQuery, DecodedExpressive, ExpressiveApi, SavedGif, ExpressivePackInput, ExpressivePackIntent, ExpressivePackQuery, ExpressiveQueryResult, ExpressiveSource, OpenedExpressive, ValidatedExpressiveAsset, EncryptedKv, GroupApi, GroupCallKeyChange, GroupCallView, GroupDetailView, GroupId, GroupEvent, GroupOutbound, GroupInviteView, GroupLinkPreview, GroupMessageView, GroupNoticeView, GroupRejoinView, GroupScopeView, GroupTopicView, CommunityView, GroupStep, GroupSummaryView, HomeSummary, OperationHandle, OperationId, OutcomeClass, PendingOperationView,
  ProfileExecutionContext, ProfileId, QueryResult, RecoveryStatusView, Unsubscribe,
} from "@om/platform-api";
import { asConversationId, asProfileGeneration, asProfileId } from "@om/platform-api";
import type { MessageId } from "@om/platform-api";
import type { ChannelOp, ChannelReply } from "./channels";
import type { PoolOp, PoolReply } from "./pool";
import type { GuestPlace, BackupHeader, BackupPlan, BlobLimits, RecoveryPlace, Commit, DirectFetchProgress, DirectFrame, ImportSummary, Inbound, NetCall, NetOp, NetResult, PollTarget, Provider, DepositRevocation, QueueRetirement, RoomRouteMint, RoomRouteOffer, Record as CoreRecord } from "./types";
import { CoreCallError, CoreStorageError, fromHex, toHex } from "./types";
import { type WasmCore } from "./wasm";
import { createGroupDriver, type BotLinkAnswer } from "./groups-driver";
import type { QueueHost, QueueWork } from "./group-queue";
import { parseGroupCallKeys } from "./group-call-keys";
import { createDirectDriver } from "./direct-driver";
import { dropKept, keepSealed, keptIds, keptSealed } from "./kept-files";
import type { DirectCiphertextCache, DirectDriver, DirectTransport, PickedFile } from "./direct-driver";
import { createRecoveryTicker, randomSessionId } from "./recovery-ticker";
import type { RecoveryTicker } from "./recovery-ticker";
import type { FrameSend, GroupCarriageStatus, GroupCore, GroupDriver, GroupOutItem, HistoryWanted, LargeFrameRef, LargeUpload, SealedFrame } from "./groups-driver";

const KEY_PREFIX = "core/";
/** Sealed attachment bytes waiting for their upload, in the profile's encrypted store (never under `core/`, which is Core's own records). */
const STAGE_PREFIX = "stage/";
/** Refusals of an upload that can clear, after which Core lets the person retry the same message (`RejectReason::retryable`). */
const MAY_CLEAR: ReadonlySet<string> = new Set(["quota", "rate_limited", "unavailable"]);
const PACK_CACHE_PREFIX = "pack-cache/";
const PACK_INVENTORY_KEY = KEY_PREFIX + "expressive-packs";
const PACK_FILE_CHUNK = 4 * 1024 * 1024;
/** The most one expressive-pack command may carry, in hex characters. */
const PACK_COMMAND_BYTES = 16 << 20;
/** How long an advertised-limits answer is trusted before the Home is asked again. */
const LIMITS_TTL_MS = 5 * 60_000;
/** Between recovery ticks while a recovery waits. Days-long waits need no finer credit, and a throttled background tab can still keep up. */
const RECOVERY_TICK_MS = 30_000;

export interface CoreRuntimeOptions {
  readonly core: WasmCore;
  readonly provider: Provider;
  /** The profile's encrypted store (DeviceVault `EncryptedKv`); the profile's vault must already be unlocked. */
  readonly storage: (profileId: ProfileId) => EncryptedKv;
  readonly home: HomeSummary;
  /** Perform the outbox and poll in the background after every change (default true). Tests may drive `flush` by hand. */
  readonly autoDrain?: boolean;
  /** Engineering opt-in for an attached call host. Public builds leave this off. */
  readonly calls?: boolean;
  /** Engineering opt-in for group calls (ADR-0293, ADR-0300). Public builds leave this off until the feature is complete. */
  readonly groupCalls?: boolean;
  /** Engineering opt-in for larger Rooms (ADR-0324, ADR-0330): new Rooms start on profile 4 and a coordinator may raise a Room's limit in place. Public builds leave this off until a phone has been measured at 512 leaves. */
  readonly largeRooms?: boolean;
  /** ENGINEERING ONLY (ADR-0299, ADR-0303): expose the Room's services and bridges as `groups.scope`. Release builds never pass it. */
  readonly roomScope?: boolean;
  /** Engineering opt-in, paired with the expressive-media Wasm artifact. Public builds omit it. */
  readonly expressiveMedia?: boolean;
  /** Hosts sharing one vault between sessions serialize pack writes and cleanup per profile. */
  readonly lockPackCache?: <T>(profileId: ProfileId, work: () => Promise<T>) => Promise<T>;
  readonly callNowMs?: () => number;
  /** Delay before retrying a network operation that was unavailable (default 2000 ms). */
  readonly retryMs?: number;
  /** Poll open profiles' mailboxes at this interval while autoDrain is on (default 0 = only after changes). A function is asked again before every poll and returns the wait in ms, so the host can slow down while nobody is looking (a non-positive answer means 5 s). */
  readonly pollMs?: number | (() => number);
  /**
   * The host driver for groups (ADR-0177, ADR-0189). Given, `client.groups` is the driver: it settles Core's own Commits, deposits
   * and polls the sealed group frames through `provider`, and carries Invite, Accept and Decline over the 1:1 (see `createGroupDriver`).
   * Pass it whenever the module has the group engine, so `groups.available()` is true exactly when the groups module is present.
   * Absent, `client.groups` is the bare engine (tests that carry wires by hand).
   */
  readonly groupDriver?: { readonly retryMs?: number; readonly queue?: QueueHost };
  /**
   * The host driver for direct file transfer (ADR-0194, D109 to D112, D120). Needs a transport (ADR-0158 section 4; only the engineering
   * host passes one, over its open same-Wi-Fi channels, ADR-0339; release builds pass none) and the local ciphertext cache. Given,
   * `client.directDriver` serves offers while a profile is open, fetches with commit before open (also from `attachments.open` for a file
   * with no stored location), and supplies "Send again" (`pickFile` lets the person choose the file again).
   */
  readonly directDriver?: { readonly transport: DirectTransport; readonly cache: DirectCiphertextCache; readonly pickFile?: () => Promise<PickedFile | null>; readonly maxAttempts?: number; readonly retryMs?: number; readonly idleMs?: number; readonly tickMs?: number };
  /**
   * Credit for a recovery of an account this device is waiting on (ADR-0190 section 6, D73, D88). On by default with `autoDrain`; `false`
   * turns it off. `now` is a monotonic clock in ms (default `performance.now`; with none, nothing is credited). It is never a wall clock.
   */
  readonly recoveryTick?: false | { readonly now?: () => number; readonly intervalMs?: number; readonly newSessionId?: () => string };
}

export interface CallDescription {
  readonly kind: "offer" | "answer" | "ice_update";
  readonly seq: number;
  readonly sdp: readonly number[];
}

export interface CallDriver {
  /** Signals may change the host-only descriptions without changing the public CallView. */
  onChange(ctx: ProfileExecutionContext, listener: () => void): Unsubscribe;
  tick(ctx: ProfileExecutionContext): Promise<void>;
  description(ctx: ProfileExecutionContext, callSessionId: string, ice?: boolean): CallDescription | null;
  mediaState(ctx: ProfileExecutionContext, callSessionId: string, state: "active" | "interrupted" | "failed"): Promise<void>;
  routeFacts(ctx: ProfileExecutionContext, callSessionId: string, route: CallRoute): Promise<void>;
  /** One-shot SFrame base keys. Both views are writable and must be cleared after use. */
  takeMediaKeys(ctx: ProfileExecutionContext, callSessionId: string): Promise<{
    readonly generation: 0;
    readonly send: Uint8Array;
    readonly receive: Uint8Array;
  } | null>;
}

/**
 * Group calls (ADR-0293, ADR-0300), present only when the host passed `groupCalls`. Joining and leaving are group intents
 * (`groups.do` with `join_call` / `leave_call`), so their Room messages travel like any other; this reads the state and hands the keys over.
 */
export interface GroupCallDriver {
  /** The Room's calls as this device sees them. Never a key. */
  view(ctx: ProfileExecutionContext, conversationId: GroupId): readonly GroupCallView[];
  /** The key changes since the last take, each handed over once. Every `base` is writable and must be cleared after import. */
  takeKeys(ctx: ProfileExecutionContext): Promise<GroupCallKeyChange[]>;
  /** Run while joined (about once a second): catches up with Room changes, rekeys and drops expired held key messages. */
  tick(ctx: ProfileExecutionContext): Promise<GroupStep>;
}

export interface WasmCoreClient extends CoreClient {
  readonly calls?: CallDriver | undefined;
  readonly groupCalls?: GroupCallDriver | undefined;
  readonly expressive: ExpressiveApi;
  /** Present only when the host passed `directDriver`: the channel driver for direct transfer. `directDriver?.sendAgainFor(ctx)` is the `ConversationServices.sendAgain`. */
  readonly directDriver?: DirectDriver | undefined;
  /** Loads the profile's records, opens it in Core and returns its (frozen) execution context. */
  openProfile(profileId: ProfileId): Promise<ProfileExecutionContext>;
  closeProfile(profileId: ProfileId): void;
  /** Satisfies the UI's ProfileContextSource: the current context of an open profile. */
  contextFor(profileId: ProfileId): ProfileExecutionContext;
  /** Perform owed network operations and poll mailboxes until nothing more moves. Resolves when quiescent. */
  flush(profileId: ProfileId): Promise<void>;
  /** Resolves when no dispatch or drain is in flight. */
  idle(): Promise<void>;
  /**
   * Credit the host's durable monotonic reading (`bootSession` identifies one boot, `elapsedMs` its clock) to every recovery this
   * device is waiting on. Call it at start and regularly; downtime and backwards readings credit nothing (ADR-0190 section 6).
   * `processOnly` says the clock lasts only as long as the page (ADR-0154 section 2, ADR-0313).
   */
  recoveryTick(ctx: ProfileExecutionContext, sample: { readonly bootSession: string; readonly elapsedMs: number; readonly processOnly?: boolean }): Promise<void>;
  /**
   * Runs one engineering-module call (`scope-engines`) inside the runtime's one-at-a-time section, so it cannot meet a
   * commit of the runtime's own. When the answer carries a `step` (`{commit, handle}`, for example `lanAsyncKey.grant` or
   * `lanAsyncKey.openSession`, ADR-0321), that commit is made durable before Core releases its effects, and the profile is
   * drained so what it owes goes out. Resolves with the call's answer.
   */
  runEngineStep<T>(ctx: ProfileExecutionContext, call: () => T): Promise<T>;
  /** Channels (ADR-0365). A change's commit is durable when `do` resolves; nothing here touches the network. */
  readonly channels: { do<O extends ChannelOp>(ctx: ProfileExecutionContext, op: O): Promise<ChannelReply<O>> };
  /** The storage pool (ADR-0419). A change's commit is durable when `do` resolves; the host moves the sealed bytes (`syncPool`). */
  readonly pool: { do(ctx: ProfileExecutionContext, op: PoolOp): Promise<PoolReply> };
  /** Release timers. */
  dispose(): void;
  /** Chat-history backup file (ADR-0184). The host derives the key from the person's password; Core never sees the password. */
  /** The Argon2id settings and a fresh salt for the next file. */
  backupPlan(): BackupPlan;
  /** The profile's history, sealed under `key` (32 bytes derived with `plan`). Refuses with a `backup_*` CoreCallError. */
  exportBackup(ctx: ProfileExecutionContext, plan: BackupPlan, key: Uint8Array): Uint8Array;
  /** A file's public header (settings and salt), without any key. Refuses a non-backup, an unknown version, a short file. */
  inspectBackup(file: Uint8Array): BackupHeader;
  /** Restores a file as read-only history: all of it or none of it, durable before this resolves. */
  importBackup(ctx: ProfileExecutionContext, file: Uint8Array, key: Uint8Array): Promise<ImportSummary>;
  /**
   * The person stopped using one of their Homes (`relayUri` is its route name, `RouteOffer.relayUri`). Every relationship that has
   * another route publishes a new RelaySet version without it and keeps collecting from the dropped route for an overlap
   * (closed at once when `emergency`). Resolves with how many relationships had no other route and so stay on that Home.
   */
  retireHome(ctx: ProfileExecutionContext, relayUri: string, emergency?: boolean): Promise<number>;
  /**
   * After `CloseIdentity` committed (ADR-0294): retire every queue the closed identity holds at a Home, with each queue's admin
   * capability (ADR-0229 section 3). Resolves with how many could not be retired now; the host wipes the device either way.
   */
  purgeClosedIdentity(ctx: ProfileExecutionContext): Promise<number>;
  /** Files: seal, stage, open. Always present on the real client; `limits()` is `null` until the Home advertises a file store. */
  readonly attachments: AttachmentApi & {
    /** Ask the Home again what it advertises and tell Core (also done lazily before `prepare`). */
    refreshLimits(): Promise<AttachmentLimits | null>;
    /** The ciphertext of an outgoing attachment again from its plaintext, staged under the same id (a host that lost its staged bytes). */
    restage(ctx: ProfileExecutionContext, blobId: string, plaintext: Uint8Array): Promise<boolean>;
    /**
     * After a restart a direct offer shows `needsFile` and serves nothing; hand the original file back to serve it again.
     * False when the file is not the one that was offered, or the offer is over.
     */
    arm(ctx: ProfileExecutionContext, blobId: string, plaintext: Uint8Array): Promise<boolean>;
  };
  /**
   * Ordinary groups (ADR-0177), typed. Real only when the module was built with `groups-openmls` (ADR-0187, proposed):
   * the shipped module is not, and `available()` is then false. The group wire in each step's `out` is Core-internal
   * JSON (groups plan Q2): the host carries it, never reads it.
   */
  readonly groups: GroupApi;
  /**
   * The two ends of a direct transfer, as frames for a host-supplied channel (the host driver is not built: no transport is
   * chosen yet). Sender: `serve` each frame received, `pump` while the channel drains. Receiver: `fetchStart`, feed each
   * frame to `fetchHandle` and send what it returns, then `fetchOpen` when the progress says `complete`.
   */
  readonly direct: {
    serve(ctx: ProfileExecutionContext, frame: DirectFrame, channel?: number): Promise<readonly DirectFrame[]>;
    pump(ctx: ProfileExecutionContext, buffered: number, channel?: number): readonly DirectFrame[];
    disconnected(ctx: ProfileExecutionContext, channel: number): void;
    fetchStart(ctx: ProfileExecutionContext, messageId: MessageId, index: number): DirectFrame | null;
    fetchHandle(ctx: ProfileExecutionContext, messageId: MessageId, index: number, frame: DirectFrame): readonly DirectFrame[];
    fetchProgress(ctx: ProfileExecutionContext, messageId: MessageId, index: number): DirectFetchProgress | null;
    /** The verified ciphertext of a completed fetch (`complete`), for the host's local encrypted blob cache; `null` before that. */
    fetchCiphertext(ctx: ProfileExecutionContext, messageId: MessageId, index: number): Uint8Array | null;
    /**
     * The host's durable write of that ciphertext succeeded (ADR-0194). Answers the receipt frame to send to the sender, if its
     * transfer already ended. Call it before `fetchOpen`; with no commit there is no receipt and the sender keeps saying
     * "they say they have it".
     */
    fetchCommitted(ctx: ProfileExecutionContext, messageId: MessageId, index: number): readonly DirectFrame[];
    fetchOpen(ctx: ProfileExecutionContext, messageId: MessageId, index: number): AttachmentOpenResult;
  };
}

interface PrepareJson {
  readonly prepared?: { readonly blobId: string; readonly ciphertext: string };
  readonly refused?: { readonly error: string; readonly max?: number };
  readonly commit: Commit | null;
}
interface ExpressiveFetchJson {
  readonly altText: string;
  readonly call?: NetCallBlob;
}
type ExpressiveOpenJson = Exclude<OpenedExpressive, { readonly state: "renderable" }>
  | (Omit<ValidatedExpressiveAsset, "bytes"> & {
    readonly state: "renderable"; readonly plaintext: string; readonly altText: string;
  });

function packInput(input: ExpressivePackInput): { release: string; control?: string } {
  return { release: toHex(input.release), ...(input.control === undefined ? {} : { control: toHex(input.control) }) };
}

interface OpenJson {
  readonly opened?: { readonly plaintext: string; readonly mediaType: string; readonly filename?: string | null };
  readonly refused?: { readonly error: string; readonly max?: number };
  readonly call?: NetCallBlob;
}
type NetCallBlob = Extract<NetOp["call"], { call: "get_blob" }>;
const REFUSALS: readonly string[] = ["too_large", "storage_full", "no_blob_store", "empty", "invalid", "not_found", "integrity_failure", "unsupported"];
function refusalOf(r: { readonly error: string; readonly max?: number } | undefined): AttachmentRefusal {
  if (r?.error === "too_large") return { error: "too_large", max: r.max ?? 0 };
  const e = r?.error ?? "invalid";
  return { error: (REFUSALS.includes(e) ? e : "invalid") as Exclude<AttachmentRefusal["error"], "too_large"> };
}

interface GroupJson { readonly refused?: string; readonly reply?: { readonly events: readonly GroupEvent[]; readonly out: readonly GroupOutbound[] }; readonly commit?: Commit | null }
interface StepJson { readonly commit: Commit | null; readonly handle: OperationHandle | null }
interface ReleasedJson { readonly profileId: string; readonly changedOperations: readonly string[] }

/** The bridge sends a body shared by several destinations once; the later entries name it by index (`same`). */
function withWires<T extends { wire: unknown }>(list: readonly T[]): T[] {
  return list.map((e) => {
    const { same, ...rest } = e as T & { same?: number };
    return same === undefined ? e : ({ ...rest, wire: list[same]?.wire } as unknown as T);
  });
}
const ctxOf = (x: ProfileExecutionContext): ProfileExecutionContext => captureProfileContext(x.profileId, x.generation);

export function createCoreRuntime(opts: CoreRuntimeOptions): Promise<WasmCoreClient> {
  const { core, provider } = opts;
  let recoveryTicker: RecoveryTicker | null = null;
  const resumeOff: (() => void)[] = [];
  const autoDrain = opts.autoDrain ?? true;
  const retryMs = opts.retryMs ?? 2000;
  const pollMs = opts.pollMs ?? 0;
  const pollEvery = (): number => (typeof pollMs === "function" ? pollMs() : pollMs);
  const openProfiles = new Set<ProfileId>();
  core.call({
    cmd: "init", home: opts.home,
    ...(opts.calls === true ? { calls: true } : {}),
    ...(opts.groupCalls === true ? { groupCalls: true } : {}),
    ...(opts.largeRooms === true ? { largeRooms: true } : {}),
    ...(opts.expressiveMedia === true ? { expressiveMedia: true } : {}),
  });
  const expressiveEnabled = opts.expressiveMedia === true && core.call({ cmd: "expressive_available" }) === true;

  let tail: Promise<unknown> = Promise.resolve();
  /** All state-changing calls run strictly one at a time (Core allows one outstanding commit). */
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };

  const observers = new Map<string, Set<(o: OutcomeClass) => void>>();
  const subscribers = new Set<{ readonly selector: CoreQuery; readonly listener: (r: never) => void; last: string }>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const draining = new Map<string, Promise<void>>();
  const following = new Map<string, Promise<void>>(); // the one further drain waiting behind a running one
  const retrying = new Set<string>(); // profiles with a retry timer already set
  const inflight = new Set<string>();
  const callTimers = new Map<ProfileId, ReturnType<typeof setTimeout>>();
  let disposed = false;
  let wakeOff: (() => void) | undefined;

  const key = (profileId: string, op: string): string => `${profileId}\u0000${op}`;

  /** Keep a few route offers in Core so an intent that needs a new mailbox never waits on the provider adapter. */
  const OFFER_TARGET = 4;
  async function topUpRoutes(): Promise<void> {
    if (!provider.allocateRoutes) return;
    try {
      const held = core.call({ cmd: "supply_routes", routes: [] }) as number;
      if (held >= OFFER_TARGET) return;
      core.call({ cmd: "supply_routes", routes: await provider.allocateRoutes(OFFER_TARGET - held, core.call({ cmd: "offer_homes" }) as string[]) });
    } catch { /* no routes: Core refuses what needs a mailbox as unavailable; nothing is invented */ }
  }
  const ROOM_MINT = "gdrv/room-mint/v1";
  const MINT_REPLAY_MS = 600_000;
  type MintJournal = { readonly startedAt: number; readonly plan: RoomRouteMint; readonly offer?: RoomRouteOffer };

  /** Pending requests and their results stay in the vault until Core commits ownership. */
  const settleRoomMint = (ctx: ProfileExecutionContext, topUp = false): Promise<void> => exclusive(async () => {
    if (!provider.prepareRoomRoute || !provider.mintRoomRoute || !provider.revokeDeposit) return;
    const execution = ctxOf(ctx);
    const kv = opts.storage(ctx.profileId);
    const read = await kv.get(ROOM_MINT);
    if (!read.ok) return;
    let pending = read.value === undefined ? undefined : JSON.parse(new TextDecoder().decode(read.value)) as MintJournal;
    const now = Date.now();
    const supply = (routes: readonly RoomRouteOffer[]): number =>
      core.call({ cmd: "supply_room_routes", ctx: execution, routes }) as number;
    const clearOrOffer = async (offer: RoomRouteOffer, activeHome: string): Promise<boolean> => {
      const { relayUri, mailbox, id } = offer;
      const grant = { relayUri, mailbox, id };
      if (!(core.call({ cmd: "room_grant_claimed", ctx: execution, grant }) as boolean)) {
        if (offer.relayUri === activeHome && offer.expiresAt > now / 1000) {
          if (topUp) supply([offer]);
          return false;
        }
        const retired = core.call({ cmd: "retire_room_grant", ctx: execution, grant, expiresAt: offer.expiresAt }) as { commit: Commit | null };
        await commit(retired.commit, execution);
      }
      return (await kv.delete(ROOM_MINT)).ok;
    };
    if (!topUp && pending?.offer === undefined) return;
    const proposed = provider.prepareRoomRoute();
    if (pending?.offer !== undefined) {
      if (!(await clearOrOffer(pending.offer, proposed.relayUri))) return;
      pending = undefined;
    }
    if (!topUp || supply([]) > 0) return;
    if (pending === undefined || pending.startedAt > now || now >= pending.startedAt + MINT_REPLAY_MS) {
      pending = { startedAt: now, plan: proposed };
      if (!(await kv.put(ROOM_MINT, new TextEncoder().encode(JSON.stringify(pending)))).ok) return;
    }
    const offer = await provider.mintRoomRoute(pending.plan);
    if (offer === undefined) return;
    if (!(await kv.put(ROOM_MINT, new TextEncoder().encode(JSON.stringify({ ...pending, offer })))).ok) return;
    await clearOrOffer(offer, proposed.relayUri);
  }).catch(() => undefined);

  const query = (q: CoreQuery): unknown => core.call({ cmd: "query", query: q });

  // ---------------------------------------------------------------------------------------------- files
  let limits: AttachmentLimits | null = null;
  let limitsAt = 0;
  async function refreshLimits(): Promise<AttachmentLimits | null> {
    if (!provider.blobLimits) return limits;
    let found: BlobLimits | null;
    try { found = await provider.blobLimits(); } catch { return limits; } // could not find out: the last answer stays in force
    limitsAt = Date.now();
    limits = found === null ? null : { maxBlobBytes: found.maxBlobBytes, ...(found.maxSpoolBytes === undefined ? {} : { maxSpoolBytes: found.maxSpoolBytes }), ...(found.maxBlobs === undefined ? {} : { maxBlobs: found.maxBlobs }) };
    core.call({ cmd: "set_blob_limits", limits: found === null ? null : { maxBlobBytes: found.maxBlobBytes, maxSpoolBytes: found.maxSpoolBytes ?? 0, maxBlobs: found.maxBlobs ?? 0 } });
    return limits;
  }
  // The recovery place (ADR-0200): read once from the Home's capabilities and handed to Core, so an account made now carries it on its key
  // sheet and writes its record (ADR-0199). Failure to find out leaves the last answer (none at first: the key is then shown alone).
  let placeKnown = false;
  async function ensureRecoveryPlace(): Promise<void> {
    if (placeKnown || !provider.recoveryPlace) return;
    let found: RecoveryPlace | null;
    try { found = await provider.recoveryPlace(); } catch { return; }
    placeKnown = true;
    core.call({ cmd: "set_recovery_place", place: found === null ? null : { host: found.host, ...(found.port === undefined ? {} : { port: found.port }), scope: found.scope } });
  }
  const ensureLimits = async (): Promise<void> => { if (limits === null || Date.now() - limitsAt > LIMITS_TTL_MS) await refreshLimits(); };
  async function stage(profileId: ProfileId, blobId: string, ciphertext: Uint8Array): Promise<boolean> {
    try { return (await opts.storage(profileId).put(STAGE_PREFIX + blobId, ciphertext)).ok; } catch { return false; }
  }
  async function unstage(profileId: ProfileId, blobId: string): Promise<void> {
    try { await opts.storage(profileId).delete(STAGE_PREFIX + blobId); } catch { /* a leftover is sealed ciphertext and is swept with the profile */ }
  }

  function emitQueries(profileId: string): void {
    for (const s of [...subscribers]) {
      if (s.selector.kind !== "GetProfileList" && s.selector.ctx.profileId !== profileId) continue;
      let result: unknown;
      try { result = query(s.selector); } catch { continue; } // the profile closed or the context went stale
      const json = JSON.stringify(result);
      if (json === s.last) continue;
      s.last = json;
      (s.listener as (r: unknown) => void)(result);
    }
  }

  // The change feed (ADR-0209): Core's own commit stream. A commit that is durable and released is the only moment any view can read
  // differently, so each one tells the listeners which profile changed (no content). Local only: it neither causes nor shows traffic.
  const changeListeners = new Set<(profileId: ProfileId) => void>();
  const notifyChange = (profileId: string): void => {
    for (const l of [...changeListeners]) { try { l(asProfileId(profileId)); } catch { /* a listener must not break Core's release */ } }
  };

  function release(released: ReleasedJson, ctx: ProfileExecutionContext): void {
    for (const op of released.changedOperations) {
      const set = observers.get(key(released.profileId, op));
      if (!set || set.size === 0) continue;
      const outcome = core.call({ cmd: "outcome", ctx, operationId: op }) as OutcomeClass | null;
      if (outcome) for (const l of [...set]) l(outcome);
    }
    emitQueries(released.profileId);
    notifyChange(released.profileId);
    scheduleCallTick(ctx);
    recoveryTicker?.wake(released.profileId); // an observation may have started a wait
  }

  /** Make a Commit durable, then (and only then) let Core release its effects. */
  async function commit(c: Commit | null, ctx: ProfileExecutionContext): Promise<void> {
    if (!c) return;
    const kv = opts.storage(asProfileId(c.profileId));
    let failure: string | undefined;
    try {
      for (const w of c.writes) {
        const r = w.value === null ? await kv.delete(KEY_PREFIX + w.key) : await kv.put(KEY_PREFIX + w.key, fromHex(w.value));
        if (!r.ok) { failure = r.reason; break; }
      }
    } catch (e) {
      failure = e instanceof Error ? e.message : "storage";
    }
    const released = core.call({ cmd: "finish_commit", commitId: c.id, ok: failure === undefined }) as ReleasedJson;
    if (failure !== undefined) throw new CoreStorageError(`could not persist (${failure}); nothing was released`);
    release(released, ctx);
  }

  async function readRecords(profileId: ProfileId): Promise<CoreRecord[]> {
    const kv = opts.storage(profileId);
    const listed = await kv.list();
    if (!listed.ok) {
      if (listed.reason === "not_found") return [];
      throw new CoreStorageError(`cannot list profile records (${listed.reason})`);
    }
    const out: CoreRecord[] = [];
    for (const k of listed.keys.filter((x) => x.startsWith(KEY_PREFIX))) {
      const r = await kv.get(k);
      if (!r.ok) throw new CoreStorageError(`cannot read ${k} (${r.reason})`);
      if (r.value !== undefined) out.push({ key: k.slice(KEY_PREFIX.length), value: toHex(r.value) });
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------- network

  function scheduleRetry(profileId: ProfileId): void {
    // One retry per profile: a second timer would be a second chain of retries, and polling would add one more each time.
    if (disposed || !autoDrain || retryMs <= 0 || retrying.has(profileId)) return;
    retrying.add(profileId);
    const t = setTimeout(() => { timers.delete(t); retrying.delete(profileId); void flush(profileId); }, retryMs);
    timers.add(t);
  }

  async function runOp(ctx: ProfileExecutionContext, op: NetOp): Promise<boolean> {
    const id = key(ctx.profileId, String(op.id));
    if (inflight.has(id)) return false;
    inflight.add(id);
    try {
      let result: NetResult;
      try {
        if (op.call.call === "put_blob") {
          const staged = await opts.storage(ctx.profileId).get(STAGE_PREFIX + op.call.blobId);
          if (!staged.ok) result = { result: "err", error: { kind: "unavailable" } }; // the store could not be read now: retry, never reject
          else if (staged.value === undefined) result = { result: "err", error: { kind: "rejected", reason: "not_found" } }; // the sealed bytes are gone: say so, do not upload nothing
          else result = await provider.perform(op.call, { ciphertext: staged.value });
        } else result = await provider.perform(op.call);
      } catch { result = { result: "err", error: { kind: "unavailable" } }; }
      // ADR-0407: a copy of what the store now holds is kept while another of the person's devices could ask for it.
      if (op.call.call === "put_blob" && result.result !== "err") await keepCopy(ctx, op.call.blobId);
      // Once the store has the object (or refused it for good) the staged copy has no further use.
      const refused = op.call.call === "put_blob" && result.result === "err" && result.error.kind === "rejected" ? result.error.reason : undefined;
      const mayClear = refused !== undefined && MAY_CLEAR.has(refused);
      if (op.call.call === "put_blob" && (result.result !== "err" || (refused !== undefined && !mayClear))) await unstage(ctx.profileId, op.call.blobId);
      const progressed = !(result.result === "err" && (result.error.kind === "unavailable" || result.error.kind === "timeout"));
      await exclusive(async () => {
        const step = core.call({ cmd: "net_result", ctx, netId: op.id, result }) as StepJson;
        await commit(step.commit, ctx);
        if (opts.calls === true && step.commit === null) { emitQueries(ctx.profileId); scheduleCallTick(ctx); }
        // Refused for now (a full store): the message stays and its Retry uploads the same bytes. A group send is dropped, and its bytes with it.
        if (mayClear && op.call.call === "put_blob") {
          const swept = core.call({ cmd: "sweep_kept_files", ctx, blobIds: [op.call.blobId] }) as { gone?: string[]; commit?: Commit | null };
          await commit(swept.commit ?? null, ctx);
          if (swept.gone?.includes(op.call.blobId) === true) await unstage(ctx.profileId, op.call.blobId);
        }
      });
      return progressed;
    } finally {
      inflight.delete(id);
    }
  }

  /** Whether a sealed copy of `blobId` is worth keeping, and in which store (ADR-0407, ADR-0416). */
  async function keptPool(ctx: ProfileExecutionContext, blobId: string): Promise<"sent" | "received" | null> {
    return exclusive(async () => {
      const r = core.call({ cmd: "keeps_file", ctx, blobId }) as { keep?: boolean; received?: boolean; commit?: Commit | null } | null;
      await commit(r?.commit ?? null, ctx);
      return r?.keep === true ? (r.received === true ? "received" : "sent") : null;
    });
  }

  async function keepCopy(ctx: ProfileExecutionContext, blobId: string): Promise<void> {
    const pool = await keptPool(ctx, blobId);
    if (pool === null) return;
    const staged = await opts.storage(ctx.profileId).get(STAGE_PREFIX + blobId);
    if (staged.ok && staged.value !== undefined) await keepSealed(opts.storage(ctx.profileId), blobId, staged.value, pool);
  }

  /** ADR-0416: copies of files whose message was deleted or has disappeared are dropped, here and on our own Beacon. */
  async function sweepKept(ctx: ProfileExecutionContext): Promise<void> {
    const kv = opts.storage(ctx.profileId);
    const blobIds = await keptIds(kv);
    const gone = await exclusive(async () => {
      const r = core.call({ cmd: "sweep_kept_files", ctx, blobIds }) as { gone?: string[]; commit?: Commit | null } | null;
      await commit(r?.commit ?? null, ctx);
      return r?.gone ?? [];
    });
    if (gone.length > 0) await dropKept(kv, gone);
  }

  /** ADR-0407, ADR-0416: another of the person's devices asked for a file: put the kept copy where it can read it. */
  async function serveFileWants(ctx: ProfileExecutionContext): Promise<boolean> {
    const wants = core.call({ cmd: "file_wants", ctx }) as string[] | null;
    let any = false;
    for (const blobId of wants ?? []) {
      const held = await keptSealed(opts.storage(ctx.profileId), blobId);
      if (held === null) continue; // the store could not be read now: the ask stays for the next drain
      await exclusive(async () => {
        const staged = held !== undefined && (await stage(ctx.profileId, blobId, held));
        const r = core.call({ cmd: "answer_file_want", ctx, blobId, ...(staged ? { ciphertext: toHex(held) } : {}) }) as { queued?: boolean; commit?: Commit | null };
        await commit(r.commit ?? null, ctx);
        if (r.queued === true) any = true;
        else if (staged) await unstage(ctx.profileId, blobId);
      });
    }
    return any;
  }

  async function pollOnce(ctx: ProfileExecutionContext): Promise<boolean> {
    let any = false;
    const targets = core.call({ cmd: "poll_targets", ctx }) as PollTarget[];
    for (const t of targets) {
      let items: readonly Inbound[];
      try { items = await provider.poll(t.mailbox, t.after, t.kind, t.relayUri, t.capability); } catch { continue; }
      if (items.length === 0) continue;
      any = true;
      await exclusive(async () => {
        const step = core.call({ cmd: "inbound", ctx, mailbox: t.mailbox, items }) as StepJson;
        await commit(step.commit, ctx);
      });
    }
    return any;
  }

  /** The file going up now, per profile: one at a time, beside everything else, so that a large one on a slow connection holds up no message. */
  const uploads = new Map<ProfileId, Promise<boolean>>();
  /** A flush asked for while a drain runs: it goes round once more instead of waiting for its upload. */
  const asked = new Set<ProfileId>();
  /** Ends a drain's wait for its upload. */
  const nudges = new Map<ProfileId, () => void>();

  /** Starts the next upload unless one is on its way; `failed` holds what did not get through in this drain (left for the retry). */
  function uploadNext(ctx: ProfileExecutionContext, ops: readonly NetOp[], failed: Set<string>): Promise<boolean> | undefined {
    const running = uploads.get(ctx.profileId);
    if (running !== undefined) return running;
    const op = ops.find((o) => o.call.call === "put_blob" && !failed.has(String(o.id)));
    if (op === undefined) return undefined;
    const run = runOp(ctx, op).catch(() => false).then((moved) => {
      uploads.delete(ctx.profileId);
      if (!moved) failed.add(String(op.id));
      return moved;
    });
    uploads.set(ctx.profileId, run);
    return run;
  }

  async function drainLoop(profileId: ProfileId): Promise<void> {
    const failed = new Set<string>();
    for (let round = 0; round < 50 && !disposed; round++) {
      const ctx = ctxOf(core.call({ cmd: "context_for", profileId }) as ProfileExecutionContext);
      // ADR-0193: device-enrollment notices that are due go out (a no-op that commits nothing when none is owed).
      if (round === 0) await exclusive(async () => { await commit((core.call({ cmd: "notice_tick", ctx }) as StepJson).commit, ctx); });
      if (round === 0) await sweepKept(ctx).catch(() => undefined); // never holds up delivery
      // A request to join by a link is sealed as soon as the link's record arrives, and needs a Room route ready then.
      if (groupDriver !== undefined && groupCore.available() && groupCore.invites(ctx).some((i) => i.link !== undefined && i.state === "accepted")) await settleRoomMint(ctx, true);
      const ops = core.call({ cmd: "net_ops", ctx }) as NetOp[];
      let moved = false;
      const upload = uploadNext(ctx, ops, failed);
      for (const op of ops) if (op.call.call !== "put_blob" && (await runOp(ctx, op))) moved = true;
      if (await pollOnce(ctx)) moved = true;
      if (await serveFileWants(ctx)) moved = true;
      if (groupDriver !== undefined && (await groupDriver.flush(ctx))) moved = true; // group frames, the 1:1 lane, held frames, route updates
      if (moved) continue;
      if (upload !== undefined) {
        // Only the file is left to wait for. New work (a message written meanwhile, a poll) goes round again at once; waiting is no round.
        if (!asked.delete(profileId)) {
          if ((core.call({ cmd: "net_ops", ctx }) as NetOp[]).some((o) => o.call.call !== "put_blob")) scheduleRetry(profileId);
          await Promise.race([upload, new Promise<void>((resolve) => { nudges.set(profileId, resolve); })]);
          nudges.delete(profileId);
          asked.delete(profileId);
        }
        round -= 1;
        continue;
      }
      if ((core.call({ cmd: "net_ops", ctx }) as NetOp[]).length > 0) scheduleRetry(profileId);
      return;
    }
    // Stopped for its length, not for want of work.
    await uploads.get(profileId);
    scheduleRetry(profileId);
  }

  function flush(profileId: ProfileId): Promise<void> {
    if (draining.has(profileId)) { asked.add(profileId); nudges.get(profileId)?.(); }
    const waiting = following.get(profileId);
    if (waiting) return waiting;
    const running = draining.get(profileId);
    if (running) {
      // Run once more so late work is not missed. Everyone who asks during this drain shares that one further drain.
      const next = running.then(() => { following.delete(profileId); return flush(profileId); });
      following.set(profileId, next);
      return next;
    }
    const p = drainLoop(profileId).catch(() => undefined).finally(() => { draining.delete(profileId); asked.delete(profileId); });
    draining.set(profileId, p);
    return p;
  }

  const kick = (profileId: ProfileId): void => { if (autoDrain && !disposed) void flush(profileId); };

  async function askOwnDevices(ctx: ProfileExecutionContext, messageId: MessageId, index: number): Promise<boolean> {
    const asked = await exclusive(async () => {
      const r = core.call({ cmd: "ask_for_file", ctx, messageId, index }) as { asked?: boolean; commit?: Commit | null } | null;
      await commit(r?.commit ?? null, ctx);
      return r?.asked === true;
    });
    if (asked) kick(ctx.profileId);
    return asked;
  }

  /**
   * A sealed file from its store. A copy kept for the person's other devices is used first, with no fetch (ADR-0416): Core
   * allowed the fetch before this is called, so the message is still shown, and it checks the digest before it opens.
   * Where the file is gone from its store, another of this person's devices is asked for it (ADR-0407, ADR-0416).
   */
  async function fetchSealed(ctx: ProfileExecutionContext, call: NetCall, messageId: MessageId, index: number, blobId: string | undefined): Promise<{ readonly ok: true; readonly bytes: string } | { readonly ok: false; readonly refusal: AttachmentRefusal }> {
    const held = blobId === undefined ? undefined : await keptSealed(opts.storage(ctx.profileId), blobId);
    if (held) return { ok: true, bytes: toHex(held) };
    let got: NetResult;
    try { got = await provider.perform(call); } catch { got = { result: "err", error: { kind: "unavailable" } }; }
    if (got.result === "bytes") return { ok: true, bytes: got.bytes };
    const e = got.result === "err" ? got.error : { kind: "unavailable" as const };
    if (e.kind === "not_found" && (await askOwnDevices(ctxOf(ctx), messageId, index))) return { ok: false, refusal: { error: "asked_own_device" } };
    return { ok: false, refusal: { error: e.kind === "not_found" ? "not_found" : "unavailable" } };
  }

  /** ADR-0416: once a received file has opened, its sealed bytes are kept for the person's other devices. */
  async function keepReceived(ctx: ProfileExecutionContext, blobId: string | undefined, sealed: string): Promise<void> {
    if (blobId !== undefined && (await keptPool(ctx, blobId)) === "received") {
      await keepSealed(opts.storage(ctx.profileId), blobId, fromHex(sealed), "received");
    }
  }

  /** The end of every seal: durable first, then the sealed bytes staged for the upload. */
  async function keepPrepared(ctx: ProfileExecutionContext, r: PrepareJson): Promise<AttachmentPrepareResult> {
    await commit(r.commit, ctx); // the identities are durable before the sealed bytes are used
    if (r.prepared === undefined) return { ok: false, refusal: refusalOf(r.refused) };
    if (!(await stage(ctx.profileId, r.prepared.blobId, fromHex(r.prepared.ciphertext)))) return { ok: false, refusal: { error: "unavailable" } };
    return { ok: true, blobId: r.prepared.blobId };
  }

  // ---------------------------------------------------------------------------------------------- client

  /** One group command: the typed refusal or `{reply, commit}`. */
  const groupCall = (cmd: Record<string, unknown>): Promise<GroupJson> => Promise.resolve(core.call(cmd) as GroupJson);
  async function groupStep(r: GroupJson, ctx: ProfileExecutionContext): Promise<GroupStep> {
    if (r.refused !== undefined || r.reply === undefined) return { ok: false, refused: r.refused ?? "invalid" };
    await commit(r.commit ?? null, ctx); // the step is durable before any outbound is handed to the host
    return { ok: true, events: r.reply.events, out: withWires(r.reply.out) };
  }
  const groupView = (cmd: Record<string, unknown>): Record<string, unknown> => {
    const v = core.call(cmd) as Record<string, unknown>;
    return v["refused"] === undefined ? v : {};
  };

  const kvCommit = async (r: { readonly commit?: Commit | null }, ctx: ProfileExecutionContext): Promise<void> => { await commit(r.commit ?? null, ctx); };
  const frames = async (r: { readonly sealed?: readonly SealedFrame[]; readonly refused?: string; readonly commit?: Commit | null }, ctx: ProfileExecutionContext): Promise<FrameSend> => {
    if (r.refused !== undefined || r.sealed === undefined) return { ok: false, refused: r.refused ?? "invalid" };
    await kvCommit(r, ctx); // durable before a wrapper is deposited
    return { ok: true, sealed: r.sealed };
  };
  const groupCore: GroupCore = {
    onChange: (listener) => { changeListeners.add(listener); return () => { changeListeners.delete(listener); }; },
    available: () => core.call({ cmd: "groups_available" }) === true,
    do: (ctx, intent) => exclusive(async () => {
      await topUpRoutes(); // a group link names this Home, which Core knows from the offers it holds in memory only (none after a restart)
      return groupStep(await groupCall({ cmd: "group_do", ctx: ctxOf(ctx), intent }), ctx);
    }),
    receive: (ctx, from, wire) => exclusive(async () => groupStep(await groupCall({ cmd: "group_receive", ctx: ctxOf(ctx), from, wire }), ctx)),
    rejoin: (ctx) => {
      try {
        const view = groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "rejoin" } }) as { rejoin?: GroupRejoinView };
        if (view.rejoin !== undefined) return view.rejoin;
      } catch { /* A module without the query can still display its other group views. */ }
      return { contacts: [], pending: [], reviews: [] };
    },
    list: (ctx) => (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "groups" } }) as { groups?: GroupSummaryView[] }).groups ?? [],
    get: (ctx, conversationId) => (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "group", conversationId } }) as { group?: GroupDetailView }).group ?? null,
    invites: (ctx) => ((groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "invites" } }) as { invites?: (GroupInviteView & { releases?: unknown; intentId?: unknown })[] }).invites ?? [])
      .map((inv) => {
        const rest: Record<string, unknown> = { ...inv };
        delete rest.releases;
        delete rest.intentId;
        delete rest.rejoin;
        delete rest.approved;
        if (inv.link !== undefined) {
          const l = inv.link as unknown as { joinRef: string; expiresS: number; asks: number; ended?: boolean };
          rest.link = { joinRef: l.joinRef, expiresAt: l.expiresS, reached: l.asks > 0, ended: l.ended === true };
        }
        return rest as unknown as GroupInviteView;
      }),
    // No link, and a module without the query, read as `null`.
    linkPreview: (ctx, text) => {
      try { return (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "link_preview", text } }) as { link?: GroupLinkPreview }).link ?? null; } catch { return null; }
    },
    messages: (ctx, conversationId) => (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "messages", conversationId } }) as { messages?: GroupMessageView[] }).messages ?? [],
    notices: (ctx, conversationId) => (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "notices", conversationId } }) as { notices?: GroupNoticeView[] }).notices ?? [],
    // A module without the query reads as empty rather than failing the screen.
    recentChanges: (ctx, conversationId) => {
      try { return (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "recent_changes", conversationId } }) as { notices?: GroupNoticeView[] }).notices ?? []; } catch { return []; }
    },
    communities: (ctx) => {
      try { return (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "communities" } }) as { communities?: CommunityView[] }).communities ?? []; } catch { return []; }
    },
    // A module without the query (an older groups module) reads as empty rather than failing the screen.
    topics: (ctx: ProfileExecutionContext, conversationId: GroupId) => {
      try { return (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "topics", conversationId } }) as { topics?: GroupTopicView[] }).topics ?? []; } catch { return []; }
    },
    ...(opts.roomScope !== true ? {} : {
      scope: (ctx: ProfileExecutionContext, conversationId: GroupId) => {
        try { return (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "scope", conversationId } }) as { scope?: GroupScopeView[] }).scope ?? []; } catch { return []; }
      },
      botLink: (link: string, blob?: string): BotLinkAnswer => {
        try { return core.call({ cmd: "bot_link", link, nowMs: Date.now(), ...(blob === undefined ? {} : { blob }) }) as BotLinkAnswer; } catch { return { refused: "bot_link_invalid" }; }
      },
    }),
    settle: (ctx) => exclusive(async () => groupStep(await groupCall({ cmd: "group_settle", ctx: ctxOf(ctx) }), ctx)),
    keyUpdates: (ctx) => exclusive(async () => groupStep(await groupCall({ cmd: "group_key_updates", ctx: ctxOf(ctx) }), ctx)),
    held: (ctx) => {
      const r = core.call({ cmd: "group_held_invitations", ctx: ctxOf(ctx) }) as { invitations?: { relationshipId: string; inviteId: string; groupName: string; receivedS: number }[]; overflow?: { invites: number; replies: number } };
      return {
        invitations: (r.invitations ?? []).map((i) => ({ relationshipId: asConversationId(i.relationshipId), inviteId: i.inviteId, groupName: i.groupName, receivedMs: i.receivedS > 0 ? i.receivedS * 1000 : null })),
        overflow: { invites: r.overflow?.invites ?? 0, replies: r.overflow?.replies ?? 0 },
      };
    },
    ackHeldOverflow: (ctx) => exclusive(async () => { await kvCommit(core.call({ cmd: "group_lane_overflow_ack", ctx: ctxOf(ctx) }) as { commit?: Commit | null }, ctx); }),
    outbox: (ctx) => withWires((core.call({ cmd: "group_outbox", ctx: ctxOf(ctx) }) as { items: GroupOutItem[] }).items),
    status: (ctx) => core.call({ cmd: "group_carriage_status", ctx: ctxOf(ctx) }) as GroupCarriageStatus,
    guestPlaces: (ctx) => (core.call({ cmd: "group_guest_places", ctx: ctxOf(ctx) }) as { places: GuestPlace[] }).places,
    frameSend: (ctx, to, wire) => exclusive(async () => frames(core.call({ cmd: "group_frame_send", ctx: ctxOf(ctx), to, wire }) as never, ctx)),
    outboxDone: (ctx, ids) => exclusive(async () => { await kvCommit(core.call({ cmd: "group_outbox_done", ctx: ctxOf(ctx), ids }) as { commit?: Commit | null }, ctx); }),
    laneSend: (ctx, relationshipId, wire) => exclusive(async () => {
      const r = core.call({ cmd: "group_lane_send", ctx: ctxOf(ctx), relationshipId, wire }) as { refused?: string; commit?: Commit | null };
      if (r.refused !== undefined) return { ok: false as const, refused: r.refused };
      await kvCommit(r, ctx);
      return { ok: true as const };
    }),
    queueWork: (ctx) => (core.call({ cmd: "group_queue_work", ctx: ctxOf(ctx) }) as { work?: QueueWork[] }).work ?? [],
    queueDone: (ctx, conversationId, done) => exclusive(async () => { await kvCommit(core.call({ cmd: "group_queue_done", ctx: ctxOf(ctx), conversationId, done }) as { commit?: Commit | null }, ctx); }),
    queueAlerts: (ctx, conversationId, on) => exclusive(async () => {
      const r = core.call({ cmd: "group_queue_alerts", ctx: ctxOf(ctx), conversationId, on }) as { commit?: Commit | null; refused?: string };
      if (r.refused !== undefined) return { ok: false as const, refused: r.refused };
      await kvCommit(r, ctx);
      return { ok: true as const, events: [], out: [] };
    }),
    queueReceive: (ctx, conversationId, seq, item) => exclusive(async () => groupStep(await groupCall({ cmd: "group_queue_receive", ctx: ctxOf(ctx), conversationId, seq, item }), ctx)),
    queueFallback: (ctx, ids) => exclusive(async () => { await kvCommit(core.call({ cmd: "group_queue_fallback", ctx: ctxOf(ctx), ids }) as { commit?: Commit | null }, ctx); }),
    laneFlush: (ctx) => exclusive(async () => {
      const r = core.call({ cmd: "group_lane_flush", ctx: ctxOf(ctx) }) as { moved?: boolean; refused?: string; commit?: Commit | null };
      if (r.refused !== undefined) return { ok: false as const, refused: r.refused };
      await kvCommit(r, ctx);
      return { ok: true as const, moved: r.moved === true };
    }),
    lanePump: (ctx) => exclusive(async () => groupStep(await groupCall({ cmd: "group_lane_pump", ctx: ctxOf(ctx) }), ctx)),
    frameReceive: (ctx, wrapper) => exclusive(async () => groupStep(await groupCall({ cmd: "group_frame_receive", ctx: ctxOf(ctx), wrapper }), ctx)),
    largePrepare: (ctx, to, wire) => exclusive(async () => {
      const r = core.call({ cmd: "group_large_prepare", ctx: ctxOf(ctx), to, wire }) as { blobId?: string; ciphertext?: string; digest?: string; length?: number; pieces?: LargeUpload[]; refused?: string; commit?: Commit | null };
      if (r.refused !== undefined || r.blobId === undefined) return { ok: false as const, refused: r.refused ?? "invalid" };
      await kvCommit(r, ctx); // the sealed body is recorded before its bytes leave
      return r.ciphertext === undefined || r.digest === undefined || r.length === undefined
        ? { ok: true as const, blobId: r.blobId }
        : { ok: true as const, blobId: r.blobId, upload: { ciphertext: r.ciphertext, digest: r.digest, length: r.length }, ...(r.pieces === undefined ? {} : { pieces: r.pieces }) };
    }),
    largeReceipt: (ctx, blobId, receipt) => exclusive(async () => {
      const r = core.call({ cmd: "group_large_receipt", ctx: ctxOf(ctx), blobId, receipt }) as { refused?: string; commit?: Commit | null };
      if (r.refused !== undefined) return { ok: false as const, refused: r.refused };
      await kvCommit(r, ctx);
      return { ok: true as const };
    }),
    largeSend: (ctx, to, wire) => exclusive(async () => frames(core.call({ cmd: "group_large_send", ctx: ctxOf(ctx), to, wire }) as never, ctx)),
    largeRef: (ctx, wrapper) => (core.call({ cmd: "group_frame_large_ref", ctx: ctxOf(ctx), wrapper }) as { ref?: LargeFrameRef | null }).ref ?? null,
    frameReceiveLarge: (ctx, wrapper, blob) => exclusive(async () => {
      if (typeof blob === "string") return groupStep(await groupCall({ cmd: "group_frame_receive_large", ctx: ctxOf(ctx), wrapper, blob }), ctx);
      // ADR-0336: each piece crosses the bridge in a command of its own (its input holds 16 MiB), then Core opens them all.
      for (const piece of blob) {
        const st = core.call({ cmd: "group_large_stage", piece }) as { refused?: string };
        if (st.refused !== undefined) return { ok: false as const, refused: st.refused };
      }
      return groupStep(await groupCall({ cmd: "group_frame_receive_large", ctx: ctxOf(ctx), wrapper }), ctx);
    }),
    historyPrepare: (ctx) => exclusive(async () => {
      const r = core.call({ cmd: "group_history_prepare", ctx: ctxOf(ctx) }) as { uploads?: LargeUpload[]; commit?: Commit | null };
      if (r.uploads === undefined || r.uploads.length === 0) return [];
      await kvCommit(r, ctx); // the sealed bundles are recorded before their bytes leave
      return r.uploads;
    }),
    historyReceipt: (ctx, blobId, receipt) => exclusive(async () => {
      const r = core.call({ cmd: "group_history_receipt", ctx: ctxOf(ctx), blobId, receipt }) as { refused?: string; commit?: Commit | null };
      if (r.refused === undefined) await kvCommit(r, ctx);
    }),
    historyWanted: (ctx) => (core.call({ cmd: "group_history_wanted", ctx: ctxOf(ctx) }) as { wanted?: HistoryWanted[] }).wanted ?? [],
    historyImport: (ctx, id, blob) => exclusive(async () => {
      const r = core.call({ cmd: "group_history_import", ctx: ctxOf(ctx), id, ...(blob === undefined ? {} : { blob }) }) as { kept?: boolean; refused?: string; commit?: Commit | null };
      if (r.refused !== undefined) return false;
      await kvCommit(r, ctx);
      return r.kept === true;
    }),
    pendingLarge: (ctx) => (core.call({ cmd: "group_pending_large", ctx: ctxOf(ctx) }) as { wrappers?: string[] }).wrappers ?? [],
    pendingRefresh: (ctx) => exclusive(async () => { await kvCommit(core.call({ cmd: "group_pending_refresh", ctx: ctxOf(ctx) }) as { commit?: Commit | null }, ctx); }),
    pendingRetry: (ctx) => exclusive(async () => groupStep(await groupCall({ cmd: "group_pending_retry", ctx: ctxOf(ctx) }), ctx)),
    routeUpdate: (ctx, conversationId) => exclusive(async () => {
      const r = core.call({ cmd: "group_route_update", ctx: ctxOf(ctx), conversationId }) as { queued?: number; refused?: string; commit?: Commit | null };
      if (r.refused !== undefined || r.queued === undefined) return { ok: false as const, refused: r.refused ?? "invalid" };
      await kvCommit(r, ctx); // durable before the frames are sealed and deposited
      return { ok: true as const, queued: r.queued };
    }),
    routesExpire: (ctx) => exclusive(async () => {
      const r = core.call({ cmd: "group_routes_expire", ctx: ctxOf(ctx) }) as { revoke: DepositRevocation[]; commit?: Commit | null };
      await kvCommit(r, ctx);
      return r.revoke;
    }),
    routeRevoked: (ctx, revoke) => exclusive(async () => {
      await kvCommit(core.call({ cmd: "group_route_revoked", ctx: ctxOf(ctx), revoke }) as { commit?: Commit | null }, ctx);
    }),
    queueRetires: (ctx) => exclusive(async () => {
      const r = core.call({ cmd: "group_queue_retires", ctx: ctxOf(ctx) }) as { retire: QueueRetirement[]; commit?: Commit | null };
      await kvCommit(r, ctx); // the request id and the attempt are durable before anything is sent
      return r.retire;
    }),
    queueRetired: (ctx, retired) => exclusive(async () => {
      await kvCommit(core.call({ cmd: "group_queue_retired", ctx: ctxOf(ctx), retired }) as { commit?: Commit | null }, ctx);
    }),
  };
  const groupCalls: GroupCallDriver | undefined = opts.groupCalls !== true || core.takeGroupCallKeys === undefined ? undefined : {
    view: (ctx, conversationId) => (groupView({ cmd: "group_query", ctx: ctxOf(ctx), query: { kind: "calls", conversationId } }) as { calls?: GroupCallView[] }).calls ?? [],
    takeKeys: (ctx) => exclusive(() => {
      const bytes = core.takeGroupCallKeys?.(ctxOf(ctx)) ?? null;
      if (bytes === null) return Promise.resolve([]);
      try { return Promise.resolve(parseGroupCallKeys(bytes)); } finally { bytes.fill(0); }
    }),
    tick: (ctx) => (groupDriver ?? groupCore).do(ctx, { kind: "call_tick" }),
  };
  const groupDriver: GroupDriver | undefined = opts.groupDriver === undefined ? undefined : createGroupDriver({
    core: groupCore,
    provider,
    storage: opts.storage,
    contextFor: (profileId) => { const c = core.call({ cmd: "context_for", profileId }) as { profileId: string; generation: string }; return captureProfileContext(asProfileId(c.profileId), asProfileGeneration(c.generation)); },
    topUp: (ctx) => settleRoomMint(ctx, true),
    settleMint: settleRoomMint,
    wake: (profileId) => { kick(asProfileId(profileId)); },
    ...(opts.groupDriver.retryMs === undefined ? {} : { retryMs: opts.groupDriver.retryMs }),
    ...(opts.groupDriver.queue === undefined ? {} : { queue: opts.groupDriver.queue }),
  });

  function stopCallTimer(profileId: ProfileId): void {
    clearTimeout(callTimers.get(profileId));
    callTimers.delete(profileId);
  }

  function scheduleCallTick(ctx: ProfileExecutionContext): void {
    if (opts.calls !== true || !autoDrain || disposed || !openProfiles.has(ctx.profileId)) return;
    stopCallTimer(ctx.profileId);
    const view = query({ kind: "GetCallView", ctx }) as CallView | null;
    // Core says when it next needs a tick: the ring, connecting or restart deadline, or a deposit retry (ADR-0228).
    if (view?.wakeAtMs === undefined || view.wakeAtMs === null) return;
    const delay = Math.max(1, Math.min(45_000, view.wakeAtMs - (opts.callNowMs?.() ?? Date.now())));
    const timer = setTimeout(() => {
      callTimers.delete(ctx.profileId);
      void callStep(ctx, { cmd: "call_tick" }).catch(() => undefined);
    }, delay);
    callTimers.set(ctx.profileId, timer);
  }

  function callStep(ctx: ProfileExecutionContext, cmd: Record<string, unknown>): Promise<void> {
    return exclusive(async () => {
      const step = core.call({ ...cmd, ctx: ctxOf(ctx) }) as StepJson;
      await commit(step.commit, ctx);
      if (step.commit === null) {
        emitQueries(ctx.profileId);
        scheduleCallTick(ctx);
      }
      kick(ctx.profileId);
    });
  }

  const calls: CallDriver | undefined = opts.calls !== true || core.takeCallKeys === undefined ? undefined : {
    onChange(ctx, listener) {
      const scoped = (profileId: ProfileId) => { if (ctx.profileId === profileId) listener(); };
      changeListeners.add(scoped);
      return () => { changeListeners.delete(scoped); };
    },
    tick: (ctx) => callStep(ctx, { cmd: "call_tick" }),
    description: (ctx, callSessionId, ice = false) => core.call({ cmd: "call_description", ctx: ctxOf(ctx), callSessionId, ice }) as CallDescription | null,
    mediaState: (ctx, callSessionId, state) => callStep(ctx, { cmd: "call_media_state", callSessionId, state }),
    routeFacts: (ctx, callSessionId, route) => callStep(ctx, { cmd: "call_route_facts", callSessionId, route }),
    takeMediaKeys: (ctx, callSessionId) => exclusive(() => {
      const bytes = core.takeCallKeys?.(ctxOf(ctx), callSessionId);
      return Promise.resolve(bytes ? { generation: 0, send: bytes.subarray(0, 32), receive: bytes.subarray(32) } : null);
    }),
  };

  async function openExpressive(ctx: ProfileExecutionContext, messageId: MessageId, source: ExpressiveSource): Promise<{
    readonly opened: OpenedExpressive | null; readonly ciphertext?: string;
  }> {
    if (!expressiveEnabled) return { opened: null };
    const result = core.call({ cmd: "expressive_query", ctx, query: { kind: "fetch", messageId, source } }) as ExpressiveFetchJson | null;
    if (result === null) return { opened: null };
    const placeholder = { opened: { state: "placeholder" as const, altText: result.altText } };
    if (result.call === undefined) return placeholder;
    let got: NetResult;
    try { got = await provider.perform(result.call); } catch { return placeholder; }
    if (got.result !== "bytes" || got.bytes.length >= PACK_COMMAND_BYTES) return placeholder;
    let answer: ExpressiveOpenJson | null;
    try {
      answer = core.call({ cmd: "expressive_query", ctx, query: { kind: "open", messageId, source, ciphertext: got.bytes } }) as ExpressiveOpenJson | null;
    } catch (err) {
      if (err instanceof CoreCallError && (err.code === "invalid" || err.code === "size_limit")) return placeholder;
      throw err;
    }
    if (answer?.state !== "renderable") return { opened: answer };
    const { altText, mediaProfileId, kind, facts, plaintext } = answer;
    return { opened: { state: "renderable", altText, asset: { mediaProfileId, kind, facts, bytes: fromHex(plaintext) } }, ciphertext: got.bytes };
  }

  const packExclusive = <T>(ctx: ProfileExecutionContext, work: () => Promise<T>) =>
    exclusive(() => opts.lockPackCache?.(ctx.profileId, work) ?? work());

  async function activePackDigests(ctx: ProfileExecutionContext): Promise<readonly string[] | null> {
    const view = core.call({ cmd: "pack_cache_digests", ctx }) as { digests: string[]; inventory: string | null };
    const stored = await opts.storage(ctx.profileId).get(PACK_INVENTORY_KEY);
    if (!stored.ok) throw new CoreStorageError("could not read pack inventory");
    const digest = stored.value === undefined ? null
      : toHex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(stored.value))));
    return view.inventory === digest ? view.digests : null;
  }

  /** Reclaim unreferenced writes after interruption, replacement or removal. Active
   * inventory is Core's single committed record, so shared digests stay held. */
  async function prunePackCache(ctx: ProfileExecutionContext): Promise<void> {
    try {
      const digests = await activePackDigests(ctx);
      if (digests === null) return;
      const live = new Set(digests);
      const kv = opts.storage(ctx.profileId);
      const listed = await kv.list();
      if (!listed.ok) return;
      for (const key of listed.keys) {
        if (key.startsWith(PACK_CACHE_PREFIX) && !live.has(key.slice(PACK_CACHE_PREFIX.length))) await kv.delete(key);
      }
    } catch { /* interrupted cleanup is retried when the profile opens */ }
  }

  function discardPack(ctx: ProfileExecutionContext, ticket: number | null): void {
    try { core.call({ cmd: "pack_install_abort", ctx, ticket }); }
    catch { /* a closed profile has already discarded its pending data */ }
  }

  async function decodeOpened(
    answer: ExpressiveOpenJson | null, decoder: Parameters<ExpressiveApi["decode"]>[3],
    options: Parameters<ExpressiveApi["decode"]>[4],
    verify: (facts: Extract<DecodedExpressive, { state: "decoded" }>["facts"]) => boolean,
  ): Promise<DecodedExpressive | null> {
    if (answer?.state !== "renderable") return answer;
    const { plaintext, mediaProfileId, kind, facts, altText } = answer;
    const bytes = fromHex(plaintext);
    const placeholder = { state: "placeholder" as const, altText };
    try {
      const result = await decoder.decode({ bytes, mediaProfileId, kind, facts }, options);
      if (result.state !== "decoded") return placeholder;
      let accepted = false;
      try {
        accepted = verify(result.facts);
        return accepted ? { ...result, altText } : placeholder;
      } finally {
        if (!accepted) result.playback?.close();
      }
    } catch { return placeholder; }
    finally { bytes.fill(0); }
  }

  function installReviewedPack(
    ctx: ProfileExecutionContext, { ticket, confirmation }: Extract<ExpressivePackIntent, { kind: "install_pack_file" }>,
  ): ReturnType<ExpressiveApi["do"]> {
    const reviewed = { ...confirmation };
    return packExclusive(ctx, async () => {
      if (!expressiveEnabled) return { refused: "expressive_disabled" };
      try {
        if (await activePackDigests(ctx) === null) return { refused: "confirmation_required" };
        const begin = core.call({ cmd: "pack_install_begin", ctx, ticket, ...reviewed }) as { count: number } | { refused: string };
        if ("refused" in begin) return begin;
        const kv = opts.storage(ctx.profileId);
        for (let i = 0; i < begin.count; i++) {
          const next = core.call({ cmd: "pack_install_stage", ctx, ticket }) as { digest: string; ciphertext: string } | { refused: string };
          if ("refused" in next) return next;
          if (!(await kv.put(PACK_CACHE_PREFIX + next.digest, fromHex(next.ciphertext))).ok) return { refused: "pack_storage" };
        }
        const final = core.call({ cmd: "pack_install_commit", ctx, ticket }) as { accepted: true; commit: Commit | null } | { refused: string };
        if ("refused" in final) return final;
        await commit(final.commit, ctx);
        return { accepted: true };
      } catch (error) {
        if (error instanceof CoreCallError && error.code === "profile_access") return { refused: "confirmation_required" };
        return { refused: "pack_storage" };
      } finally {
        discardPack(ctx, ticket);
        await prunePackCache(ctx);
      }
    });
  }

  /** ADR-0474. The sealed sticker is stored before the inventory that names it. */
  async function addSticker(ctx: ProfileExecutionContext, label: string, webp: Uint8Array): ReturnType<ExpressiveApi["do"]> {
    if (await activePackDigests(ctx) === null) return { refused: "confirmation_required" };
    const r = core.call({ cmd: "sticker_add", ctx, label, webp: toHex(webp) }) as
      { digest: string; ciphertext: string; commit: Commit | null; refused?: undefined } | { refused: string };
    if (r.refused !== undefined) return r;
    const stored = await opts.storage(ctx.profileId).put(PACK_CACHE_PREFIX + r.digest, fromHex(r.ciphertext));
    await commit(r.commit, ctx);
    return stored.ok ? { accepted: true } : { refused: "pack_storage" };
  }

  /** ADR-0476. As with a sticker: the sealed GIF is stored before the inventory that names it. */
  async function saveGif(ctx: ProfileExecutionContext, title: string, credit: string, gif: Uint8Array): ReturnType<ExpressiveApi["do"]> {
    if (await activePackDigests(ctx) === null) return { refused: "confirmation_required" };
    const r = core.call({ cmd: "gif_save", ctx, title, credit, gif: toHex(gif) }) as
      { digest: string; ciphertext: string; commit: Commit | null; refused?: undefined } | { refused: string };
    if (r.refused !== undefined) return r;
    const stored = await opts.storage(ctx.profileId).put(PACK_CACHE_PREFIX + r.digest, fromHex(r.ciphertext));
    await commit(r.commit, ctx);
    return stored.ok ? { accepted: true } : { refused: "pack_storage" };
  }

  const expressive: ExpressiveApi = {
    available: () => expressiveEnabled,
    reviewPackFile(inputCtx, bytes) {
      const ctx = ctxOf(inputCtx);
      if (!expressiveEnabled) return Promise.resolve({ refused: "expressive_disabled" });
      if (bytes.length > PACK_FILE_MAX_BYTES) return Promise.resolve({ refused: "size_limit" });
      // Snapshot the person's input before entering the runtime queue.
      const file = bytes.slice();
      return exclusive(() => {
        try {
          for (let offset = 0; offset < file.length; offset += PACK_FILE_CHUNK) {
            const r = core.call({ cmd: "pack_file_append", ctx, offset, bytes: toHex(file.subarray(offset, offset + PACK_FILE_CHUNK)) }) as { refused?: string };
            if (r.refused !== undefined) return Promise.resolve({ refused: r.refused });
          }
          return Promise.resolve(core.call({ cmd: "pack_file_review", ctx }) as Awaited<ReturnType<ExpressiveApi["reviewPackFile"]>>);
        } finally {
          file.fill(0);
          discardPack(ctx, null);
        }
      });
    },
    discardPackFile(inputCtx, ticket) {
      const ctx = ctxOf(inputCtx);
      return exclusive(() => {
        if (expressiveEnabled) discardPack(ctx, ticket);
        return Promise.resolve();
      });
    },
    readCached(inputCtx, digest) {
      const ctx = ctxOf(inputCtx);
      return packExclusive(ctx, async () => {
        if (!expressiveEnabled || !/^[a-f0-9]{64}$/.test(digest)) return null;
        const live = await activePackDigests(ctx);
        if (live === null || !live.includes(digest)) return null;
        const r = await opts.storage(ctx.profileId).get(PACK_CACHE_PREFIX + digest);
        const current = core.call({ cmd: "context_for", profileId: ctx.profileId }) as ProfileExecutionContext;
        return current.generation === ctx.generation && r.ok ? r.value ?? null : null;
      });
    },
    decodeCached(inputCtx, selection, ciphertext, decoder, options) {
      if (!expressiveEnabled) return Promise.resolve(null);
      const ctx = ctxOf(inputCtx);
      const request = { cmd: "pack_cache_open", ctx, ...selection, ciphertext: toHex(ciphertext) };
      const answer = core.call(request) as ExpressiveOpenJson | null;
      return decodeOpened(answer, decoder, options, (observed) => core.call({ ...request, observed }) === true);
    },
    do(inputCtx, intent) {
      const ctx = ctxOf(inputCtx);
      if (intent.kind === "install_pack_file") return installReviewedPack(ctx, intent);
      return packExclusive(ctx, async () => {
        if (!expressiveEnabled) return { refused: "expressive_disabled" };
        if (intent.kind === "add_sticker") return addSticker(ctx, intent.label, intent.webp);
        if (intent.kind === "save_gif") return saveGif(ctx, intent.title, intent.credit, intent.gif);
        if (intent.kind === "remove_gif") {
          if (await activePackDigests(ctx) === null) return { refused: "confirmation_required" };
          const r = core.call({ cmd: "gif_remove", ctx, id: intent.id }) as { commit?: Commit | null; refused?: string };
          if (r.refused !== undefined) return { refused: r.refused };
          await commit(r.commit ?? null, ctx);
          await prunePackCache(ctx);
          return { accepted: true };
        }
        if (intent.kind === "remove_sticker") {
          if (await activePackDigests(ctx) === null) return { refused: "confirmation_required" };
          const r = core.call({ cmd: "sticker_remove", ctx, itemId: intent.itemId }) as { commit?: Commit | null; refused?: string };
          if (r.refused !== undefined) return { refused: r.refused };
          await commit(r.commit ?? null, ctx);
          await prunePackCache(ctx);
          return { accepted: true };
        }
        if (intent.kind === "install_pack") {
          const { input, cached } = intent;
          const total = cached.reduce((size, blob) => size + blob.ciphertext.length, input.release.length + (input.control?.length ?? 0));
          if (total >= PACK_COMMAND_BYTES / 2) return { refused: "size_limit" };
        }
        if (await activePackDigests(ctx) === null) return { refused: "confirmation_required" };
        const command = intent.kind !== "install_pack" ? intent : {
          kind: intent.kind, input: packInput(intent.input), releaseId: intent.confirmation.releaseId,
          controlDigest: intent.confirmation.controlDigest, policy: intent.policy, favourites: intent.favourites,
          cached: intent.cached.map(({ blobId, ciphertext }) => ({ blobId, ciphertext: toHex(ciphertext) })),
        };
        let r: { accepted?: true; refused?: string; commit?: Commit | null };
        try {
          r = core.call({ cmd: "expressive_do", ctx, intent: command }) as typeof r;
        } catch (err) {
          if (err instanceof CoreCallError && err.code === "size_limit") return { refused: err.code };
          throw err;
        }
        await commit(r.commit ?? null, ctx);
        if (r.refused !== undefined) return { refused: r.refused };
        if (r.accepted !== true) throw new CoreCallError("internal", "expressive intent returned no result");
        if (intent.kind === "remove_pack" || intent.kind === "update_picker" && intent.change.kind === "favourite" && !intent.change.present) await prunePackCache(ctx);
        return { accepted: true };
      });
    },
    async query<Q extends ExpressivePackQuery>(inputCtx: ProfileExecutionContext, q: Q): Promise<ExpressiveQueryResult[Q["kind"]]> {
      const ctx = ctxOf(inputCtx);
      if (q.kind === "open") return (await openExpressive(ctx, q.messageId, { ...q.source })).opened as ExpressiveQueryResult[Q["kind"]];
      if (!expressiveEnabled) {
        const result = q.kind === "packs" ? [] : q.kind === "picker" ? null : { refused: "expressive_disabled" };
        return result as ExpressiveQueryResult[Q["kind"]];
      }
      const query = q.kind === "preview_pack" ? { kind: q.kind, input: packInput(q.input) } : q;
      return core.call({ cmd: "expressive_query", ctx, query }) as ExpressiveQueryResult[Q["kind"]];
    },
    savedGifs(inputCtx) {
      const ctx = ctxOf(inputCtx);
      return packExclusive(ctx, () => Promise.resolve(expressiveEnabled ? (core.call({ cmd: "gif_list", ctx }) as { gifs: readonly SavedGif[] }).gifs : []));
    },
    openSavedGif(inputCtx, id) {
      const ctx = ctxOf(inputCtx);
      return packExclusive(ctx, async () => {
        if (!expressiveEnabled || !/^[a-f0-9]{64}$/.test(id)) return null;
        const held = await opts.storage(ctx.profileId).get(PACK_CACHE_PREFIX + id);
        if (!held.ok || held.value === undefined) return null;
        const r = core.call({ cmd: "gif_open", ctx, id, ciphertext: toHex(new Uint8Array(held.value)) }) as { gif?: string };
        return r.gif === undefined ? null : fromHex(r.gif);
      });
    },
    exportPackFile(inputCtx, packId) {
      const ctx = ctxOf(inputCtx);
      return packExclusive(ctx, async () => {
        if (!expressiveEnabled || await activePackDigests(ctx) === null) return null;
        const picker = core.call({ cmd: "expressive_query", ctx, query: { kind: "picker", packId } }) as ExpressiveQueryResult["picker"];
        if (picker === null) return null;
        const kv = opts.storage(ctx.profileId);
        const blobs: string[] = [];
        for (const digest of new Set(picker.items.map((item) => item.ciphertextDigest ?? item.blobId))) {
          const held = await kv.get(PACK_CACHE_PREFIX + digest);
          if (!held.ok || held.value === undefined) return null;
          blobs.push(toHex(new Uint8Array(held.value)));
        }
        // The command is bounded; a larger pack cannot be sent.
        if (blobs.reduce((size, blob) => size + blob.length, 0) >= PACK_COMMAND_BYTES) return null;
        const r = core.call({ cmd: "pack_export", ctx, packId, blobs }) as { file?: string };
        return r.file === undefined ? null : fromHex(r.file);
      });
    },
    blobExposure(policy) {
      if (!expressiveEnabled) return null;
      try {
        const result = core.call({ cmd: "expressive_blob_exposure", policy }) as { kind: string; line: string } | null;
        return result?.kind === "shared_blob_linkage" && typeof result.line === "string" && result.line.length > 0
          ? { kind: result.kind, line: result.line } : null;
      } catch (err) {
        if (err instanceof CoreCallError) return null;
        throw err;
      }
    },
    async prepare(inputCtx, selection, ciphertext, policy) {
      if (!expressiveEnabled) return { ok: false, refusal: { error: "unsupported" } };
      const ctx = ctxOf(inputCtx);
      await ensureLimits();
      return exclusive(async () => {
        const r = core.call({ cmd: "prepare_expressive", ctx, ...selection, ciphertext: toHex(ciphertext), ...(policy === undefined ? {} : { policy }) }) as PrepareJson;
        await commit(r.commit ?? null, ctx);
        if (r.prepared === undefined) return { ok: false, refusal: refusalOf(r.refused) };
        if (!(await stage(ctx.profileId, r.prepared.blobId, fromHex(r.prepared.ciphertext)))) return { ok: false, refusal: { error: "unavailable" } };
        return { ok: true, blobId: r.prepared.blobId };
      });
    },
    async decode(inputCtx, messageId, inputSource, decoder, options): Promise<DecodedExpressive | null> {
      const ctx = ctxOf(inputCtx);
      const source = { ...inputSource };
      const { opened, ciphertext } = await openExpressive(ctx, messageId, source);
      if (opened?.state !== "renderable" || ciphertext === undefined) return opened?.state === "placeholder" ? opened : null;
      const placeholder = { state: "placeholder" as const, altText: opened.altText };
      let result;
      try { result = await decoder.decode(opened.asset, options); }
      catch { result = { state: "fallback" as const }; }
      let published = false;
      try {
        const accepted = core.call({ cmd: "expressive_decode", ctx, messageId, source, ciphertext,
          observed: result.state === "decoded" ? result.facts : null }) === true;
        if (accepted && result.state === "decoded") {
          published = true;
          return { ...result, altText: opened.altText };
        }
        return placeholder;
      } finally {
        if (!published && result.state === "decoded") result.playback?.close();
        opened.asset.bytes.fill(0);
      }
    },
  };

  let directDriver: DirectDriver | undefined;
  const client: WasmCoreClient = {
    calls,
    expressive,
    get directDriver() { return directDriver; },
    async openProfile(profileId) {
      const ctx = await exclusive(() => {
        const open = async () => {
          const records = await readRecords(profileId);
          const opened = core.call({ cmd: "open_profile", profileId, records }) as ProfileExecutionContext;
          if (expressiveEnabled) await prunePackCache(opened);
          return opened;
        };
        return (expressiveEnabled ? opts.lockPackCache?.(profileId, open) : undefined) ?? open();
      });
      emitQueries(profileId);
      openProfiles.add(profileId);
      directDriver?.start(ctxOf(ctx)); // reachable for direct offers while the profile is open
      recoveryTicker?.wake(profileId); // start-up: credit from now if a recovery is already waiting
      void refreshLimits();
      kick(profileId);
      if (groupDriver !== undefined) void groupDriver.flush(ctxOf(ctx)); // start-up: settle, then what a previous run still owed over the group carriage
      return ctxOf(ctx);
    },
    closeProfile(profileId) {
      openProfiles.delete(profileId);
      stopCallTimer(profileId);
      directDriver?.stop(profileId);
      recoveryTicker?.stop(profileId); // a locked or switched-away profile gets no credit, and its next run is a new boot session
      core.call({ cmd: "close_profile", profileId });
      emitQueries(profileId);
    },
    contextFor(profileId) {
      const c = core.call({ cmd: "context_for", profileId }) as { profileId: string; generation: string };
      return captureProfileContext(asProfileId(c.profileId), asProfileGeneration(c.generation));
    },
    dispatch(intent: CoreIntent) {
      return exclusive(async () => {
        if (intent.kind === "CreateIdentityProfile") await ensureRecoveryPlace();
        await topUpRoutes();
        const step = core.call({ cmd: "dispatch", intent }) as StepJson;
        await commit(step.commit, intent.ctx);
        if (!step.handle) throw new CoreCallError("internal", "dispatch returned no handle");
        kick(intent.ctx.profileId);
        return step.handle;
      });
    },
    observe(ctx, operationId, listener): Unsubscribe {
      const current = core.call({ cmd: "outcome", ctx, operationId }) as OutcomeClass | null; // validates the context
      const k = key(ctx.profileId, operationId);
      const set = observers.get(k) ?? new Set();
      set.add(listener);
      observers.set(k, set);
      if (current) listener(current);
      return () => { set.delete(listener); };
    },
    query<Q extends CoreQuery>(q: Q): Promise<QueryResult<Q>> {
      try { return Promise.resolve(query(q) as QueryResult<Q>); } catch (e) { return Promise.reject(e instanceof Error ? e : new CoreCallError("internal", "query failed")); }
    },
    subscribe<Q extends CoreQuery>(selector: Q, listener: (result: QueryResult<Q>) => void): Unsubscribe {
      const last = JSON.stringify(query(selector)); // validates the context; the initial value comes from `query`
      const entry = { selector, listener: listener as (r: never) => void, last };
      subscribers.add(entry);
      return () => { subscribers.delete(entry); };
    },
    pendingOperations(ctx) {
      try { return Promise.resolve(core.call({ cmd: "pending_operations", ctx }) as PendingOperationView[]); } catch (e) { return Promise.reject(e instanceof Error ? e : new CoreCallError("internal", "failed")); }
    },
    backupPlan() { return core.call({ cmd: "backup_plan" }) as BackupPlan; },
    exportBackup(ctx, plan, key) {
      return fromHex(core.call({ cmd: "backup_export", ctx, plan, key: toHex(key) }) as string);
    },
    inspectBackup(file) { return core.call({ cmd: "backup_inspect", file: toHex(file) }) as BackupHeader; },
    importBackup(ctx, file, key) {
      return exclusive(async () => {
        const r = core.call({ cmd: "backup_import", ctx: ctxOf(ctx), file: toHex(file), key: toHex(key) }) as { summary: ImportSummary; commit: Commit | null };
        await commit(r.commit, ctx);
        return r.summary;
      });
    },
    runEngineStep(ctx, call) {
      return exclusive(async () => {
        const r = call();
        const step = (r as { step?: { commit?: Commit | null } } | null)?.step;
        if (step?.commit) {
          await commit(step.commit, ctx);
          kick(ctx.profileId);
        }
        return r;
      });
    },
    channels: {
      do: <O extends ChannelOp>(ctx: ProfileExecutionContext, op: O) => exclusive(async () => {
        const r = core.call({ cmd: "channel_do", ctx: ctxOf(ctx), op }) as ChannelReply<O> & { readonly commit?: Commit | null };
        await commit(r.commit ?? null, ctx);
        return r;
      }),
    },
    pool: {
      do: (ctx, op) => exclusive(async () => {
        const r = core.call({ cmd: "pool", ctx: ctxOf(ctx), op }) as { reply: PoolReply; commit: Commit | null };
        await commit(r.commit, ctx);
        return r.reply;
      }),
    },
    recoveryTick(ctx, sample) {
      return exclusive(async () => {
        const r = core.call({ cmd: "recovery_tick", ctx: ctxOf(ctx), mono: sample }) as { commit: Commit | null };
        await commit(r.commit, ctx);
      });
    },
    async purgeClosedIdentity(ctx) {
      const r = await exclusive(() => Promise.resolve(core.call({ cmd: "closed_identity_queues", ctx: ctxOf(ctx) }) as { retire: QueueRetirement[] }));
      let left = 0;
      for (const q of r.retire) {
        try {
          if (provider.retireQueue === undefined || (await provider.retireQueue(q)) !== "retired") left += 1;
        } catch {
          left += 1;
        }
      }
      return left;
    },
    retireHome(ctx, relayUri, emergency = false) {
      return exclusive(async () => {
        const r = core.call({ cmd: "retire_home", ctx: ctxOf(ctx), relayUri, emergency }) as { stuck: number; commit: Commit | null };
        await commit(r.commit, ctx);
        return r.stuck;
      });
    },
    attachments: {
      limits: () => limits,
      refreshLimits,
      async prepareForward(ctx, file: ForwardedFile): Promise<AttachmentPrepareResult> {
        await ensureLimits();
        const plan = core.call({ cmd: "attachment_fetch", ctx: ctxOf(ctx), messageId: file.fileMessageId, index: file.index }) as OpenJson & { blobId?: string };
        if (plan.call === undefined) return { ok: false, refusal: refusalOf(plan.refused) };
        const got = await fetchSealed(ctx, plan.call, file.fileMessageId, file.index, plan.blobId);
        if (!got.ok) return got;
        const prepared = await exclusive(async () => {
          const r = core.call({ cmd: "prepare_forward_attachment", ctx: ctxOf(ctx), sourceConversationId: file.sourceConversationId, messageId: file.messageId, index: file.index, ciphertext: got.bytes }) as PrepareJson;
          return keepPrepared(ctx, r);
        });
        if (prepared.ok) await keepReceived(ctxOf(ctx), plan.blobId, got.bytes);
        return prepared;
      },
      async prepare(ctx, bytes, meta: AttachmentMeta): Promise<AttachmentPrepareResult> {
        await ensureLimits();
        return exclusive(async () => {
          const r = core.call({ cmd: "prepare_attachment", ctx: ctxOf(ctx), plaintext: toHex(bytes), meta }) as PrepareJson;
          return keepPrepared(ctx, r);
        });
      },
      async prepareDirect(ctx, bytes, meta: AttachmentMeta): Promise<AttachmentPrepareResult> {
        await ensureLimits();
        return exclusive(async () => {
          const r = core.call({ cmd: "prepare_direct_attachment", ctx: ctxOf(ctx), plaintext: toHex(bytes), meta }) as PrepareJson;
          await commit(r.commit, ctx); // the identities are durable before the offer is used; nothing is staged: Core holds the object
          if (r.prepared === undefined) return { ok: false, refusal: refusalOf(r.refused) };
          return { ok: true, blobId: r.prepared.blobId };
        });
      },
      arm(ctx, blobId, plaintext) {
        const r = core.call({ cmd: "arm_direct_offer", ctx: ctxOf(ctx), blobId, plaintext: toHex(plaintext) }) as { armed?: boolean };
        return Promise.resolve(r.armed === true);
      },
      async restage(ctx, blobId, plaintext) {
        const r = core.call({ cmd: "restage_attachment", ctx: ctxOf(ctx), blobId, plaintext: toHex(plaintext) }) as { ciphertext?: string };
        return r.ciphertext !== undefined && (await stage(ctx.profileId, blobId, fromHex(r.ciphertext)));
      },
      async open(ctx, messageId: MessageId, index): Promise<AttachmentOpenResult> {
        const plan = core.call({ cmd: "attachment_fetch", ctx: ctxOf(ctx), messageId, index }) as OpenJson & { blobId?: string };
        if (plan.call === undefined) {
          // A file offered straight from the sender's device has no stored location. With a direct-transfer driver (a host that has
          // a channel, ADR-0339) it is fetched over that channel; Core refuses it there if it is not a live direct offer.
          if (directDriver !== undefined && plan.refused?.error === "not_found") {
            // Received before: open the committed copy. Core checks its length and digest against the message before it opens.
            const held = await opts.directDriver?.cache.get?.(ctx.profileId, messageId, index).catch(() => null);
            if (held) {
              const o = core.call({ cmd: "open_attachment", ctx: ctxOf(ctx), messageId, index, ciphertext: toHex(held) }) as OpenJson;
              if (o.opened !== undefined) return { ok: true, bytes: fromHex(o.opened.plaintext), mediaType: o.opened.mediaType, ...(o.opened.filename ? { filename: o.opened.filename } : {}) };
            }
            const d = await directDriver.fetch(ctx, messageId, index);
            if (d.ok) return { ok: true, bytes: d.bytes, mediaType: d.mediaType, ...(d.filename === undefined ? {} : { filename: d.filename }) };
            return { ok: false, refusal: { error: d.reason === "refused" ? "not_found" : d.reason === "failed" ? "integrity_failure" : "unavailable" } };
          }
          return { ok: false, refusal: refusalOf(plan.refused) };
        }
        const got = await fetchSealed(ctx, plan.call, messageId, index, plan.blobId);
        if (!got.ok) return got;
        const o = core.call({ cmd: "open_attachment", ctx: ctxOf(ctx), messageId, index, ciphertext: got.bytes }) as OpenJson;
        if (o.opened === undefined) return { ok: false, refusal: refusalOf(o.refused) };
        await keepReceived(ctxOf(ctx), plan.blobId, got.bytes);
        return { ok: true, bytes: fromHex(o.opened.plaintext), mediaType: o.opened.mediaType, ...(o.opened.filename ? { filename: o.opened.filename } : {}) };
      },
    },
    direct: {
      serve: (ctx, frame, channel) => exclusive(async () => {
        const r = core.call({ cmd: "direct_serve", ctx: ctxOf(ctx), frame, channel }) as { frames: DirectFrame[]; commit: Commit | null };
        await commit(r.commit, ctx); // the durable effects of serving: the peer's claim, and a verified receipt
        return r.frames;
      }),
      pump: (ctx, buffered, channel) => core.call({ cmd: "direct_pump", ctx: ctxOf(ctx), buffered, channel }) as DirectFrame[],
      disconnected(ctx, channel) { core.call({ cmd: "direct_disconnected", ctx: ctxOf(ctx), channel }); },
      fetchStart(ctx, messageId, index) {
        const r = core.call({ cmd: "direct_fetch_start", ctx: ctxOf(ctx), messageId, index }) as { frame?: DirectFrame };
        return r.frame ?? null;
      },
      fetchHandle(ctx, messageId, index, frame) {
        const r = core.call({ cmd: "direct_fetch_handle", ctx: ctxOf(ctx), messageId, index, frame }) as { frames?: DirectFrame[] };
        return r.frames ?? [];
      },
      fetchProgress(ctx, messageId, index) {
        const r = core.call({ cmd: "direct_fetch_progress", ctx: ctxOf(ctx), messageId, index }) as { state: DirectFetchProgress["state"]; held: number } | null;
        return r === null ? null : { state: r.state, held: r.held };
      },
      fetchCiphertext(ctx, messageId, index) {
        const r = core.call({ cmd: "direct_fetch_ciphertext", ctx: ctxOf(ctx), messageId, index }) as { ciphertext: string } | null;
        return r === null ? null : fromHex(r.ciphertext);
      },
      fetchCommitted(ctx, messageId, index) {
        const r = core.call({ cmd: "direct_fetch_committed", ctx: ctxOf(ctx), messageId, index }) as { frames?: DirectFrame[] };
        return r.frames ?? [];
      },
      fetchOpen(ctx, messageId, index): AttachmentOpenResult {
        const o = core.call({ cmd: "direct_fetch_open", ctx: ctxOf(ctx), messageId, index }) as OpenJson;
        if (o.opened === undefined) return { ok: false, refusal: refusalOf(o.refused) };
        return { ok: true, bytes: fromHex(o.opened.plaintext), mediaType: o.opened.mediaType, ...(o.opened.filename ? { filename: o.opened.filename } : {}) };
      },
    },
    groups: groupDriver ?? groupCore,
    groupCalls,
    flush,
    async idle() {
      for (let i = 0; i < 100; i++) {
        const pending = [tail, ...draining.values()];
        await Promise.all(pending);
        if (draining.size === 0) { await tail; await groupDriver?.idle(); return; }
      }
    },
    dispose() {
      disposed = true;
      recoveryTicker?.dispose();
      for (const off of resumeOff) off();
      groupDriver?.dispose();
      changeListeners.clear();
      directDriver?.dispose();
      wakeOff?.();
      for (const t of timers) { clearTimeout(t); clearInterval(t); }
      timers.clear();
      for (const p of callTimers.keys()) stopCallTimer(p);
      if (calls !== undefined || expressiveEnabled) for (const p of openProfiles) core.call({ cmd: "close_profile", profileId: p });
    },
  };
  if (opts.directDriver !== undefined) {
    const d = opts.directDriver;
    directDriver = createDirectDriver({
      core: client, transport: d.transport, cache: d.cache,
      ...(d.pickFile === undefined ? {} : { pickFile: d.pickFile }),
      ...(d.maxAttempts === undefined ? {} : { maxAttempts: d.maxAttempts }),
      ...(d.retryMs === undefined ? {} : { retryMs: d.retryMs }),
      ...(d.idleMs === undefined ? {} : { idleMs: d.idleMs }),
      ...(d.tickMs === undefined ? {} : { tickMs: d.tickMs }),
    });
    for (const p of openProfiles) directDriver.start(client.contextFor(p));
    const driver = directDriver;
    const g = globalThis as { addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void; document?: { visibilityState?: string } };
    if (g.addEventListener !== undefined && g.removeEventListener !== undefined) {
      const onShow = (): void => { if (g.document?.visibilityState !== "hidden") driver.resume(); }; // D88/D118: pump now, never sum timer ticks
      for (const ev of ["visibilitychange", "pageshow"]) {
        g.addEventListener(ev, onShow);
        resumeOff.push(() => g.removeEventListener?.(ev, onShow));
      }
    }
  }
  if (autoDrain && opts.recoveryTick !== false) {
    const o = opts.recoveryTick ?? {};
    const now = o.now ?? (typeof performance === "undefined" ? undefined : () => performance.now());
    if (now !== undefined) {
      recoveryTicker = createRecoveryTicker({
        now, newSessionId: o.newSessionId ?? randomSessionId, intervalMs: o.intervalMs ?? RECOVERY_TICK_MS,
        // Cheap and local: two in-memory queries, and only while no timer runs for the profile.
        pending: (p) => {
          if (!openProfiles.has(p as ProfileId)) return false;
          const ctx = client.contextFor(asProfileId(p));
          const st = query({ kind: "GetRecoveryStatus", ctx }) as RecoveryStatusView;
          if (st.requests.some((r) => r.state === "waiting")) return true;
          // A restricted device with its own attempt waiting runs its own interval and reads the boards; a controller that keeps the
          // account's recovery record drains its recovery inbox on the same tick (ADR-0201 section 8, ADR-0202).
          if (st.recovering?.attempt === "waiting" || st.recovering?.floorCleanupPending === true || st.record !== undefined || st.alerts !== undefined) return true;
          return (query({ kind: "GetConversationList", ctx }) as readonly { peerRecovery?: { state: string } }[]).some((c) => c.peerRecovery?.state === "waiting");
        },
        tick: (p, sample) => client.recoveryTick(client.contextFor(asProfileId(p)), sample),
      });
      for (const p of openProfiles) recoveryTicker.wake(p);
      // Browsers hold timers back in a hidden tab and may freeze it: when the page is shown again take a reading at once (D88).
      const ticker = recoveryTicker;
      const g = globalThis as { addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void; document?: { visibilityState?: string } };
      if (g.addEventListener !== undefined && g.removeEventListener !== undefined) {
        const onShow = (): void => { if (g.document?.visibilityState !== "hidden") ticker.resume(); };
        for (const ev of ["visibilitychange", "pageshow"]) {
          g.addEventListener(ev, onShow);
          resumeOff.push(() => g.removeEventListener?.(ev, onShow));
        }
      }
    }
  }
  if (autoDrain && provider.onWake) {
    // The transport heard that mail is waiting: collect now for every open profile (a flush already running is followed by one more).
    wakeOff = provider.onWake(() => { if (!disposed) for (const p of [...openProfiles]) void flush(p); });
  }
  if (autoDrain && (typeof pollMs === "function" || pollMs > 0)) {
    // Background mailbox polling: a message from another device arrives with no local change to trigger a drain.
    const tick = (): void => {
      if (disposed) return;
      const wait = pollEvery();
      const t = setTimeout(() => {
        timers.delete(t);
        for (const p of [...openProfiles]) if (!draining.has(p)) void flush(p);
        tick();
      }, wait > 0 ? wait : 5000);
      timers.add(t);
    };
    tick();
  }
  return Promise.resolve(client);
}

export { isTerminalOutcome };
export type { OperationId };
