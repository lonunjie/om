// The host driver for ordinary groups (ADR-0177, ADR-0189). Core seals and opens everything: Invite, Accept and Decline are
// events on the 1:1 (the relationship lane), every other group wire is a sealed `GroupTransportFrame` for one destination
// device's per-Room route (the device lane). This driver only moves opaque bytes between Core and the provider:
//
//   * after each durable group step and at start-up it asks Core to `settle` (Core accepts its own Commit itself: no host
//     report, no timer, no relay acknowledgement, ADR-0189 section 2);
//   * it drains Core's outbox in order: seal an item, deposit each sealed wrapper at its entry, then tell Core the item is
//     done. A crash or an outage repeats the item (a duplicate is harmless: MLS drops it);
//   * Invite, Accept and Decline are kept by Core itself, in the commit of the step that produced them, until its 1:1 queue
//     takes them (`group_lane_flush`); this driver only asks Core to move them and keeps nothing of its own;
//   * it polls each per-Room mailbox Core names, hands each wrapper to Core, and acknowledges it after the step is durable;
//   * after a poll it retries held frames and asks for missing account heads; after a removal it asks Core for a fresh route
//     (Core queues the `route_update` frames in its own outbox, drained like any other item); it tops up the route offers Core needs to mint a route;
//   * a Welcome or Commit too large for one frame (ADR-0317) is put once in the person's Home BlobStore with the blob transport
//     the provider already offers, and each device gets Core's small sealed pointer; a received pointer's blob is fetched with
//     the same transport and handed to Core, which checks its length and digest before it opens anything.
//
// It never reads a wire, never decides anything about a group and never builds one. Nothing here is a transport of its own:
// the carriage is the sealed delivery the provider already offers (deposit, poll, acknowledge).
import type {
  BotFromLink, EncryptedKv, GroupApi, GroupEvent, GroupId, GroupIntent, GroupSender, GroupStep, GroupTarget, GroupWire, HeldGroupInvitations, ProfileExecutionContext, ProfileId,
} from "@om/platform-api";
import type { DepositRevocation, GuestPlace, Provider, QueueRetirement } from "./types";
import { fromHex, toHex } from "./types";
import { createQueueWorker, type QueueCore, type QueueHost } from "./group-queue";

/** One sealed frame for one destination device: deposit `wrapper` (hex) at `entry`. */
export interface SealedFrame {
  readonly device: string;
  readonly wrapper: string;
  readonly entry: { readonly relayUri: string; readonly capability: string };
  /** The device is one of our own, so nothing should ring for it (ADR-0408). */
  readonly own?: boolean;
}
/** One frame Core owns until it is deposited. `to` and `wire` go back to `frameSend` unchanged. */
/** `queue`: the item is for the group's queue (ADR-0332), which the queue worker writes; `to` names the group. */
export interface GroupOutItem { readonly id: number; readonly intentId: string | null; readonly to: GroupTarget | { readonly queue: string }; readonly wire: GroupWire }
/** What Core says the host must watch for the device lane. */
export interface GroupCarriageStatus {
  readonly mailboxes: readonly { readonly mailbox: string; readonly relayUri: string }[];
  /** Rooms that owe a route update after a removal. */
  readonly routeOwed: readonly string[];
  readonly outbox: number;
  readonly pending: number;
  /** Invite, Accept and Decline Core keeps until its 1:1 queue takes them. */
  readonly laneOut: number;
  /** Such items Core dropped for good (refused for a reason that cannot change, or too old); never silent. */
  readonly laneLost: number;
}
export type FrameSend = { readonly ok: true; readonly sealed: readonly SealedFrame[] } | { readonly ok: false; readonly refused: string };
/** ADR-0336: one piece of a large body to put, with its own BlobID. */
export interface LargeUpload { readonly blobId: string; readonly ciphertext: string; readonly digest: string; readonly length: number }
/**
 * ADR-0317: a large body Core sealed once; `upload` is absent when this body is already stored (another device of the same Commit).
 * ADR-0336: `pieces` lists every piece in order (`upload` is the first); each is put and receipted on its own.
 */
export type LargePrepared =
  | { readonly ok: true; readonly blobId: string; readonly upload?: { readonly ciphertext: string; readonly digest: string; readonly length: number }; readonly pieces?: readonly LargeUpload[] }
  | { readonly ok: false; readonly refused: string };
/** ADR-0431: where one shared-history bundle is; the content key stays in Core. */
export interface HistoryWanted extends LargePieceRef { readonly id: string; readonly conversationId: string }
/** ADR-0336: where one piece of a received large frame is. `length` is the ciphertext length. */
export interface LargePieceRef { readonly locations: readonly string[]; readonly readCap: string; readonly digest: string; readonly length: number }
/** ADR-0317: where a received large frame's blob is (the content keys stay in Core); the top-level fields are the first piece, `pieces` all of them (ADR-0336). */
export interface LargeFrameRef extends LargePieceRef { readonly pieces?: readonly LargePieceRef[] }

