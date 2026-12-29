// SPDX-License-Identifier: MPL-2.0
// Channels in the app, without screens (ADR-0365), between Core (`channel_do`), the Beacon client and the screens.
// Owner side: Core signs, the commit is stored, then the exact bytes are uploaded, then Core is told. Everything owed is worked out again
// from stored state, so a crash or a lost network at any step is resumed by doing it again. Follower side: nothing is asked of a Beacon
// before the person opens a link, then a followed channel is asked when opened and otherwise at most every 15 minutes.
import { decodePublicationPage } from "@om/home-wire";
import type { PublicationClient } from "@om/provider-http";
import { fromHex, toHex, type ChannelPost, type OwnedChannel } from "@om/core-wasm";
import type { EncryptedKv } from "@om/platform-api";
import { parseChannelLink, webChannelLink } from "./link";
import { ChannelError, accepted, createMirror, failureError, type ChannelCore, type Loaded } from "./mirror";
import { createChannelStorage, type FollowRecord, type OwnRecord } from "./storage";
import type { Channel, ChannelProblem, ChannelStore, ChannelsSnapshot, Preview, SendResult } from "./types";

export const CHANNEL_REFRESH_MS = 15 * 60_000;
/** How long a held or limited Beacon is left alone when it does not say. */
export const CHANNEL_BACKOFF_MS = 15 * 60_000;
/** A Beacon keeps 10 channels (ADR-0365 decision 5). */
export const MAX_OWNED = 10;
/** Core holds at most 64 open views. */
export const MAX_FOLLOWED = 64;

export interface ChannelPorts {
  /** `channel_do` of the open identity; a reply's commit is durable when it resolves (`WasmCoreClient.channels.do`). */
  readonly core: ChannelCore;
  /** The identity's vault-sealed store. */
  readonly kv: EncryptedKv;
  /** A client for one Beacon; it carries the owner's admission when this device has it for that address. */
  readonly beacon: (url: string) => Promise<PublicationClient>;
  /** The person's own main Beacon. */
  readonly ownBeacon: () => Promise<string | undefined>;
  /** The app's origin, for links. */
  readonly origin: string;
  readonly allowLoopbackHttp?: boolean;
  readonly now?: () => number;
}

type Stored<T> = T & { readonly total?: number; readonly unread?: number; readonly last?: ChannelPost };
type Follow = Stored<FollowRecord>;
type Own = Stored<OwnRecord>;

interface Entry {
  readonly id: string;
  own?: { record: Own | undefined; state: OwnedChannel } | undefined;
  follow?: Follow | undefined;
  posts: readonly ChannelPost[];
  problem?: ChannelProblem | undefined;
  retryAtMs?: number | undefined;
}

/** The Beacon's last page is not the one the upload was built on: read the logs again. */
class Stale extends Error {}

const problemFrom = (e: unknown): ChannelProblem => (e instanceof ChannelError ? e.problem : "failed");
const lastShown = (posts: readonly ChannelPost[]): ChannelPost | undefined => [...posts].reverse().find((p) => !p.retracted);
const unreadAfter = (posts: readonly ChannelPost[], read: number): number => posts.slice(read).filter((p) => !p.retracted).length;

