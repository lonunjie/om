// SPDX-License-Identifier: MPL-2.0
// Channels in the app, without screens (ADR-0365), between Core (`channel_do`), the Beacon client and the screens.
// Owner side: Core signs, the commit is stored, then the exact bytes are uploaded, then Core is told. Everything owed is worked out again
// from stored state, so a crash or a lost network at any step is resumed by doing it again. Follower side: nothing is asked of a Beacon
// before the person opens a link, then a followed channel is asked when opened and otherwise at most every 15 minutes.
// Posters (ADR-0444): their logs are read from their own Beacons, never for a preview. A poster reads the channel and their own log
// afresh before each post, signs, then uploads to their own Beacon.
import { PUBLICATION_PAGE_MAX_BYTES, WATCH_LIMITS, decodePublicationPage, type Watch } from "@om/home-wire";
import type { PublicationClient } from "@om/provider-http";
import { fromHex, toHex, type ChannelPhoto, type ChannelPost as CorePost, type ChannelReplies, type ChannelView, type OwnedChannel, type PostingChannel } from "@om/core-wasm";
import type { PublicPhoto } from "@om/ui";
import type { EncryptedKv } from "@om/platform-api";
import { checkProviderUrl } from "@om/provider-http";
import { parseChannelLink, parsePosterLink, webChannelLink, publicName, webPosterLink } from "./link";
import { ChannelError, accepted, createMirror, failureError, publicationEtag, refusalProblem, type ChannelCore, type Loaded, type Source } from "./mirror";
import { DEFAULT_CHANNEL_PREFS, type ChannelPrefs } from "./prefs";
import { createChannelStorage, type FollowRecord, type OwnRecord } from "./storage";
import type { Asked, Channel, ChannelPost, ChannelProblem, ChannelStore, ChannelsSnapshot, PhotoRead, Preview, SendResult, WatchState } from "./types";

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
  /** The blanket choices (ADR-0365 amendment); each channel may override them. */
  readonly prefs?: () => ChannelPrefs;
  /** The name the person chose for themselves, shown to an owner only where they allow it. */
  readonly myName?: () => string | undefined;
  /** Closed-app alerts: whether they can reach this device, and the pages to watch. `set` answers whether it was taken. */
  readonly watch?: { state(): Promise<WatchState>; set(watches: readonly Watch[]): Promise<boolean> };
}

/** A follower's entry is renewed this often; the Beacon forgets one after 45 days. */
const FOLLOWER_RENEW_MS = 7 * 24 * 3600 * 1000;
/** One that could not be kept, or could not yet carry the name, is tried again after a day. */
const FOLLOWER_RETRY_MS = 24 * 3600 * 1000;

type Stored<T> = T & { readonly total?: number; readonly unread?: number; readonly last?: CorePost };
type Follow = Stored<FollowRecord>;
type Own = Stored<OwnRecord>;

interface Entry {
  readonly id: string;
  own?: { record: Own | undefined; state: OwnedChannel } | undefined;
  follow?: Follow | undefined;
  /** This device's posting key for a followed channel. */
  posting?: PostingChannel | undefined;
  posts: readonly CorePost[];
  writers?: ChannelView["writers"] | undefined;
  problem?: ChannelProblem | undefined;
  retryAtMs?: number | undefined;
}

/** A photo's ciphertext is cut into entries this size, one to a page (ADR-0452). */
const PHOTO_CHUNK_BYTES = 60_000;
/** Enough pages for the largest photo Core allows; more is not read. */
const PHOTO_MAX_PAGES = 19;
/** AES-GCM-SIV tag. */
const PHOTO_TAG_BYTES = 16;

/** Where this device may write for a channel. */
interface Target {
  readonly url: string;
  readonly cap: string;
}

/** The Beacon's last page is not the one the upload was built on: read the logs again. */
class Stale extends Error {}

const problemFrom = (e: unknown): ChannelProblem => (e instanceof ChannelError ? e.problem : "failed");
const lastShown = (posts: readonly CorePost[]): CorePost | undefined => [...posts].reverse().find((p) => !p.retracted);

/** The posts as the screens show them: which are this device's and, for the owner, which poster wrote one. */
function shownPosts(e: Entry, posts: readonly CorePost[]): ChannelPost[] {
  const where = new Map((e.writers ?? []).map((w) => [w.keyRef, w.location]));
  const labels = new Map((e.own?.state.posters ?? []).flatMap((p) => (p.label === "" ? [] : [[p.location, p.label] as const])));
  return posts.map((p) => {
    const location = p.writer ? (where.get(p.writer) ?? undefined) : undefined;
    const mine = e.own !== undefined ? !p.writer : location !== undefined && location === e.posting?.ownBeacon;
    const by = (e.own !== undefined && location !== undefined ? labels.get(location) : undefined) ?? p.name ?? undefined;
    return { ...p, mine, ...(by === undefined ? {} : { by }) };
  });
}
const unreadAfter = (e: Entry, posts: readonly CorePost[], read: number): number => shownPosts(e, posts).slice(read).filter((p) => !p.retracted && !p.mine).length;
/** Posters' posts in the owner's own channel. Counted, not placed: one collected late can sort before what was already read. */
const posters = (posts: readonly CorePost[]): readonly CorePost[] => posts.filter((p) => !!p.writer);
const unreadOwn = (posts: readonly CorePost[], seen: number): number => {
  const theirs = posters(posts);
  return Math.max(0, Math.min(theirs.filter((p) => !p.retracted).length, theirs.length - seen));
};

