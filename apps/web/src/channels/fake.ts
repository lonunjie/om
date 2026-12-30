// SPDX-License-Identifier: MPL-2.0
// TEST ONLY: an in-memory `ChannelStore` for the screens' tests. No Core, no Beacon, nothing kept. Set `fail` to see a state.
import type { Channel, ChannelProblem, ChannelStore, ChannelsSnapshot, SendResult } from "./types";

export interface FakeChannelStore extends ChannelStore {
  /** Replaces the channels shown. */
  set(channels: readonly Channel[]): void;
  /** What every call that can fail answers from now on. */
  fail: ChannelProblem | undefined;
  /** What `preview` and `follow` find at any link. */
  linked: Channel | undefined;
  /** Every `addPoster` and `removePoster` call. */
  readonly posterCalls: string[];
}

export function fakeChannel(over: Partial<Channel> = {}): Channel {
  return { id: "ab".repeat(32), own: false, name: "News", description: "", link: "#channel/test", posts: [], unread: 0, readCount: 0, waiting: false, deleting: false, ...over };
}

export function createFakeChannelStore(initial: readonly Channel[] = []): FakeChannelStore {
  let snapshot: ChannelsSnapshot = { ready: true, channels: initial };
  const listeners = new Set<() => void>();
  let count = 0;
  const set = (channels: readonly Channel[]): void => {
    snapshot = { ready: true, channels };
    for (const l of [...listeners]) l();
  };
  const change = (id: string, f: (c: Channel) => Channel): void => { set(snapshot.channels.map((c) => (c.id === id ? f(c) : c))); };
  const send = (id: string, f: (c: Channel) => Channel): Promise<SendResult> => {
    if (store.fail !== undefined) return Promise.resolve({ kind: "refused", problem: store.fail });
    change(id, f);
    return Promise.resolve({ kind: "sent" });
  };
  const nextId = (): string => (++count).toString(16).padStart(32, "0");
  const store: FakeChannelStore = {
    fail: undefined,
    linked: undefined,
    posterCalls: [],
    set,
    getSnapshot: () => snapshot,
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    resume: () => Promise.resolve(),
    refreshDue: () => Promise.resolve(),
    canCreate: () => Promise.resolve(store.fail),
    create(name, description) {
      if (store.fail !== undefined) return Promise.resolve({ problem: store.fail });
      const c = fakeChannel({ id: nextId().repeat(2), own: true, name, description });
      set([...snapshot.channels, c]);
      return Promise.resolve({ id: c.id });
    },
    photo: () => Promise.resolve(store.fail === undefined ? { bytes: new Uint8Array([0xff, 0xd8, 0xff]), mediaType: "image/jpeg" } : { problem: store.fail }),
    post: (id, text, photo) => send(id, (c) => {
      const photos = photo === undefined ? undefined : [{ ref: "00", log: "00".repeat(32), mediaType: photo.mediaType, size: photo.bytes.length, width: photo.width, height: photo.height }];
      const post = { postId: nextId(), timeMs: Date.now(), edited: false, retracted: false, text, writer: null, mine: true, ...(photos === undefined ? {} : { photos }) };
      return { ...c, posts: [...c.posts, post], lastPost: post };
    }),
    edit: (id, postId, text) => send(id, (c) => ({ ...c, posts: c.posts.map((p) => (p.postId === postId ? { ...p, text, edited: true } : p)) })),
    retract: (id, postId) => send(id, (c) => ({ ...c, posts: c.posts.map((p) => (p.postId === postId ? { ...p, text: "", retracted: true } : p)) })),
    setDiscussion: (id, group) => send(id, (c) => ({ ...c, discussion: group ?? undefined })),
    remove(id) {
      if (store.fail !== undefined) return Promise.resolve({ problem: store.fail });
      set(snapshot.channels.filter((c) => c.id !== id));
      return Promise.resolve({});
    },
    preview() {
      if (store.fail !== undefined || store.linked === undefined) return Promise.resolve({ problem: store.fail ?? "not_found" });
      const id = store.linked.id;
      return Promise.resolve({ channel: store.linked, followed: snapshot.channels.some((c) => c.id === id && !c.own) });
    },
    follow() {
      if (store.fail !== undefined || store.linked === undefined) return Promise.resolve({ problem: store.fail ?? "not_found" });
      const linked = store.linked;
      if (!snapshot.channels.some((c) => c.id === linked.id)) set([...snapshot.channels, linked]);
      return Promise.resolve({});
    },
    unfollow(id) { set(snapshot.channels.filter((c) => c.id !== id)); return Promise.resolve(); },
    requestPost(id) {
      if (store.fail !== undefined) return Promise.resolve({ problem: store.fail });
      change(id, (c) => ({ ...c, posting: c.posting === "listed" ? "listed" : "waiting" }));
      return Promise.resolve({ link: `${["https", "om.example"].join("://")}/#channel-poster/test` });
    },
    stopServing(id) {
      store.posterCalls.push(`stop ${id}`);
      if (store.fail !== undefined) return Promise.resolve({ problem: store.fail });
      change(id, (c) => ({ ...c, posting: undefined, posts: c.posts.filter((p) => !p.mine) }));
      return Promise.resolve({});
    },
    addPoster(link, name, showName) {
      store.posterCalls.push(`add ${link} ${name}${showName ? "" : " unnamed"}`);
      return Promise.resolve(store.fail === undefined ? {} : { problem: store.fail });
    },
    removePoster(id, keyRef) {
      store.posterCalls.push(`remove ${keyRef}`);
      if (store.fail !== undefined) return Promise.resolve({ problem: store.fail });
      change(id, (c) => ({ ...c, posters: (c.posters ?? []).filter((p) => p.keyRef !== keyRef) }));
      return Promise.resolve({});
    },
    setAlerts(id, on) { change(id, (c) => ({ ...c, alerts: on ?? undefined })); return Promise.resolve(); },
    setShowName(id, on) { change(id, (c) => ({ ...c, showName: on ?? undefined })); return Promise.resolve(); },
    prefsChanged: () => Promise.resolve(),
    watchState: () => Promise.resolve("ready" as const),
    open: () => Promise.resolve(),
    markRead(id) { change(id, (c) => ({ ...c, unread: 0, readCount: c.posts.length })); return Promise.resolve(); },
  };
  return store;
}