export function createChannelStore(ports: ChannelPorts): ChannelStore {
  const storage = createChannelStorage(ports.kv);
  const mirror = createMirror(ports.core);
  const now = ports.now ?? (() => Date.now());
  const entries = new Map<string, Entry>();
  /** `read|url`, `write|url` (and `|id` for a per-channel rate) to the time the Beacon may be asked again. */
  let holds: Record<string, number> = {};
  /** A read-back whose commit failed: Core may think it is synced while the stored state is not. */
  const unsynced = new Set<string>();

  // ------------------------------------------------------------------------------------------ snapshot
  let ready = false;
  let snapshot: ChannelsSnapshot = { ready, channels: [] };
  const listeners = new Set<() => void>();

  function channelOf(e: Entry): Channel {
    const own = e.own;
    const record = own?.record ?? e.follow;
    const beacon = record?.beacon ?? "";
    const pin = own?.state.pin ?? e.follow?.pin ?? "";
    const loaded = e.posts.length > 0;
    const read = e.follow?.read ?? (loaded ? e.posts.length : (own?.record?.total ?? 0));
    const discussion = own !== undefined ? (own.state.discussion ?? undefined) : e.follow?.discussion;
    return {
      id: e.id,
      own: own !== undefined,
      name: own?.state.name ?? e.follow?.name ?? "",
      description: own?.state.description ?? e.follow?.description ?? "",
      ...(discussion === undefined ? {} : { discussion }),
      link: beacon === "" ? "" : webChannelLink({ id: e.id, pin, beacon }, ports.origin),
      posts: e.posts,
      unread: own !== undefined ? 0 : loaded ? unreadAfter(e.posts, read) : (e.follow?.unread ?? 0),
      readCount: read,
      lastPost: loaded ? lastShown(e.posts) : record?.last,
      problem: e.problem,
      retryAtMs: e.retryAtMs,
      waiting: own !== undefined && own.state.pending !== null,
      deleting: own?.record?.deleting === true,
    };
  }

  function emit(): void {
    snapshot = { ready, channels: [...entries.values()].map(channelOf) };
    for (const l of [...listeners]) l();
  }

  // ------------------------------------------------------------------------------------------ order
  const queues = new Map<string, Promise<unknown>>();
  /** One thing at a time per channel. */
  function locked<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (queues.get(id) ?? Promise.resolve()).then(work, work);
    queues.set(id, run.catch(() => undefined));
    return run;
  }

  let loading: Promise<void> | undefined;
  const init = (): Promise<void> => (loading ??= read().catch((e: unknown) => { loading = undefined; throw e; }));

  async function read(): Promise<void> {
    holds = (await storage.get<Record<string, number>>("holds")) ?? {};
    const { channels } = accepted<{ readonly channels: readonly OwnedChannel[] }>(await ports.core({ kind: "list" }));
    const creating = await storage.get<{ readonly beacon: string }>("creating");
    for (const state of channels) {
      let record = await storage.get<Own>(`own/${state.channel}`);
      // Stopped between Core creating the channel and its record: it was made here, for that Beacon.
      if (record === undefined && creating !== undefined) {
        record = { beacon: creating.beacon, sent: false };
        await storage.put(`own/${state.channel}`, record);
      }
      entries.set(state.channel, { id: state.channel, own: { record, state }, posts: [] });
    }
    if (creating !== undefined) await storage.delete("creating");
    for (const id of await storage.keys("follow/")) {
      const follow = await storage.get<Follow>(`follow/${id}`);
      if (follow !== undefined && !entries.has(id)) entries.set(id, { id, follow, posts: [] });
    }
    // Left over from a stop part way through removing, unfollowing or following.
    for (const id of await storage.keys("own/")) if (!entries.has(id)) await storage.delete(`own/${id}`);
    for (const key of await storage.keys("page/")) {
      const id = key.slice(0, key.indexOf("/"));
      if (!entries.has(id)) await storage.deletePages(id);
    }
    ready = true;
    emit();
  }

  // ------------------------------------------------------------------------------------------ holds
  function heldUntil(kind: "read" | "write", url: string, id: string): number | undefined {
    const until = Math.max(holds[`${kind}|${url}`] ?? 0, holds[`${kind}|${url}|${id}`] ?? 0);
    return until > now() ? until : undefined;
  }
  function checkHeld(kind: "read" | "write", url: string, id: string): void {
    const until = heldUntil(kind, url, id);
    if (until !== undefined) throw new ChannelError("held", Math.ceil((until - now()) / 1000));
  }
  /** A held Beacon (free use) is left alone for all its channels; one with a Retry-After, for this channel. */
  async function backOff(e: unknown, kind: "read" | "write", url: string, id: string): Promise<void> {
    if (!(e instanceof ChannelError) || e.problem !== "held" || heldUntil(kind, url, id) !== undefined) return;
    const key = e.retryAfterSeconds === undefined ? `${kind}|${url}` : `${kind}|${url}|${id}`;
    holds = { ...Object.fromEntries(Object.entries(holds).filter(([, t]) => t > now())), [key]: now() + (e.retryAfterSeconds === undefined ? CHANNEL_BACKOFF_MS : e.retryAfterSeconds * 1000) };
    await storage.put("holds", holds);
  }

  function setProblem(e: Entry, error: unknown, url: string | undefined): void {
    e.problem = problemFrom(error);
    e.retryAtMs = e.problem === "held" && url !== undefined ? Math.max(heldUntil("read", url, e.id) ?? 0, heldUntil("write", url, e.id) ?? 0) || undefined : undefined;
  }
  const clearProblem = (e: Entry): void => { e.problem = undefined; e.retryAtMs = undefined; };

  // ------------------------------------------------------------------------------------------ owner
  const ownedNow = async (id: string): Promise<OwnedChannel> => accepted<OwnedChannel>(await ports.core({ kind: "owned", channel: id }));

  async function saveOwn(e: Entry, record: Own): Promise<void> {
    await storage.put(`own/${e.id}`, record);
    if (e.own !== undefined) e.own.record = record;
  }

  function took(e: Entry, state: OwnedChannel): OwnedChannel {
    if (e.own !== undefined) e.own.state = state;
    return state;
  }

  /** The record with this as its last post, for the row in the chat list. */
  function withLast<T extends Stored<object>>(record: T, last: ChannelPost | undefined): T {
    const next: Stored<object> = { ...record };
    delete (next as { last?: ChannelPost }).last;
    return { ...next, ...(last === undefined ? {} : { last }) } as T;
  }

  async function showPosts(e: Entry, posts: readonly ChannelPost[]): Promise<void> {
    e.posts = posts;
    const record = e.own?.record;
    const last = lastShown(posts);
    if (record === undefined || (record.total === posts.length && JSON.stringify(record.last) === JSON.stringify(last))) return;
    await saveOwn(e, withLast({ ...record, total: posts.length }, last));
  }

  async function tail(id: string, log: string): Promise<{ page: number; bytes: Uint8Array; entries: readonly string[] } | undefined> {
    const page = await storage.lastPage(id, log);
    const bytes = page < 0 ? undefined : await storage.page(id, log, page);
    return bytes === undefined ? undefined : { page, bytes, entries: decodePublicationPage(bytes).map(toHex) };
  }

  /** Appends after the last page kept, and keeps the new one. Only confirmed bytes are kept. */
  async function upload(e: Entry, url: string, cap: string, log: string, what: readonly string[], after: Awaited<ReturnType<typeof tail>>): Promise<void> {
    checkHeld("write", url, e.id);
    const client = await ports.beacon(url);
    const r = await client.append(fromHex(e.id), fromHex(cap), log === "control" ? log : fromHex(log), what.map(fromHex), after);
    if (!r.ok) {
      if (r.failure.kind === "home" && r.failure.name === "stale_generation") throw new Stale();
      const error = failureError(r.failure);
      await backOff(error, "write", url, e.id);
      throw error;
    }
    // A page that was closed by a longer write is read again rather than trusted short.
    if (after !== undefined && r.value.page > after.page && what.length > 1) await storage.deletePage(e.id, log, after.page);
    await storage.putPage(e.id, log, r.value.page, r.value.bytes);
  }

  async function uploadControl(e: Entry, url: string, state: OwnedChannel): Promise<void> {
    const after = await tail(e.id, "control");
    const at = after === undefined ? 0 : state.control.lastIndexOf(after.entries[after.entries.length - 1] ?? "");
    if (at < 0) throw new Stale();
    if (after === undefined || at < state.control.length - 1) await upload(e, url, state.publishCap, "control", state.control.slice(at), after);
  }

  /** Sends what is stored and not yet on the Beacon, control states first. Signs nothing. */
  async function publish(e: Entry, record: Own): Promise<OwnedChannel> {
    let state = await ownedNow(e.id);
    try {
      await uploadControl(e, record.beacon, state);
    } catch (error) {
      // Refused for space before the Beacon holds anything of this channel: it keeps as many channels as it can.
      throw !record.sent && error instanceof ChannelError && error.problem === "full" ? new ChannelError("limit") : error;
    }
    if (!record.sent) await saveOwn(e, { ...(e.own?.record ?? record), sent: true });
    if (state.pending === null) return took(e, state);
    took(e, state);
    const log = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", fromHex(state.publicKey))));
    const after = await tail(e.id, log);
    if (after?.entries[after.entries.length - 1] !== state.pending) {
      await upload(e, record.beacon, state.publishCap, log, after === undefined ? [state.publicKey, state.pending] : [state.pending], after);
    }
    state = accepted<OwnedChannel>(await ports.core({ kind: "uploaded", channel: e.id }));
    return took(e, state);
  }

  /** Reads the channel's logs from the Beacon and lets Core continue after what is there (after a reopen or a restore). */
  async function readBack(e: Entry): Promise<Own> {
    const record = e.own?.record;
    const url = record?.beacon ?? (await ports.ownBeacon());
    if (url === undefined) throw new ChannelError("no_beacon");
    checkHeld("read", url, e.id);
    const state = await ownedNow(e.id);
    const source = async () => ({ id: e.id, pin: state.pin, client: await ports.beacon(url), storage, publicKey: state.publicKey, probe: true });
    let loaded: Loaded;
    try {
      loaded = await mirror.load(await source());
      // The Beacon is behind on control states (an upload that was lost with the old device): send them, then read again.
      const at = state.control.lastIndexOf(loaded.control[loaded.control.length - 1] ?? "");
      if (at >= 0 && at < state.control.length - 1) {
        await uploadControl(e, url, state);
        loaded = await mirror.load(await source());
      }
    } catch (error) {
      const gone = error instanceof ChannelError && error.problem === "not_found" && record?.sent === true ? new ChannelError("deleted") : error;
      await backOff(gone, "read", url, e.id);
      throw gone;
    }
    try {
      took(e, accepted<OwnedChannel>(await ports.core({ kind: "sync", channel: e.id, control: loaded.control })));
      unsynced.delete(e.id);
    } catch (error) {
      unsynced.add(e.id);
      throw error;
    }
    const next: Own = { ...(e.own?.record ?? {}), beacon: url, sent: true };
    await saveOwn(e, next);
    await showPosts(e, loaded.view.posts);
    return next;
  }

  /** Sends everything owed and, after a reopen or a restore, reads back. Afterwards Core may sign. */
  async function flush(e: Entry): Promise<Own> {
    took(e, await ownedNow(e.id));
    if (e.own?.record?.deleting === true) throw new ChannelError("deleted");
    // No record: restored from a backup. The Beacon is read before anything is sent.
    let record = e.own?.record ?? (await readBack(e));
    let state: OwnedChannel;
    try {
      state = await publish(e, record);
    } catch (error) {
      if (!(error instanceof Stale)) throw error;
      record = await readBack(e);
      state = await publish(e, record);
    }
    if (!state.tipKnown || unsynced.has(e.id)) {
      record = await readBack(e);
      await publish(e, record);
    }
    return e.own?.record ?? record;
  }

  /** The owner's own view: what is kept, else what Core holds; with the post still waiting. */
  async function showOwn(e: Entry): Promise<void> {
    const state = await ownedNow(e.id);
    took(e, state);
    if (!mirror.isOpen(e.id)) {
      try {
        e.posts = (await mirror.load({ id: e.id, pin: state.pin, storage, publicKey: state.publicKey })).view.posts;
      } catch { /* not all of it is kept yet: the view below starts from the control log */ }
    }
    // A waiting event belongs to the current key; one made before a restore may not, and is left to the read-back.
    if (!state.keyLost) await showPosts(e, (await mirror.show(state, state.pending)).posts);
  }

  async function sendOwn(id: string): Promise<void> {
    const e = entries.get(id);
    if (e?.own === undefined) return;
    try {
      await flush(e);
      clearProblem(e);
    } catch (error) {
      setProblem(e, error instanceof Stale ? new ChannelError("failed") : error, e.own.record?.beacon);
    }
  }

  async function write(id: string, sign: (state: OwnedChannel) => Promise<object>): Promise<SendResult> {
    await init();
    return locked(id, async (): Promise<SendResult> => {
      const e = entries.get(id);
      if (e?.own === undefined) return { kind: "refused", problem: "failed" };
      let record: Own;
      try {
        record = await flush(e);
        await showOwn(e);
        let state = await ownedNow(id);
        // A full or lost key: the next one is appointed without bothering anyone; its control state goes up before the event.
        const rotate = async (): Promise<void> => { state = took(e, accepted<OwnedChannel>(await ports.core({ kind: "rotate", channel: id }))); };
        if (state.keyLost || state.needsRotation) await rotate();
        let reply = await sign(state);
        if ("refused" in reply && reply.refused === "rotation_needed") {
          await rotate();
          reply = await sign(state);
        }
        state = took(e, accepted<OwnedChannel>(reply as OwnedChannel | { refused: string }));
        await showPosts(e, (await mirror.show(state, state.pending)).posts);
      } catch (error) {
        const problem = error instanceof Stale ? "failed" : problemFrom(error);
        setProblem(e, new ChannelError(problem), e.own.record?.beacon);
        emit();
        return { kind: "refused", problem };
      }
      try {
        await publish(e, e.own.record ?? record);
        clearProblem(e);
        emit();
        return { kind: "sent" };
      } catch (error) {
        setProblem(e, error instanceof Stale ? new ChannelError("failed") : error, record.beacon);
        emit();
        return { kind: "waiting", problem: e.problem ?? "failed" };
      }
    });
  }

  /** Forgets a channel on this device, the record first. */
  async function forget(id: string, record: "own" | "follow"): Promise<void> {
    await storage.delete(`${record}/${id}`);
    await storage.deletePages(id);
    await mirror.close(id);
    entries.delete(id);
  }

  async function removeOwn(id: string): Promise<{ problem?: ChannelProblem }> {
    const e = entries.get(id);
    if (e?.own === undefined) return {};
    try {
      const state = await ownedNow(id);
      const url = e.own.record?.beacon ?? (await ports.ownBeacon());
      if (url === undefined) throw new ChannelError("no_beacon");
      await saveOwn(e, { ...(e.own.record ?? { sent: true }), beacon: url, deleting: true });
      emit();
      const r = await (await ports.beacon(url)).remove(fromHex(id), fromHex(state.publishCap));
      if (!r.ok && !(r.failure.kind === "home" && r.failure.name === "revoked")) throw failureError(r.failure);
      await ports.core({ kind: "delete", channel: id });
      await forget(id, "own");
      emit();
      return {};
    } catch (error) {
      setProblem(e, error, e.own.record?.beacon);
      emit();
      return { problem: e.problem ?? "failed" };
    }
  }

  // ------------------------------------------------------------------------------------------ follower
  async function saveFollow(e: Entry, follow: Follow): Promise<void> {
    await storage.put(`follow/${e.id}`, follow);
    e.follow = follow;
  }

  async function takeView(e: Entry, follow: Follow, loaded: Loaded): Promise<void> {
    const { posts, name, description, discussion } = loaded.view;
    const last = lastShown(posts);
    e.posts = posts;
    await saveFollow(e, withLast({ ...follow, name, description, discussion: discussion ?? undefined, total: posts.length, unread: unreadAfter(posts, follow.read) }, last));
  }

  /** `opened`: the person opened the channel, so the 15 minutes do not apply. A hold always does. */
  async function refresh(id: string, opened: boolean): Promise<void> {
    const e = entries.get(id);
    let follow = e?.follow;
    if (e === undefined || follow === undefined) return;
    const since = now() - follow.checkedAt;
    if (!opened && since >= 0 && since < CHANNEL_REFRESH_MS) return;
    try {
      checkHeld("read", follow.beacon, id);
      follow = { ...follow, checkedAt: now() };
      await saveFollow(e, follow); // before asking, so a stop part way does not ask again at once
      await takeView(e, follow, await mirror.load({ id, pin: follow.pin, client: await ports.beacon(follow.beacon), storage }));
      clearProblem(e);
    } catch (error) {
      const gone = error instanceof ChannelError && error.problem === "not_found" ? new ChannelError("deleted") : error;
      await backOff(gone, "read", follow.beacon, id);
      setProblem(e, gone, follow.beacon);
    }
    emit();
  }

  async function refreshDue(): Promise<void> {
    await init();
    for (const e of [...entries.values()]) if (e.follow !== undefined) await locked(e.id, () => refresh(e.id, false));
  }

  async function canCreate(): Promise<ChannelProblem | undefined> {
    const url = await ports.ownBeacon();
    if (url === undefined) return "no_beacon";
    const answer = await (await ports.beacon(url)).supported();
    return answer === "yes" ? undefined : answer === "no" ? "beacon_old" : "offline";
  }

  const address = (link: string) => parseChannelLink(link, ports.allowLoopbackHttp === true ? { allowLoopbackHttp: true } : {});

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    async resume() {
      await init();
      for (const e of [...entries.values()]) {
        if (e.own?.record === undefined) continue; // followed, or restored: nothing is asked until it is due or opened
        await locked(e.id, async () => {
          const own = e.own;
          if (own?.record === undefined) return;
          if (own.record.deleting === true) { await removeOwn(e.id); return; }
          const control = await tail(e.id, "control");
          if (own.state.pending !== null || control?.entries[control.entries.length - 1] !== own.state.control[own.state.control.length - 1]) await sendOwn(e.id);
          emit();
        });
      }
      await refreshDue();
    },

    refreshDue,

    canCreate,

    async create(name, description) {
      await init();
      const problem = await canCreate();
      if (problem !== undefined) return { problem };
      return locked("create", async () => {
        if ([...entries.values()].filter((e) => e.own !== undefined).length >= MAX_OWNED) return { problem: "limit" as const };
        const beacon = (await ports.ownBeacon()) as string;
        await storage.put("creating", { beacon });
        const made = await ports.core({ kind: "create", name: name.trim(), description: description.trim() });
        if ("refused" in made) {
          await storage.delete("creating");
          return { problem: made.refused === "malformed" ? "invalid" as const : made.refused === "too_long" ? "too_long" as const : "failed" as const };
        }
        const id = made.channel;
        const record: Own = { beacon, sent: false };
        const e: Entry = { id, own: { record, state: made }, posts: [] };
        await saveOwn(e, record);
        await storage.delete("creating");
        entries.set(id, e);
        return locked(id, async () => {
          await sendOwn(id);
          emit();
          return { id };
        });
      });
    },

    post: (id, text) => write(id, () => ports.core({ kind: "post", channel: id, text })),
    edit: (id, postId, text) => write(id, () => ports.core({ kind: "edit", channel: id, postId, text })),
    retract: (id, postId) => write(id, () => ports.core({ kind: "retract", channel: id, postId })),
    setDiscussion: (id, group) => write(id, () => ports.core({ kind: "discuss", channel: id, discussion: group })),

    async remove(id) {
      await init();
      return locked(id, () => removeOwn(id));
    },

    async preview(link): Promise<Preview> {
      await init();
      const at = address(link);
      if (at === null) return { problem: "invalid" };
      return locked(at.id, async (): Promise<Preview> => {
        const known = entries.get(at.id);
        if (known !== undefined) return { channel: channelOf(known), followed: known.follow !== undefined };
        try {
          checkHeld("read", at.beacon, at.id);
          const { view } = await mirror.load({ id: at.id, pin: at.pin, client: await ports.beacon(at.beacon) });
          await mirror.close(at.id);
          const follow: Follow = { pin: at.pin, beacon: at.beacon, name: view.name, description: view.description, discussion: view.discussion ?? undefined, read: view.posts.length, checkedAt: now() };
          return { channel: channelOf({ id: at.id, follow, posts: view.posts }), followed: false };
        } catch (error) {
          await backOff(error, "read", at.beacon, at.id);
          return { problem: problemFrom(error), retryAtMs: heldUntil("read", at.beacon, at.id) };
        }
      });
    },

    async follow(link) {
      await init();
      const at = address(link);
      if (at === null) return { problem: "invalid" };
      return locked(at.id, async () => {
        if (entries.has(at.id)) return {};
        if ([...entries.values()].filter((e) => e.follow !== undefined).length >= MAX_FOLLOWED) return { problem: "limit" as const };
        try {
          checkHeld("read", at.beacon, at.id);
          const loaded = await mirror.load({ id: at.id, pin: at.pin, client: await ports.beacon(at.beacon), storage });
          const e: Entry = { id: at.id, posts: [] };
          // What is there when following counts as read.
          await takeView(e, { pin: at.pin, beacon: at.beacon, name: "", description: "", read: loaded.view.posts.length, checkedAt: now() }, loaded);
          entries.set(at.id, e);
          emit();
          return {};
        } catch (error) {
          await storage.deletePages(at.id);
          await backOff(error, "read", at.beacon, at.id);
          return { problem: problemFrom(error) };
        }
      });
    },

    async unfollow(id) {
      await init();
      await locked(id, async () => {
        if (entries.get(id)?.follow === undefined) return;
        await forget(id, "follow");
        emit();
      });
    },

    async open(id) {
      await init();
      await locked(id, async () => {
        const e = entries.get(id);
        if (e === undefined) return;
        if (e.own !== undefined) {
          await showOwn(e).catch(() => undefined);
          emit();
          if (e.own.record?.deleting !== true) await sendOwn(id);
          if (e.problem === undefined) await showOwn(e).catch((error: unknown) => { setProblem(e, error, e.own?.record?.beacon); });
        } else if (e.follow !== undefined) {
          if (e.posts.length === 0) {
            try { e.posts = (await mirror.load({ id, pin: e.follow.pin, storage })).view.posts; emit(); } catch { /* nothing kept that verifies: the Beacon is asked */ }
          }
          await refresh(id, true);
        }
        emit();
      });
    },

    async markRead(id) {
      await init();
      await locked(id, async () => {
        const e = entries.get(id);
        if (e?.follow === undefined) return;
        const read = e.posts.length > 0 ? e.posts.length : (e.follow.total ?? e.follow.read);
        if (read === e.follow.read && (e.follow.unread ?? 0) === 0) return;
        await saveFollow(e, { ...e.follow, read, unread: 0 });
        emit();
      });
    },
  };
}