/** What Core reads from a bot's link: where its card is, whose it is, or why neither. */
export type BotLinkAnswer =
  | { readonly locations: readonly string[]; readonly readCap: string; readonly digest: string; readonly length: number }
  | { readonly name: string; readonly serviceId: string }
  | { readonly refused: string };

/** The low-level Core calls the driver needs; `createCoreRuntime` implements them over the wasm module (each one durable before it resolves). */
export interface GroupCore extends GroupApi, Partial<Omit<QueueCore, "outboxDone">> {
  held(ctx: ProfileExecutionContext): HeldGroupInvitations;
  /** Alerts from a queued group while the app is closed, on or off for this device (ADR-0332 rule 6). */
  queueAlerts?(ctx: ProfileExecutionContext, conversationId: GroupId, on: boolean): Promise<GroupStep>;
  /** ADR-0446: where a bot link's card is (no `blob`), or whose card the fetched `blob` is. Engineering module only. */
  botLink?(link: string, blob?: string): BotLinkAnswer;
  ackHeldOverflow(ctx: ProfileExecutionContext): Promise<void>;
  outbox(ctx: ProfileExecutionContext): readonly GroupOutItem[];
  status(ctx: ProfileExecutionContext): GroupCarriageStatus;
  guestPlaces?(ctx: ProfileExecutionContext): readonly GuestPlace[];
  frameSend(ctx: ProfileExecutionContext, to: GroupTarget, wire: GroupWire): Promise<FrameSend>;
  outboxDone(ctx: ProfileExecutionContext, ids: readonly number[]): Promise<void>;
  /** Send one Invite, Accept or Decline directly; it also takes the matching kept item, so nothing goes twice. */
  laneSend(ctx: ProfileExecutionContext, relationshipId: string, wire: GroupWire): Promise<{ readonly ok: true } | { readonly ok: false; readonly refused: string }>;
  /** Move the oldest kept Invite, Accept or Decline into Core's 1:1 queue; `moved` says one went (call again). */
  laneFlush(ctx: ProfileExecutionContext): Promise<{ readonly ok: true; readonly moved: boolean } | { readonly ok: false; readonly refused: string }>;
  lanePump(ctx: ProfileExecutionContext): Promise<GroupStep>;
  frameReceive(ctx: ProfileExecutionContext, wrapper: string): Promise<GroupStep>;
  /** ADR-0317 send: after `frameSend` refused `large_frame`, seal the body once; then the receipt of its upload; then the pointers. */
  largePrepare(ctx: ProfileExecutionContext, to: GroupTarget, wire: GroupWire): Promise<LargePrepared>;
  largeReceipt(ctx: ProfileExecutionContext, blobId: string, receipt: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly refused: string }>;
  largeSend(ctx: ProfileExecutionContext, to: GroupTarget, wire: GroupWire): Promise<FrameSend>;
  /** ADR-0317 receive: where to fetch the blob of a wrapper `frameReceive` refused as `large_frame_fetch`; null when it is no pointer. */
  largeRef(ctx: ProfileExecutionContext, wrapper: string): LargeFrameRef | null;
  /** One fetched blob (hex), or every piece in the pointer's order (ADR-0336). */
  frameReceiveLarge(ctx: ProfileExecutionContext, wrapper: string, blob: string | readonly string[]): Promise<GroupStep>;
  /** Held large frames (waiting for a head) whose blob is fetched again before a retry. */
  pendingLarge(ctx: ProfileExecutionContext): readonly string[];
  /** ADR-0431: seal the earlier messages owed to a newcomer (`[]` when nothing waits). Optional: an older module sends none. */
  historyPrepare?(ctx: ProfileExecutionContext): Promise<readonly LargeUpload[]>;
  historyReceipt?(ctx: ProfileExecutionContext, blobId: string, receipt: string): Promise<void>;
  /** ADR-0431: the shared history to fetch, and then each fetched blob (none when the store no longer has it). */
  historyWanted?(ctx: ProfileExecutionContext): readonly HistoryWanted[];
  historyImport?(ctx: ProfileExecutionContext, id: string, blob?: string): Promise<boolean>;
  pendingRefresh(ctx: ProfileExecutionContext): Promise<void>;
  pendingRetry(ctx: ProfileExecutionContext): Promise<GroupStep>;
  /**
   * ADR-0331: one key-update Commit per Room where this device's leaf is due (ADR-0314 rules 3.2 and 3.3). An empty step unless the
   * runtime has `largeRooms`. Optional so an older module or a test core without it simply sends none.
   */
  keyUpdates?(ctx: ProfileExecutionContext): Promise<GroupStep>;
  /** Mint this device's fresh route and queue the `route_update` frames in Core's outbox (`queued` of them). */
  routeUpdate(ctx: ProfileExecutionContext, conversationId: string): Promise<{ readonly ok: true; readonly queued: number } | { readonly ok: false; readonly refused: string }>;
  /** Due revocations remain durable until the owning Home confirms DELETE. */
  routesExpire(ctx: ProfileExecutionContext): Promise<readonly DepositRevocation[]>;
  routeRevoked(ctx: ProfileExecutionContext, grant: DepositRevocation): Promise<void>;
  /** Dedicated queues due for retirement (overlap and grant debts over); durable, with the request id every retry reuses. */
  queueRetires(ctx: ProfileExecutionContext): Promise<readonly QueueRetirement[]>;
  queueRetired(ctx: ProfileExecutionContext, retired: QueueRetirement): Promise<void>;
}