export function createChannelStore(ports: ChannelPorts): ChannelStore {
  const storage = createChannelStorage(ports.kv);
  const mirror = createMirror(ports.core);
  const now = ports.now ?? (() => Date.now());
  const prefs = ports.prefs ?? (() => DEFAULT_CHANNEL_PREFS);
  /** The watch list the Beacon last took. */
  let watching: string | undefined;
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
    const posts = shownPosts(e, e.posts);
    const last = loaded ? lastShown(e.posts) : record?.last;
    const services = new Set((e.writers ?? []).flatMap((w) => (w.location === null || w.location === e.posting?.ownBeacon ? [] : [w.location])));
    const posting = own !== undefined || e.posting === undefined ? undefined : (e.posting.status ?? e.follow?.posting ?? "waiting");
    return {
      id: e.id,
      own: own !== undefined,
      name: own?.state.name ?? e.follow?.name ?? "",
      description: own?.state.description ?? e.follow?.description ?? "",
      ...(discussion === undefined ? {} : { discussion }),
      link: beacon === "" ? "" : webChannelLink({ id: e.id, pin, beacon }, ports.origin),
      posts,
      unread: own !== undefined ? (loaded ? unreadOwn(e.posts, own.record?.seen ?? 0) : (own.record?.unread ?? 0)) : loaded ? unreadAfter(e, e.posts, read) : (e.follow?.unread ?? 0),
      readCount: read,
      lastPost: last === undefined ? undefined : shownPosts(e, [last])[0],
      problem: e.problem,
      retryAtMs: e.retryAtMs,
      waiting: (own !== undefined && own.state.pending !== null) || (e.posting?.pending ?? null) !== null,
      deleting: own?.record?.deleting === true,
      ...(own === undefined ? {} : { posters: own.state.posters.map((p) => ({ keyRef: p.keyRef, label: p.label, beacon: p.location ?? "", ...(p.name ? { name: p.name } : {}) })) }),
      ...(posting === undefined ? {} : { posting }),
      ...(services.size === 0 ? {} : { posterServices: services.size }),
      alerts: record?.alerts,
      showName: own === undefined ? e.follow?.showName : undefined,
      followers: own?.record?.followers,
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
    const { channels, writing } = accepted<{ readonly channels: readonly OwnedChannel[]; readonly writing: readonly PostingChannel[] }>(await ports.core({ kind: "list" }));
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
    for (const posting of writing) {
      const e = entries.get(posting.channel);
      if (e !== undefined) e.posting = posting;
      // A posting key and no record of the channel: restored from a backup, unless it was unfollowed here.
      else if ((await storage.get(`left/${posting.channel}`)) === undefined) {
        const follow: Follow = { pin: posting.pin, beacon: posting.channelBeacon, name: "", description: "", read: 0, checkedAt: 0 };
        await storage.put(`follow/${posting.channel}`, follow);
        entries.set(posting.channel, { id: posting.channel, follow, posting, posts: [] });
      }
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

  // ------------------------------------------------------------------------------------------ posters' Beacons
  const urlOptions = ports.allowLoopbackHttp === true ? { allowLoopbackHttp: true } : {};
  /** How the mirror reaches the posters of one channel. A held or unusable address is not asked. */
  const others = (id: string): Pick<Source, "peer" | "peerFailed"> => ({
    async peer(location) {
      const url = checkProviderUrl(location, urlOptions);
      return !url.ok || heldUntil("read", url.config.baseUrl, id) !== undefined ? undefined : ports.beacon(url.config.baseUrl);
    },
    async peerFailed(location, error) {
      const url = checkProviderUrl(location, urlOptions);
      if (url.ok) await backOff(error, "read", url.config.baseUrl, id);
    },
  });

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
  function withLast<T extends Stored<object>>(record: T, last: CorePost | undefined): T {
    const next: Stored<object> = { ...record };
    delete (next as { last?: CorePost }).last;
    return { ...next, ...(last === undefined ? {} : { last }) } as T;
  }

  function seen(e: Entry, view: ChannelView): void {
    e.posts = view.posts;
    e.writers = view.writers;
  }

  async function showPosts(e: Entry, view: ChannelView): Promise<void> {
    seen(e, view);
    const { posts } = view;
    const record = e.own?.record;
    const last = lastShown(posts);
    if (record === undefined) return;
    const unread = unreadOwn(posts, record.seen ?? 0);
    if (record.total === posts.length && (record.unread ?? 0) === unread && JSON.stringify(record.last) === JSON.stringify(last)) return;
    await saveOwn(e, withLast({ ...record, total: posts.length, unread }, last));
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
    // These ops answer with the owner's state for an owned channel.
    state = accepted<OwnedChannel>((await ports.core({ kind: "uploaded", channel: e.id })) as OwnedChannel | { refused: string });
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
      took(e, accepted<OwnedChannel>((await ports.core({ kind: "sync", channel: e.id, control: loaded.control })) as OwnedChannel | { refused: string }));
      unsynced.delete(e.id);
    } catch (error) {
      unsynced.add(e.id);
      throw error;
    }
    const next: Own = { ...(e.own?.record ?? {}), beacon: url, sent: true };
    await saveOwn(e, next);
    await showPosts(e, loaded.view);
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

  /** The owner's channel read afresh, posters' logs included. */
  async function loadOwn(e: Entry, url: string): Promise<void> {
    const state = await ownedNow(e.id);
    checkHeld("read", url, e.id);
    await mirror.close(e.id);
    const loaded = await mirror.load({ id: e.id, pin: state.pin, client: await ports.beacon(url), storage, publicKey: state.publicKey, ...others(e.id) });
    await showPosts(e, loaded.view);
  }

  /** About how many follow, and the names of those who show one. A Beacon that cannot say leaves what was known. */
  async function readFollowers(e: Entry, url: string): Promise<void> {
    const state = await ownedNow(e.id);
    const r = await (await ports.beacon(url)).followers(fromHex(e.id), fromHex(state.publishCap));
    if (!r.ok) return;
    let names: readonly string[] = [];
    if (r.value.named.length > 0) {
      const read = await ports.core({ kind: "follower_names", channel: e.id, named: r.value.named.map((n) => [toHex(n.follower), toHex(n.sealed)] as const) });
      if (!("refused" in read)) names = read.names.filter((n): n is string => n !== null);
    }
    const record = e.own?.record;
    if (record !== undefined) await saveOwn(e, { ...record, followers: { count: r.value.count, names } });
  }

  /** Collects posters' posts and followers for the owner, when opened and otherwise at most every 15 minutes. */
  async function refreshOwn(id: string, opened: boolean): Promise<void> {
    const e = entries.get(id);
    const record = e?.own?.record;
    if (e?.own === undefined || record === undefined || record.deleting === true) return;
    const since = now() - (record.checkedAt ?? 0);
    if (!opened && since >= 0 && since < CHANNEL_REFRESH_MS) return;
    try {
      await saveOwn(e, { ...record, checkedAt: now() });
      if (e.own.state.posters.length > 0 || (e.writers?.length ?? 0) > 0) {
        await loadOwn(e, record.beacon);
        await showOwn(e); // with the post still waiting
      }
      if (record.sent) await readFollowers(e, record.beacon);
    } catch (error) {
      await backOff(error, "read", record.beacon, id);
      setProblem(e, error, record.beacon);
    }
    emit();
  }

  /** The owner's own view: what is kept, else what Core holds; with the post still waiting. */
  async function showOwn(e: Entry): Promise<void> {
    const state = await ownedNow(e.id);
    took(e, state);
    if (!mirror.isOpen(e.id)) {
      try {
        seen(e, (await mirror.load({ id: e.id, pin: state.pin, storage, publicKey: state.publicKey })).view);
      } catch { /* not all of it is kept yet: the view below starts from the control log */ }
    }
    // A waiting event belongs to the current key; one made before a restore may not, and is left to the read-back.
    if (!state.keyLost) await showPosts(e, await mirror.show(state, state.pending));
  }

  async function sendOwn(id: string): Promise<void> {
    const e = entries.get(id);
    if (e?.own === undefined) return;
    try {
      const record = await flush(e);
      // A channel made before followers could show names: the key is published once.
      const state = await ownedNow(id);
      if (state.followerKey === false) {
        took(e, accepted<OwnedChannel>(await ports.core({ kind: "publish_follower_key", channel: id })));
        await publish(e, record);
      }
      clearProblem(e);
    } catch (error) {
      setProblem(e, error instanceof Stale ? new ChannelError("failed") : error, e.own.record?.beacon);
    }
  }

  /** `reading`: the change depends on what posters have written, so their logs are asked for first. */
  async function write(id: string, sign: (state: OwnedChannel, at: Target) => Promise<object>, reading = false): Promise<SendResult> {
    await init();
    return locked(id, async (): Promise<SendResult> => {
      const e = entries.get(id);
      if (e?.own === undefined) return { kind: "refused", problem: "failed" };
      let record: Own;
      try {
        record = await flush(e);
        if (reading) await loadOwn(e, record.beacon);
        await showOwn(e);
        let state = await ownedNow(id);
        // A full or lost key: the next one is appointed without bothering anyone; its control state goes up before the event.
        const rotate = async (): Promise<void> => { state = took(e, accepted<OwnedChannel>(await ports.core({ kind: "rotate", channel: id }))); };
        if (state.keyLost || state.needsRotation) await rotate();
        const at = (): Target => ({ url: record.beacon, cap: state.publishCap });
        let reply = await sign(state, at());
        if ("refused" in reply && reply.refused === "rotation_needed") {
          await rotate();
          reply = await sign(state, at());
        }
        state = took(e, accepted<OwnedChannel>(reply as OwnedChannel | { refused: string }));
        await showPosts(e, await mirror.show(state, state.pending));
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

  // ------------------------------------------------------------------------------------------ poster
  function tookPosting(e: Entry, state: PostingChannel): PostingChannel {
    e.posting = state;
    return state;
  }

  /** The channel and this device's own log, read afresh: a number the log already uses is never signed again. */
  async function readPosting(e: Entry & { follow: Follow; posting: PostingChannel }): Promise<PostingChannel> {
    const follow = e.follow;
    const mine = e.posting;
    checkHeld("read", follow.beacon, e.id);
    await mirror.close(e.id);
    let loaded: Loaded;
    try {
      loaded = await mirror.load({ id: e.id, pin: follow.pin, client: await ports.beacon(follow.beacon), storage, publicKey: mine.publicKey, ownLog: true, probe: true, ...others(e.id) });
    } catch (error) {
      const gone = error instanceof ChannelError && error.problem === "not_found" ? new ChannelError("deleted") : error;
      await backOff(gone, "read", follow.beacon, e.id);
      throw gone;
    }
    await takeView(e, follow, loaded);
    const state = tookPosting(e, accepted<PostingChannel>(await ports.core({ kind: "sync", channel: e.id, control: loaded.control }) as PostingChannel | { refused: string }));
    if (e.follow.posting !== state.status) await saveFollow(e, { ...e.follow, posting: state.status ?? undefined });
    // Removed: what was signed and not yet uploaded would never be shown.
    if (state.status === "removed" && state.pending !== null) return tookPosting(e, accepted<PostingChannel>(await ports.core({ kind: "uploaded", channel: e.id }) as PostingChannel | { refused: string }));
    return state;
  }

  /** Sends what is signed to this device's own Beacon. */
  async function publishPosting(e: Entry, state: PostingChannel): Promise<PostingChannel> {
    if (state.pending === null) return state;
    const after = await tail(e.id, state.keyRef);
    if (after?.entries[after.entries.length - 1] !== state.pending) {
      try {
        await upload(e, state.ownBeacon, state.publishCap, state.keyRef, after === undefined ? [state.publicKey, state.pending] : [state.pending], after);
      } catch (error) {
        // This person's other device took the posts off the Beacon.
        if (error instanceof ChannelError && error.problem === "deleted") throw new ChannelError("stopped");
        // Refused for space before anything of this log is there: the Beacon keeps as many channels as it can.
        throw after === undefined && error instanceof ChannelError && error.problem === "full" ? new ChannelError("limit") : error;
      }
    }
    return tookPosting(e, accepted<PostingChannel>(await ports.core({ kind: "uploaded", channel: e.id }) as PostingChannel | { refused: string }));
  }

  const isPosting = (e: Entry | undefined): e is Entry & { follow: Follow; posting: PostingChannel } => e?.follow !== undefined && e.posting !== undefined;

  /** Adds one of this device's events to the open channel, read before it was uploaded or still waiting to be. */
  async function showSigned(e: Entry & { follow: Follow; posting: PostingChannel }, event: string | null): Promise<void> {
    if (event === null) return;
    await takeView(e, e.follow, { view: await mirror.add(e.id, e.posting.publicKey, event), control: [] });
  }

  async function writePosting(id: string, sign: (at: Target) => Promise<object>): Promise<SendResult> {
    return locked(id, async (): Promise<SendResult> => {
      const e = entries.get(id);
      if (!isPosting(e)) return { kind: "refused", problem: "not_listed" };
      let state: PostingChannel;
      try {
        state = await readPosting(e);
        if (state.status !== "listed" && state.status !== "full") throw new ChannelError("not_listed");
        // Something signed earlier goes first.
        const owed = state.pending;
        state = await publishPosting(e, state);
        await showSigned(e, owed);
        const reply = (await sign({ url: state.ownBeacon, cap: state.publishCap })) as PostingChannel | { refused: string };
        if ("refused" in reply) throw new ChannelError(reply.refused === "rotation_needed" ? "full" : reply.refused === "refused" ? "not_listed" : refusalProblem(reply.refused));
        state = tookPosting(e, { ...reply, status: state.status });
        await showSigned(e, state.pending);
      } catch (error) {
        const problem = error instanceof Stale ? "failed" : problemFrom(error);
        setProblem(e, new ChannelError(problem), e.posting.ownBeacon);
        emit();
        return { kind: "refused", problem };
      }
      try {
        await publishPosting(e, state);
        clearProblem(e);
        emit();
        return { kind: "sent" };
      } catch (error) {
        setProblem(e, error instanceof Stale ? new ChannelError("failed") : error, state.ownBeacon);
        emit();
        return { kind: "waiting", problem: e.problem ?? "failed" };
      }
    });
  }

  async function sendPosting(id: string): Promise<void> {
    const e = entries.get(id);
    if (!isPosting(e) || e.posting.pending === null) return;
    try {
      const state = await readPosting(e);
      await publishPosting(e, state);
      await showSigned(e, state.pending);
      clearProblem(e);
    } catch (error) {
      setProblem(e, error instanceof Stale ? new ChannelError("failed") : error, e.posting.ownBeacon);
    }
    emit();
  }

  /** A post, edit or retraction goes through the owner's key or, in someone else's channel, this device's posting key. */
  async function change(id: string, op: (at: Target) => Promise<object>): Promise<SendResult> {
    await init();
    return entries.get(id)?.own === undefined ? writePosting(id, op) : write(id, (_, at) => op(at));
  }

  // ------------------------------------------------------------------------------------------ photos (ADR-0452)
  /** Encrypts a photo and puts it on a Beacon, before the post that names it is signed. */
  async function storePhoto(id: string, at: Target, photo: PublicPhoto): Promise<ChannelPhoto> {
    const seed = toHex(crypto.getRandomValues(new Uint8Array(64)));
    const sealed = accepted<ChannelReplies["seal_photo"]>(await ports.core({ kind: "seal_photo", seed, data: toHex(photo.bytes), mediaType: photo.mediaType, width: photo.width, height: photo.height }));
    const data = fromHex(sealed.data);
    const chunks: Uint8Array[] = [];
    for (let from = 0; from < data.length; from += PHOTO_CHUNK_BYTES) chunks.push(data.subarray(from, from + PHOTO_CHUNK_BYTES));
    checkHeld("write", at.url, id);
    const r = await (await ports.beacon(at.url)).append(fromHex(id), fromHex(at.cap), fromHex(sealed.photo.log), chunks);
    if (!r.ok) {
      const error = failureError(r.failure);
      await backOff(error, "write", at.url, id);
      await unstore(id, sealed.photo.log, at); // what did get there
      throw error;
    }
    return sealed.photo;
  }

  /** Removes a photo's file from this device's side of the channel; kept to try again when the Beacon does not answer. */
  async function unstore(id: string, log: string, at: Target): Promise<void> {
    const key = `unstore/${id}/${log}`;
    await storage.put(key, true);
    try {
      const r = await (await ports.beacon(at.url)).removeLog(fromHex(id), fromHex(at.cap), fromHex(log));
      // `not_found`: a Beacon from before photos could be removed, or nothing left of the channel there. `unauthorized`: another
      // of a poster's devices stored the file, and only it may remove it.
      if (r.ok || (r.failure.kind === "home" && ["not_found", "revoked", "unauthorized"].includes(r.failure.name))) await storage.delete(key);
    } catch { /* tried again when the app opens */ }
  }

  /** Where this device writes for a channel: its own Beacon, as owner or as poster. */
  function writeTarget(e: Entry): Target | undefined {
    if (e.own !== undefined) return e.own.record === undefined ? undefined : { url: e.own.record.beacon, cap: e.own.state.publishCap };
    return e.posting === undefined ? undefined : { url: e.posting.ownBeacon, cap: e.posting.publishCap };
  }

  async function unstoreOwed(): Promise<void> {
    for (const key of await storage.keys("unstore/")) {
      const [id = "", log = ""] = key.split("/");
      const e = entries.get(id);
      const at = e === undefined ? undefined : writeTarget(e);
      if (at === undefined) await storage.delete(`unstore/${key}`);
      else await unstore(id, log, at);
    }
  }

  async function post(id: string, text: string, photo?: PublicPhoto): Promise<SendResult> {
    if (photo === undefined) return change(id, () => ports.core({ kind: "post", channel: id, text }));
    let stored: { readonly photo: ChannelPhoto; readonly at: Target } | undefined;
    const result = await change(id, async (at) => {
      stored ??= { photo: await storePhoto(id, at, photo), at };
      return ports.core({ kind: "post", channel: id, text, photos: [stored.photo.ref] });
    });
    // Nothing was signed, so nothing names the file.
    if (result.kind === "refused" && stored !== undefined) await unstore(id, stored.photo.log, stored.at);
    return result;
  }

  async function retract(id: string, postId: string): Promise<SendResult> {
    await init();
    const e = entries.get(id);
    const old = e?.posts.find((p) => p.postId === postId);
    const result = await change(id, () => ports.core({ kind: "retract", channel: id, postId }));
    // Only the file on this device's Beacon can be removed: the owner cannot remove a poster's from theirs.
    if (e !== undefined && result.kind !== "refused" && old?.photos !== undefined && (e.own === undefined || old.writer === null)) {
      const at = writeTarget(e);
      if (at !== undefined) for (const p of old.photos) await unstore(id, p.log, at);
    }
    return result;
  }

  /** The Beacon a post came from. */
  function postBeacon(e: Entry, post: CorePost): string | undefined {
    if (post.writer === null) return e.own !== undefined ? e.own.record?.beacon : e.follow?.beacon;
    const location = e.writers?.find((w) => w.keyRef === post.writer)?.location;
    if (location === undefined || location === null) return undefined;
    const checked = checkProviderUrl(location, urlOptions);
    return checked.ok ? checked.config.baseUrl : undefined;
  }

  async function readPhoto(id: string, postId: string, index: number): Promise<PhotoRead> {
    await init();
    const e = entries.get(id);
    const post = e?.posts.find((p) => p.postId === postId);
    const photo = post?.photos?.[index];
    if (e === undefined || post === undefined || photo === undefined) return { problem: "not_found" };
    const url = postBeacon(e, post);
    const parts: Uint8Array[] = [];
    let length = 0;
    try {
      for (let page = 0; page < PHOTO_MAX_PAGES && length < photo.size + PHOTO_TAG_BYTES; page++) {
        let bytes = await storage.page(id, photo.log, page);
        if (bytes === undefined) {
          if (url === undefined) return { problem: "not_found" };
          checkHeld("read", url, id);
          const r = await (await ports.beacon(url)).readPage(fromHex(id), fromHex(photo.log), page);
          if (!r.ok) {
            const error = failureError(r.failure);
            await backOff(error, "read", url, id);
            return { problem: error.problem };
          }
          if (r.value.kind !== "page") return { problem: "failed" };
          bytes = r.value.bytes;
          await storage.putPage(id, photo.log, page, bytes);
        }
        for (const part of decodePublicationPage(bytes)) {
          parts.push(part);
          length += part.length;
        }
      }
      const data = new Uint8Array(length);
      parts.reduce((at, part) => { data.set(part, at); return at + part.length; }, 0);
      const opened = await ports.core({ kind: "open_photo", photo: photo.ref, data: toHex(data) });
      if ("refused" in opened) {
        for (let page = 0; page < PHOTO_MAX_PAGES; page++) await storage.deletePage(id, photo.log, page);
        return { problem: "link_mismatch" };
      }
      return { bytes: fromHex(opened.data), mediaType: photo.mediaType };
    } catch (error) {
      return { problem: problemFrom(error) };
    }
  }

  async function requestPost(id: string, name?: string): Promise<Asked> {
    await init();
    return locked(id, async (): Promise<Asked> => {
      const e = entries.get(id);
      const follow = e?.follow;
      if (e === undefined || follow === undefined) return { problem: "failed" };
      try {
        // Written as the owner's side will read it from the link, so the two compare equal.
        const mine = e.posting?.ownBeacon ?? (await ports.ownBeacon());
        if (mine === undefined) return { problem: "no_beacon" };
        const checked = checkProviderUrl(mine, urlOptions);
        const own = checked.ok ? checked.config.baseUrl : mine;
        if ((await storage.get<string>(`stopped/${id}`)) === own) return { problem: "stopped" };
        if (e.posting === undefined) {
          const answer = await (await ports.beacon(own)).supported();
          if (answer !== "yes") return { problem: answer === "no" ? "beacon_old" : "offline" };
        }
        checkHeld("read", follow.beacon, id);
        await mirror.close(id);
        await takeView(e, follow, await mirror.load({ id, pin: follow.pin, client: await ports.beacon(follow.beacon), storage, ...others(id) }));
        let state = accepted<PostingChannel>(await ports.core({ kind: "join", channel: id, channelBeacon: follow.beacon, ownBeacon: own }));
        // Removed or used up: a new key to ask with.
        if (state.status === "removed" || state.status === "full") {
          accepted<PostingChannel>(await ports.core({ kind: "renew", channel: id }));
          state = accepted<PostingChannel>(await ports.core({ kind: "posting", channel: id }));
        }
        tookPosting(e, state);
        if (e.follow !== undefined) await saveFollow(e, { ...e.follow, posting: state.status ?? undefined });
        emit();
        const shown = name === undefined ? undefined : publicName(name.trim());
        return { link: webPosterLink({ id, keyRef: state.keyRef, beacon: state.ownBeacon, ...(shown === undefined ? {} : { name: shown }) }, ports.origin) };
      } catch (error) {
        setProblem(e, error, follow.beacon);
        emit();
        return { problem: problemFrom(error) };
      }
    });
  }

  /**
   * A poster takes their log off their own Beacon (ADR-0444). The Beacon keeps a mark that it was removed, so this channel
   * cannot be posted to from that Beacon again.
   */
  async function stopServing(id: string): Promise<{ problem?: ChannelProblem }> {
    await init();
    return locked(id, async () => {
      const e = entries.get(id);
      if (!isPosting(e)) return { problem: "failed" as const };
      const { ownBeacon, publishCap, keyRef } = e.posting;
      try {
        checkHeld("write", ownBeacon, id);
        const r = await (await ports.beacon(ownBeacon)).remove(fromHex(id), fromHex(publishCap));
        if (!r.ok && !(r.failure.kind === "home" && r.failure.name === "revoked")) {
          const error = failureError(r.failure);
          await backOff(error, "write", ownBeacon, id);
          throw error;
        }
        await storage.put(`stopped/${id}`, ownBeacon);
        await ports.core({ kind: "delete", channel: id });
        // The copies kept here of this device's own logs, older keys included, or they would still be shown to it.
        const logs = new Set([keyRef, ...(e.writers ?? []).flatMap((w) => (w.location === ownBeacon ? [w.keyRef] : []))]);
        for (const log of logs) for (let n = await storage.lastPage(id, log); n >= 0; n--) await storage.deletePage(id, log, n);
        await mirror.close(id);
        (e as Entry).posting = undefined;
        const follow: Follow = { ...e.follow };
        delete (follow as { posting?: unknown }).posting;
        await saveFollow(e, { ...follow, checkedAt: 0 });
        await refresh(id, true);
        return {};
      } catch (error) {
        setProblem(e, error, ownBeacon);
        emit();
        return { problem: problemFrom(error) };
      }
    });
  }

  /** The owner adds or removes a poster. What posters wrote is read first: removing one records the last post seen. */
  async function changePosters(id: string, op: () => Promise<object>): Promise<{ problem?: ChannelProblem }> {
    const result = await write(id, async () => {
      const r = (await op()) as OwnedChannel | { refused: string };
      if ("refused" in r) throw new ChannelError(r.refused === "limit" ? "posters_full" : r.refused === "refused" || r.refused === "malformed" ? "cannot_add" : refusalProblem(r.refused));
      return r;
    }, true);
    if (result.kind !== "refused") return {};
    const e = entries.get(id);
    if (e !== undefined) { clearProblem(e); emit(); }
    return { problem: result.problem };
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

  /** Where new posts would appear: the control log, the owner's current key and each poster's on their own Beacon. */
  function logsOf(e: Entry, follow: Follow, view: ChannelView): readonly { readonly log: string; readonly base: string }[] {
    const writers = new Set(view.writers.map((w) => w.keyRef));
    const mine = [...view.segments].reverse().find((ref) => !writers.has(ref));
    return [
      { log: "control", base: follow.beacon },
      ...(mine === undefined ? [] : [{ log: mine, base: follow.beacon }]),
      ...view.writers.flatMap((w) => (w.current && w.location !== null && w.location !== e.posting?.ownBeacon ? [{ log: w.keyRef, base: w.location }] : [])),
    ];
  }

  const wantedName = (follow: Follow): string => ((follow.showName ?? prefs().showName) ? (publicName(ports.myName?.()?.trim() ?? "") ?? "") : "");

  /** Keeps this device counted among the channel's followers, with its name only if the person shows it. The channel is open. */
  async function keepFollower(e: Entry, client: Awaited<ReturnType<ChannelPorts["beacon"]>>): Promise<void> {
    const follow = e.follow;
    if (follow === undefined) return;
    const kept = follow.follower;
    const name = wantedName(follow);
    if (kept !== undefined && kept.name === name && now() - kept.at < FOLLOWER_RENEW_MS) return;
    // Made for this channel alone, so entries in two channels cannot be matched.
    const id = kept?.id ?? toHex(crypto.getRandomValues(new Uint8Array(32)));
    let sealed = "";
    if (name !== "") {
      const r = await ports.core({ kind: "seal_follower", channel: e.id, follower: id, name });
      if ("refused" in r) return;
      sealed = r.sealed ?? "";
    }
    const r = await client.follow(fromHex(e.id), fromHex(id), fromHex(sealed));
    const later = !r.ok || (name !== "" && sealed === "");
    // A failed change keeps the old name on record, so it is tried again rather than taken as done.
    await saveFollow(e, { ...(e.follow ?? follow), follower: { id, at: later ? now() - FOLLOWER_RENEW_MS + FOLLOWER_RETRY_MS : now(), name: r.ok ? name : (kept?.name ?? "") } });
  }

  // ------------------------------------------------------------------------------------------ alerts while closed
  async function watchList(): Promise<readonly Watch[]> {
    const { followAlerts, ownAlerts } = prefs();
    const out: Watch[] = [];
    const add = async (id: string, base: string, log: string): Promise<void> => {
      const page = Math.max(0, await storage.lastPage(id, log));
      const bytes = await storage.page(id, log, page);
      out.push({ base, publication: id, log, page, ...(bytes === undefined ? {} : { etag: await publicationEtag(bytes), ...(bytes.length > PUBLICATION_PAGE_MAX_BYTES / 2 ? { more: true } : {}) }) });
    };
    for (const e of [...entries.values()]) {
      const record = e.own?.record;
      if (e.own !== undefined) {
        if (record === undefined || record.deleting === true || !(record.alerts ?? ownAlerts)) continue;
        for (const p of e.own.state.posters) if (p.location !== null) await add(e.id, p.location, p.keyRef);
      } else if (e.follow !== undefined && (e.follow.alerts ?? followAlerts)) {
        for (const l of e.follow.logs ?? []) await add(e.id, l.base, l.log);
      }
    }
    return out.slice(0, WATCH_LIMITS.perDevice);
  }

  /** Tells the person's Beacon what to watch, when that changed. A failure is tried again at the next look. */
  async function syncWatches(): Promise<void> {
    const port = ports.watch;
    if (port === undefined) return;
    await locked("watch", async () => {
      try {
        const list = await watchList();
        const key = JSON.stringify(list);
        if (key !== watching && (await port.set(list))) watching = key;
      } catch { /* next time */ }
    });
  }

  async function takeView(e: Entry, follow: Follow, loaded: Loaded): Promise<void> {
    const { posts, name, description, discussion } = loaded.view;
    const last = lastShown(posts);
    seen(e, loaded.view);
    let posting = follow.posting;
    if (e.posting !== undefined) {
      // Core says where the key stands while the channel is open.
      const state = await ports.core({ kind: "posting", channel: e.id });
      if (!("refused" in state)) posting = tookPosting(e, state).status ?? posting;
    }
    await saveFollow(e, withLast({ ...follow, logs: logsOf(e, follow, loaded.view), name, description, discussion: discussion ?? undefined, total: posts.length, unread: unreadAfter(e, posts, follow.read), ...(posting === undefined ? {} : { posting }) }, last));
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
      const client = await ports.beacon(follow.beacon);
      await takeView(e, follow, await mirror.load({ id, pin: follow.pin, client, storage, publicKey: e.posting?.publicKey, ...others(id) }));
      await keepFollower(e, client);
      // A post still waiting stays on the page.
      if (isPosting(e)) await showSigned(e, e.posting.pending).catch(() => undefined);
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
    for (const e of [...entries.values()]) await locked(e.id, () => (e.follow !== undefined ? refresh(e.id, false) : refreshOwn(e.id, false)));
    await syncWatches();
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
        if ((e.posting?.pending ?? null) !== null) await locked(e.id, () => sendPosting(e.id));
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
      await unstoreOwed();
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

    post,
    photo: readPhoto,
    // An edit replaces the whole post body, so its photos are named again.
    edit: (id, postId, text) => change(id, () => {
      const photos = entries.get(id)?.posts.find((p) => p.postId === postId)?.photos?.map((p) => p.ref);
      return ports.core({ kind: "edit", channel: id, postId, text, ...(photos === undefined || photos.length === 0 ? {} : { photos }) });
    }),
    retract,
    requestPost,
    stopServing,
    async addPoster(link, label, showName) {
      await init();
      const asked = parsePosterLink(link, urlOptions);
      if (asked === null) return { problem: "invalid" };
      if (entries.get(asked.id)?.own === undefined) return { problem: "not_yours" };
      return changePosters(asked.id, () => ports.core({ kind: "add_poster", channel: asked.id, keyRef: asked.keyRef, location: asked.beacon, label: label.trim(), ...(showName && asked.name !== undefined ? { name: asked.name } : {}) }));
    },
    async removePoster(id, keyRef) {
      await init();
      return changePosters(id, () => ports.core({ kind: "remove_poster", channel: id, keyRef }));
    },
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
          return { channel: channelOf({ id: at.id, follow, posts: view.posts, writers: view.writers }), followed: false };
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
          const client = await ports.beacon(at.beacon);
          const loaded = await mirror.load({ id: at.id, pin: at.pin, client, storage, ...others(at.id) });
          // Followed again after posting here: the key is still this device's.
          const posting = await ports.core({ kind: "posting", channel: at.id });
          const e: Entry = { id: at.id, posts: [], ...("refused" in posting ? {} : { posting }) };
          await storage.delete(`left/${at.id}`);
          // What is there when following counts as read.
          await takeView(e, { pin: at.pin, beacon: at.beacon, name: "", description: "", read: loaded.view.posts.length, checkedAt: now() }, loaded);
          entries.set(at.id, e);
          // Counting is no part of following: a Beacon that cannot take the entry is asked again later.
          await keepFollower(e, client).catch(() => undefined);
          emit();
          void syncWatches();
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
        const e = entries.get(id);
        if (e?.follow === undefined) return;
        if (e.posting !== undefined) {
          if (e.problem === "deleted") {
            // The channel is gone: so is the reason to keep its log on this device's Beacon.
            const r = await (await ports.beacon(e.posting.ownBeacon)).remove(fromHex(id), fromHex(e.posting.publishCap)).catch(() => undefined);
            if (r?.ok === true) await ports.core({ kind: "delete", channel: id });
          }
          await storage.put(`left/${id}`, true);
        }
        const kept = e.follow.follower;
        // Best effort: an entry that stays lapses by itself.
        if (kept !== undefined) await ports.beacon(e.follow.beacon).then((c) => c.unfollow(fromHex(id), fromHex(kept.id))).catch(() => undefined);
        await forget(id, "follow");
        emit();
      });
      await syncWatches();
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
          if (e.problem === undefined) {
            await showOwn(e).catch((error: unknown) => { setProblem(e, error, e.own?.record?.beacon); });
            await refreshOwn(id, true);
          }
        } else if (e.follow !== undefined) {
          if (e.posts.length === 0) {
            try { seen(e, (await mirror.load({ id, pin: e.follow.pin, storage })).view); emit(); } catch { /* nothing kept that verifies: the Beacon is asked */ }
          }
          await refresh(id, true);
        }
        emit();
      });
      void syncWatches();
    },

    async setAlerts(id, on) {
      await init();
      await locked(id, async () => {
        const e = entries.get(id);
        const record = e?.own?.record;
        if (e !== undefined && record !== undefined) await saveOwn(e, { ...record, alerts: on ?? undefined });
        else if (e?.follow !== undefined) await saveFollow(e, { ...e.follow, alerts: on ?? undefined });
        emit();
      });
      await syncWatches();
    },

    async setShowName(id, on) {
      await init();
      await locked(id, async () => {
        const e = entries.get(id);
        if (e?.follow === undefined) return;
        await saveFollow(e, { ...e.follow, showName: on ?? undefined });
        emit();
        await refresh(id, true);
      });
    },

    async prefsChanged() {
      await init();
      for (const e of [...entries.values()]) {
        await locked(e.id, async () => {
          if (e.follow !== undefined && (e.follow.follower?.name ?? "") !== wantedName(e.follow)) await refresh(e.id, true);
        });
      }
      await syncWatches();
    },

    async watchState() {
      return (await ports.watch?.state().catch(() => "none" as const)) ?? "none";
    },

    async markRead(id) {
      await init();
      await locked(id, async () => {
        const e = entries.get(id);
        const record = e?.own?.record;
        if (e !== undefined && record !== undefined) {
          const seen = e.posts.length > 0 ? posters(e.posts).length : (record.seen ?? 0);
          if (seen === (record.seen ?? 0) && (record.unread ?? 0) === 0) return;
          await saveOwn(e, { ...record, seen, unread: 0 });
          emit();
          return;
        }
        if (e?.follow === undefined) return;
        const read = e.posts.length > 0 ? e.posts.length : (e.follow.total ?? e.follow.read);
        if (read === e.follow.read && (e.follow.unread ?? 0) === 0) return;
        await saveFollow(e, { ...e.follow, read, unread: 0 });
        emit();
      });
    },
  };
}