export interface GroupDriverOptions {
  readonly core: GroupCore;
  readonly provider: Provider;
  readonly storage: (profileId: ProfileId) => EncryptedKv;
  readonly contextFor: (profileId: ProfileId) => ProfileExecutionContext;
  /** Keep a few route offers in Core (a route is minted for each Accept, Welcome and Room route update). */
  readonly topUp: (ctx: ProfileExecutionContext) => Promise<void>;
  readonly settleMint?: (ctx: ProfileExecutionContext) => Promise<void>;
  /** Called after a step that queued something on the 1:1 (the runtime then performs it). */
  readonly wake?: (profileId: ProfileId) => void;
  /** Wait before repeating a pass that could not finish (default 2000 ms; 0 = only when `flush` is called). */
  readonly retryMs?: number;
  /** How often a pass asks Core for due key updates (ADR-0331; default one hour; the first pass of a profile always asks). */
  readonly keyUpdateMs?: number;
  /** Delivery through a group queue (ADR-0332); without it no queue can be made, written or read. */
  readonly queue?: QueueHost;
}

export interface GroupDriver extends GroupApi {
  /** One full pass for the profile: settle, poll, pump, retry, route updates, then everything owed. True if anything moved. */
  flush(ctx: ProfileExecutionContext): Promise<boolean>;
  /** Resolves when no step or pass is in flight. */
  idle(): Promise<void>;
  /** Items still owed: Core's outbox plus the lane items Core keeps for its 1:1 queue. */
  pending(ctx: ProfileExecutionContext): Promise<number>;
  /** Frames this driver gave up on because the relay refused them for good (a revoked or unknown route). */
  readonly dropped: () => number;
  dispose(): void;
}

const CUR = "gdrv/cur/";
/** The most deposits reported in one call, so Core writes its state once for all of them (ADR-0369 "Size"). */
const REPORT_BATCH = 64;
/** Destinations in a row that may fail before a pass takes it that this device is offline and stops trying. */
const MAX_DOWN = 3;

const enc = new TextEncoder();
const dec = new TextDecoder();
const destKey = (t: GroupTarget): string => ("relationship" in t ? `r:${t.relationship}` : `d:${t.device}`);
const refused = (r: string): GroupStep => ({ ok: false, refused: r });

export function createGroupDriver(opts: GroupDriverOptions): GroupDriver {
  const { core, provider } = opts;
  const retryMs = opts.retryMs ?? 2000;
  const keyUpdateMs = opts.keyUpdateMs ?? 3_600_000;
  const keysAsked = new Map<ProfileId, number>();
  /** The one repeat waiting for each profile. */
  const timers = new Map<ProfileId, ReturnType<typeof setTimeout>>();
  /** Destinations whose last deposit failed, with when (a count): the next pass tries them last, the longest ago first. */
  const failing = new Map<string, number>();
  let failures = 0;
  const listeners = new Set<(profileId: ProfileId, events: readonly GroupEvent[]) => void>();
  let disposed = false;
  let dropped = 0;
  let reported = 0;
  /**
   * Deposits before the next report: one at first, doubling to {@link REPORT_BATCH} with each report that was stored, and one
   * again after a report that was not. So a page that closes early keeps most of its progress, and a store that refuses writes
   * does not make every try repeat a whole batch.
   */
  let batch = 1;
  let tail: Promise<unknown> = Promise.resolve();
  let inflight = 0;
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    inflight++;
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined).finally(() => { inflight--; });
    return run;
  };
  const available = (): boolean => core.available();
  const emit = (profileId: ProfileId, events: readonly GroupEvent[]): void => {
    if (events.length === 0) return;
    for (const l of [...listeners]) { try { l(profileId, events); } catch { /* a listener must not break the driver */ } }
  };
  /** After a durable step: Core accepts its own Commit once its frames are queued (ADR-0189 section 2). Events are merged into `step`. */
  async function settled(ctx: ProfileExecutionContext, step: Extract<GroupStep, { ok: true }>): Promise<Extract<GroupStep, { ok: true }>> {
    let events: readonly GroupEvent[] = step.events;
    for (let i = 0; i < 8; i++) {
      const s = await core.settle(ctx);
      if (!s.ok || (s.events.length === 0 && s.out.length === 0)) break;
      events = [...events, ...s.events];
    }
    return { ...step, events };
  }

  // ------------------------------------------------------------------------------------------ large frames (ADR-0317)

  /** `n` bytes from the platform's CSPRNG (fails closed). */
  function randomBytes(n: number): Uint8Array {
    const fill = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto?.getRandomValues?.bind(globalThis.crypto);
    if (fill === undefined) throw new Error("no secure random source");
    return fill(new Uint8Array(n));
  }

  /** A 32-byte owner capability and a 16-byte request id for one BlobStore put. */
  function putIds(): { ownerCap: string; requestId: string } {
    return { ownerCap: toHex(randomBytes(32)), requestId: toHex(randomBytes(16)) };
  }

  /**
   * Seal a body too large for one frame once, put it in the BlobStore unless it is already there, then seal the pointers.
   * An outage or a store that refuses the object answers a refusal, so the item waits and is tried again like any other.
   */
  async function sendLarge(ctx: ProfileExecutionContext, to: GroupTarget, wire: GroupWire): Promise<FrameSend> {
    const p = await core.largePrepare(ctx, to, wire);
    if (!p.ok) return { ok: false, refused: p.refused };
    // ADR-0336: every piece is its own put and receipt, in order; one that fails leaves the item to be tried again.
    const uploads = p.pieces ?? (p.upload === undefined ? [] : [{ blobId: p.blobId, ...p.upload }]);
    for (const u of uploads) {
      const ids = putIds();
      let r;
      try {
        r = await provider.perform(
          { call: "put_blob", blobId: u.blobId, ownerCap: ids.ownerCap, requestId: ids.requestId, digest: u.digest, length: u.length },
          { ciphertext: fromHex(u.ciphertext) },
        );
      } catch { return { ok: false, refused: "large_upload_unavailable" }; }
      if (r.result !== "bytes") return { ok: false, refused: r.result === "err" && (r.error.kind === "unavailable" || r.error.kind === "timeout") ? "large_upload_unavailable" : "large_upload_refused" };
      const k = await core.largeReceipt(ctx, u.blobId, r.bytes);
      if (!k.ok) return { ok: false, refused: k.refused };
    }
    return core.largeSend(ctx, to, wire);
  }

  /**
   * ADR-0431: upload the earlier messages owed to a newcomer, and fetch those shared with this device. An outage leaves them for
   * the next pass; Core seals what is owed afresh.
   */
  async function historyPass(ctx: ProfileExecutionContext): Promise<{ moved: boolean; retry: boolean }> {
    let moved = false;
    let retry = false;
    for (const u of (await core.historyPrepare?.(ctx)) ?? []) {
      const ids = putIds();
      try {
        const r = await provider.perform({ call: "put_blob", blobId: u.blobId, ownerCap: ids.ownerCap, requestId: ids.requestId, digest: u.digest, length: u.length }, { ciphertext: fromHex(u.ciphertext) });
        if (r.result !== "bytes") { retry = true; break; }
        await core.historyReceipt?.(ctx, u.blobId, r.bytes);
        moved = true;
      } catch { retry = true; break; }
    }
    for (const w of core.historyWanted?.(ctx) ?? []) {
      const f = await fetchLarge(w);
      if (f === "retry") { retry = true; continue; }
      const kept = (await core.historyImport?.(ctx, w.id, f === "gone" || typeof f.blob !== "string" ? undefined : f.blob)) ?? false;
      moved = true;
      if (kept) emit(ctx.profileId, [{ kind: "history_received", conversationId: w.conversationId as GroupId }]);
    }
    return { moved, retry };
  }

  /** ADR-0446: fetch the card a bot link names and read whose it is, before anyone is asked to add it. */
  async function botFromLink(link: string): Promise<BotFromLink> {
    const place = core.botLink?.(link);
    if (place === undefined || !("locations" in place)) return { ok: false, refused: place !== undefined && "refused" in place ? place.refused : "unsupported" };
    let r;
    try { r = await provider.perform({ call: "get_blob", ...place }); } catch { return { ok: false, refused: "bot_link_unavailable" }; }
    // A card the store no longer has has ended, as one past its time has.
    if (r.result !== "bytes") return { ok: false, refused: r.result === "err" && (r.error.kind === "unavailable" || r.error.kind === "timeout") ? "bot_link_unavailable" : "bot_link_expired" };
    const card = core.botLink?.(link, r.bytes);
    if (card === undefined || !("name" in card)) return { ok: false, refused: card !== undefined && "refused" in card ? card.refused : "bot_link_invalid" };
    return { ok: true, name: card.name, blob: r.bytes };
  }

  type Fetched = { readonly blob: string | readonly string[] } | "retry" | "gone";
  /**
   * Fetch a pointer's blob from the first location that answers; an outage is retried, a missing or wrong object is not.
   * ADR-0336: a body in several pieces is fetched piece by piece, in order, and handed over only when every piece is in.
   */
  async function fetchLarge(ref: LargeFrameRef): Promise<Fetched> {
    const blobs: string[] = [];
    for (const p of ref.pieces ?? [ref]) {
      let r;
      try { r = await provider.perform({ call: "get_blob", locations: p.locations, readCap: p.readCap, digest: p.digest, length: p.length }); } catch { return "retry"; }
      if (r.result !== "bytes") return r.result === "err" && (r.error.kind === "unavailable" || r.error.kind === "timeout") ? "retry" : "gone";
      blobs.push(r.bytes);
    }
    const [only, ...rest] = blobs;
    return { blob: only !== undefined && rest.length === 0 ? only : blobs };
  }

  /** Hand Core one received wrapper; a large pointer is applied with its fetched blob. "retry" leaves the wrapper unacknowledged. */
  async function receiveOne(ctx: ProfileExecutionContext, wrapper: string): Promise<GroupStep | "retry"> {
    const s = await core.frameReceive(ctx, wrapper);
    if (s.ok || s.refused !== "large_frame_fetch") return s;
    const ref = core.largeRef(ctx, wrapper);
    if (ref === null) return s;
    const f = await fetchLarge(ref);
    if (f === "retry") return "retry";
    if (f === "gone") return s; // the object is gone or not what the pointer committed to: a drop, as for any bad frame
    return core.frameReceiveLarge(ctx, wrapper, f.blob);
  }

  // ------------------------------------------------------------------------------------------ deposit

  type Deposited = "done" | "retry" | "refused";
  /** Deposit one sealed wrapper. A relay that refuses it for good (a revoked or unknown route) ends it; an outage repeats it. */
  async function deposit(s: SealedFrame): Promise<Deposited> {
    let r;
    try { r = await provider.perform({ call: "deposit", mailbox: s.entry.capability, relayUri: s.entry.relayUri, bytes: s.wrapper, ...(s.own === true ? { quiet: true, orLoud: true } : {}) }); } catch { return "retry"; }
    if (r.result !== "err") return "done";
    if (r.error.kind === "unavailable" || r.error.kind === "timeout") return "retry";
    return "refused";
  }

  /**
   * Core's outbox, oldest first: seal, deposit every wrapper, then report the items done, up to {@link REPORT_BATCH} in one
   * call. A report that is lost only means those deposits are repeated, which receivers drop. Order is kept per destination:
   * each member has a delivery service of their own, so one that is down or full must not hold back what is for the others.
   */
  async function drainOutbox(ctx: ProfileExecutionContext): Promise<{ moved: boolean; retry: boolean }> {
    let moved = false;
    let retry = false;
    const blocked = new Set<string>();
    let down = 0;
    const tried = (to: GroupTarget): string => `${ctx.profileId} ${destKey(to)}`;
    const items = core.outbox(ctx)
      .flatMap((item) => ("queue" in item.to ? [] : [{ item: { ...item, to: item.to }, last: failing.get(tried(item.to)) ?? 0 }]))
      .sort((a, b) => a.last - b.last);
    const done: number[] = [];
    const report = async (): Promise<void> => {
      if (done.length === 0) return;
      const next = Math.min(batch * 2, REPORT_BATCH);
      batch = 1;
      await core.outboxDone(ctx, done.splice(0));
      batch = next;
    };
    try {
      for (const { item } of items) {
        const key = destKey(item.to);
        if (blocked.has(key)) continue; // nothing later goes ahead of an earlier frame for the same destination
        let sealed = await core.frameSend(ctx, item.to, item.wire);
        if (!sealed.ok && sealed.refused === "no_route_offer") { await opts.topUp(ctx); sealed = await core.frameSend(ctx, item.to, item.wire); }
        if (!sealed.ok && sealed.refused === "large_frame") {
          sealed = await sendLarge(ctx, item.to, item.wire);
          if (!sealed.ok && sealed.refused === "no_route_offer") { await opts.topUp(ctx); sealed = await core.largeSend(ctx, item.to, item.wire); }
        }
        if (!sealed.ok) {
          // A route that is missing or stale waits for the member's route update (ADR-0142 section 9: queue, never fall back).
          blocked.add(key);
          retry = true;
          continue;
        }
        let ok = true;
        for (const s of sealed.sealed) {
          const result = await deposit(s);
          if (result === "retry" || (result === "refused" && item.wire.t === "route_update")) { ok = false; break; }
          if (result === "refused") dropped++;
        }
        if (!ok) {
          retry = true;
          blocked.add(key);
          failing.set(tried(item.to), ++failures);
          if (++down === MAX_DOWN) break;
          continue;
        }
        down = 0;
        failing.delete(tried(item.to));
        done.push(item.id);
        if (done.length >= batch) await report();
        moved = true;
      }
    } finally {
      await report(); // what was deposited is reported, even when a later item fails
    }
    return { moved, retry };
  }

  /** Invite, Accept and Decline: ask Core to move each kept one into its 1:1 queue (Core removes it in the same transaction). */
  async function drainLane(ctx: ProfileExecutionContext): Promise<{ moved: boolean; retry: boolean }> {
    let moved = false;
    for (let i = 0; i < 128; i++) {
      let r = await core.laneFlush(ctx);
      if (!r.ok && r.refused === "no_route_offer") { await opts.topUp(ctx); r = await core.laneFlush(ctx); }
      // Every kept item waits (no route offer, relationship not usable yet): Core keeps them and we try again later.
      if (!r.ok) return { moved, retry: true };
      if (!r.moved) return { moved, retry: false };
      moved = true;
      opts.wake?.(ctx.profileId);
    }
    return { moved, retry: true };
  }

  // ------------------------------------------------------------------------------------------ receive

  /**
   * Poll each per-Room mailbox, give each wrapper to Core, and acknowledge only what Core has made durable. `heard`: a mailbox was
   * read to its end, or there is none. With `ask`, a provider that can tell a failed read from an empty mailbox has to.
   */
  async function pollRooms(ctx: ProfileExecutionContext, ask = false): Promise<{ moved: boolean; heard: boolean }> {
    const kv = opts.storage(ctx.profileId);
    const { mailboxes } = core.status(ctx);
    let moved = false;
    let heard = mailboxes.length === 0;
    for (const m of mailboxes) {
      const ck = CUR + m.mailbox;
      const cur = await kv.get(ck);
      let after = cur.ok && cur.value !== undefined ? Number(dec.decode(cur.value)) : 0;
      let items;
      let whole = true;
      try {
        if (ask && provider.drain) ({ items, complete: whole } = await provider.drain(m.mailbox, after, m.relayUri));
        else items = await provider.poll(m.mailbox, after, "relay", m.relayUri);
      } catch { continue; }
      for (const it of [...items].sort((a, b) => a.seq - b.seq)) {
        if (it.seq <= after) continue;
        const s = await receiveOne(ctx, it.bytes); // a refusal is a drop that changed nothing: the frame is not repeated
        if (s === "retry") { whole = false; break; } // a large frame's blob could not be fetched now: keep it (and what follows) for the next poll
        if (s.ok) { emit(ctx.profileId, (await settled(ctx, s)).events); moved = true; }
        after = it.seq;
        await kv.put(ck, enc.encode(String(after)));
        try { await provider.perform({ call: "ack", mailbox: m.mailbox, seq: after, kind: "relay", relayUri: m.relayUri }); } catch { /* the cursor already keeps it from being handled twice */ }
      }
      heard = heard || whole;
    }
    return { moved, heard };
  }

  /**
   * What waits in the Rooms, before this device joins a call it knows of: somebody may have been removed while the app was closed or
   * offline, and the first media key goes to everyone this device counts in the call (ADR-0383). False when no mailbox answered.
   */
  async function catchUp(ctx: ProfileExecutionContext): Promise<boolean> {
    for (let i = 0; ; i++) {
      const r = await pollRooms(ctx, true);
      if (!r.heard || !r.moved || i === 20) return r.heard;
    }
  }

  async function pass(ctx: ProfileExecutionContext): Promise<{ moved: boolean; retry: boolean }> {
    let moved = false;
    let retry = false;
    const note = (r: { moved: boolean; retry: boolean }): void => { moved = moved || r.moved; retry = retry || r.retry; };
    // Start-up and after a crash: a Commit that was durable is finished before anything else.
    const first = await core.settle(ctx);
    if (first.ok && (first.events.length > 0 || first.out.length > 0)) { emit(ctx.profileId, first.events); moved = true; }
    await opts.settleMint?.(ctx);
    // ADR-0331: at start-up and then about hourly, send the key updates that fell due; Core sends none unless larger Rooms are on.
    const lastKeys = keysAsked.get(ctx.profileId);
    if (core.keyUpdates !== undefined && (lastKeys === undefined || Date.now() - lastKeys >= keyUpdateMs)) {
      keysAsked.set(ctx.profileId, Date.now());
      const k = await core.keyUpdates(ctx);
      if (k.ok && (k.events.length > 0 || k.out.length > 0)) { emit(ctx.profileId, (await settled(ctx, k)).events); moved = true; }
    }
    for (const grant of await core.routesExpire(ctx)) {
      if (!provider.revokeDeposit) continue;
      try {
        await provider.revokeDeposit(grant);
        await core.routeRevoked(ctx, grant);
      } catch { retry = true; }
    }
    // A retired Room queue is released at the Home that holds it, and only there; a failure or a lost reply is retried by Core's
    // durable debt after its backoff, with the same request id (ADR-0229 section 3).
    for (const q of await core.queueRetires(ctx)) {
      if (!provider.retireQueue) continue;
      try {
        if ((await provider.retireQueue(q)) === "retired") await core.queueRetired(ctx, q);
      } catch { retry = true; }
    }
    if ((await pollRooms(ctx)).moved) moved = true;
    const pumped = await core.lanePump(ctx);
    if (pumped.ok && (pumped.events.length > 0 || pumped.out.length > 0)) { emit(ctx.profileId, (await settled(ctx, pumped)).events); moved = true; }
    // Held frames: ask for the heads they wait for, then retry what a poll or a head may have unblocked.
    if (core.status(ctx).pending > 0) {
      await core.pendingRefresh(ctx);
      opts.wake?.(ctx.profileId);
      const r = await core.pendingRetry(ctx);
      if (r.ok && (r.events.length > 0 || r.out.length > 0)) { emit(ctx.profileId, (await settled(ctx, r)).events); moved = true; }
      // A held large frame needs its blob again for each retry (Core keeps only the pointer).
      for (const w of core.pendingLarge(ctx)) {
        const ref = core.largeRef(ctx, w);
        if (ref === null) continue;
        const f = await fetchLarge(ref);
        if (f === "retry") { retry = true; continue; }
        if (f === "gone") continue;
        const l = await core.frameReceiveLarge(ctx, w, f.blob);
        if (l.ok && (l.events.length > 0 || l.out.length > 0)) { emit(ctx.profileId, (await settled(ctx, l)).events); moved = true; }
      }
    }
    // After a removal each remaining device mints a fresh route and tells the new roster (ADR-0189 section 1.3).
    for (const room of core.status(ctx).routeOwed) {
      await opts.topUp(ctx);
      const u = await core.routeUpdate(ctx, room); // route generation and per-destination distribution debt are committed together
      if (!u.ok) { if (u.refused === "no_route_offer" || u.refused === "route_slots_full") retry = true; continue; }
      moved = true;
    }
    note(await historyPass(ctx)); // before the lane, so a sealed reference goes out in the same pass
    note(await drainLane(ctx));
    note(await drainOutbox(ctx));
    // Guests at this person's own Beacon whom they let in, or turned down (ADR-0453). Never holds up delivery; tried again later.
    if (provider.settleGuestPlace && core.guestPlaces) for (const p of core.guestPlaces(ctx)) await provider.settleGuestPlace(p).catch(() => undefined);
    if (queueWorker && (await queueWorker.pass(ctx))) moved = true;
    // A deposit a relay refused for good ended its item: tell the client so it can say "could not deliver" (never silent).
    const lost = core.status(ctx).laneLost;
    if (dropped + lost > reported) { emit(ctx.profileId, [{ kind: "undeliverable", count: dropped + lost - reported }]); reported = dropped + lost; }
    return { moved, retry };
  }

  function schedule(ctx: ProfileExecutionContext): void {
    // One repeat per profile: with a second, each would set its own next, and every poll that found the wait on would add one more.
    if (disposed || retryMs <= 0 || timers.has(ctx.profileId)) return;
    timers.set(ctx.profileId, setTimeout(() => { timers.delete(ctx.profileId); void flush(ctx); }, retryMs));
  }

  function flush(ctx: ProfileExecutionContext): Promise<boolean> {
    if (!available()) return Promise.resolve(false);
    return exclusive(async () => {
      let any = false;
      for (let i = 0; i < 20 && !disposed; i++) {
        let r;
        try { r = await pass(ctx); } catch { schedule(ctx); return any; }
        any = any || r.moved;
        if (r.retry) { schedule(ctx); return any; }
        if (!r.moved) return any;
      }
      return any;
    }).catch(() => false);
  }

  const kick = (ctx: ProfileExecutionContext): void => { if (!disposed) void flush(ctx); };

  const { queueWork, queueDone, queueReceive, queueFallback } = core;
  const queueWorker = opts.queue && queueWork && queueDone && queueReceive && queueFallback ? createQueueWorker({
    core: { queueWork, queueDone, queueReceive, queueFallback, outboxDone: (c, ids) => core.outboxDone(c, ids) },
    host: opts.queue,
    step: async (ctx, s) => { if (s.ok) emit(ctx.profileId, (await settled(ctx, s)).events); },
    emit,
    kick,
  }) : undefined;

  /** ADR-0332: make a queue on the person's own Beacon and name it in the group, or go back to direct delivery. */
  async function delivery(ctx: ProfileExecutionContext, conversationId: GroupId, on: boolean): Promise<GroupStep> {
    const set = (url: string | null, queue: string | null, cap: string | null): Promise<GroupStep> =>
      core.do(ctx, { kind: "room_setting", conversationId, setting: { delivery: { url, queue, cap } }, confirmed: true });
    if (!on) return set(null, null, null);
    if (!queueWorker || !opts.queue) return refused("unsupported");
    const url = await opts.queue.ownBeacon();
    if (url === null) return refused("no_beacon");
    const client = await opts.queue.client(url);
    const supported = await client.supported();
    if (supported !== "yes") return refused(supported === "no" ? "beacon_too_old" : "unavailable");
    const queue = randomBytes(32);
    const cap = randomBytes(32);
    const made = await client.create(queue, cap);
    if (!made.ok) return refused(made.failure.name === "unauthorized" ? "no_beacon" : made.failure.name === "quota" ? "beacon_full" : "unavailable");
    const step = await set(url, toHex(queue), toHex(cap));
    if (!step.ok) await client.remove(queue, cap);
    return step;
  }

  async function run(ctx: ProfileExecutionContext, step: () => Promise<GroupStep>): Promise<GroupStep> {
    const s = await exclusive(async () => {
      let r = await step();
      if (r.ok) {
        r = await settled(ctx, r);
        emit(ctx.profileId, r.events);
      }
      return r;
    });
    kick(ctx);
    return s;
  }

  return {
    available,
    do: async (ctx, intent: GroupIntent) => {
      if (!available()) return refused("groups_unavailable");
      return run(ctx, async () => {
        if (intent.kind === "group_delivery") return delivery(ctx, intent.conversationId, intent.on);
        // The queue worker gives the Beacon the route, or takes it back, in the pass that follows.
        if (intent.kind === "group_alerts") return core.queueAlerts?.(ctx, intent.conversationId, intent.on) ?? refused("unsupported");
        if (intent.kind === "join_call" && intent.callId !== undefined && !(await catchUp(ctx))) return refused("unavailable");
        return core.do(ctx, intent);
      });
    },
    receive: (ctx, from: GroupSender, wire) => (available() ? run(ctx, () => core.receive(ctx, from, wire)) : Promise.resolve(refused("groups_unavailable"))),
    // Base-module queries: they work whether or not the group engine is present (that is their point).
    held: (ctx) => core.held(ctx),
    ackHeldOverflow: (ctx) => core.ackHeldOverflow(ctx),
    rejoin: (ctx) => core.rejoin?.(ctx) ?? { contacts: [], pending: [], reviews: [] },
    list: (ctx) => (available() ? core.list(ctx) : []),
    get: (ctx, id: GroupId) => (available() ? core.get(ctx, id) : null),
    invites: (ctx) => (available() ? core.invites(ctx) : []),
    linkPreview: (ctx, text) => (available() ? (core.linkPreview?.(ctx, text) ?? null) : null),
    messages: (ctx, id) => (available() ? core.messages(ctx, id) : []),
    notices: (ctx, id) => (available() ? core.notices(ctx, id) : []),
    recentChanges: (ctx, id) => (available() ? (core.recentChanges?.(ctx, id) ?? []) : []),
    ...(core.communities === undefined ? {} : { communities: (ctx: ProfileExecutionContext) => (available() ? core.communities?.(ctx) ?? [] : []) }),
    ...(core.topics === undefined ? {} : { topics: (ctx: ProfileExecutionContext, id: GroupId) => (available() ? core.topics?.(ctx, id) ?? [] : []) }),
    ...(core.scope === undefined ? {} : { scope: (ctx: ProfileExecutionContext, id: GroupId) => (available() ? core.scope?.(ctx, id) ?? [] : []) }),
    ...(core.botLink === undefined ? {} : { botFromLink: (_ctx: ProfileExecutionContext, link: string) => (available() ? botFromLink(link) : Promise.resolve({ ok: false as const, refused: "groups_unavailable" })) }),
    settle: (ctx) => (available() ? run(ctx, () => core.settle(ctx)) : Promise.resolve(refused("groups_unavailable"))),
    // The feed belongs to Core's commit stream; the driver only passes it on (a Core without one reports nothing).
    ...(core.onChange === undefined ? {} : { onChange: (l: (profileId: ProfileId) => void) => core.onChange?.(l) ?? (() => undefined) }),
    onEvents(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    flush,
    async idle() {
      for (let i = 0; i < 100; i++) {
        const t = tail;
        await t;
        if (inflight === 0) return;
      }
    },
    pending(ctx) {
      return Promise.resolve(core.outbox(ctx).length + core.status(ctx).laneOut);
    },
    dropped: () => dropped,
    dispose() {
      disposed = true;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      queueWorker?.dispose();
      listeners.clear();
    },
  };
}
