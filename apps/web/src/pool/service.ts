// SPDX-License-Identifier: MPL-2.0
// The storage pool in the app (ADR-0419): Core keeps the key and the file list, `syncPool` moves the sealed bytes, and this
// keeps the two in step. Storage keys (S3, a NAS) stay in the identity's sealed store on this device; the pool's list carries
// only where a store is.
import { joinPool, syncPool, type BlobStore, type PoolCore, type PoolOp, type PoolRefusal, type PoolReply, type PoolStoreView, type PoolView } from "@om/core-wasm";
import type { EncryptedKv } from "@om/platform-api";
import { PoolStoreError, parseS3Location, type S3Credentials } from "@om/provider-http";

/** Where to keep files: the person's own Beacon (their R2 bucket), or S3-compatible storage they have. */
export type PoolPlace =
  | { readonly kind: "beacon" }
  | { readonly kind: "s3"; readonly address: string; readonly accessKeyId: string; readonly secretAccessKey: string; readonly region?: string };

export type PlaceProblem = "unreachable" | "unauthorized" | "invalid";

export interface PoolSnapshot {
  /** Null until first read. */
  readonly view: PoolView | null;
  readonly busy: boolean;
  /** Ids of stores the last pass could not use. */
  readonly failed: readonly string[];
}

export interface PoolService {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => PoolSnapshot;
  /** Read the pool and, when it is on, make the copies owed. */
  resume(): Promise<void>;
  turnOn(secret?: string): Promise<PoolRefusal | null>;
  codeSaved(): Promise<void>;
  addStore(place: PoolPlace): Promise<PlaceProblem | null>;
  removeStore(storeId: string): Promise<void>;
  /** Keep a message's files; `count` is how many it has. False when it may not be kept (view once, disappearing, gone). */
  keep(messageId: string, count: number): Promise<boolean>;
  forget(fileId: string): Promise<void>;
  /** Get the files back on a new device, from one store. */
  join(secret: string, place: PoolPlace): Promise<PlaceProblem | PoolRefusal | null>;
  turnOff(): Promise<void>;
}

export interface PoolPorts {
  readonly core: (op: PoolOp) => Promise<PoolReply>;
  /** A message's file as Core's attachment open gives it. */
  readonly open: PoolCore["open"];
  readonly kv: EncryptedKv;
  /** The person's own Beacon address, or undefined. */
  readonly ownBeacon: () => Promise<string | undefined>;
  /** The store at a Beacon this device holds the admission of, or null. */
  readonly beaconStore: (baseUrl: string) => Promise<BlobStore | null>;
  readonly s3Store: (location: string, credentials: S3Credentials) => BlobStore;
}

const BEACON = 1;
const S3 = 2;
const keysAt = (location: string): string => `pool-s3:${location}`;

const problemOf = (e: unknown): PlaceProblem => (e instanceof PoolStoreError && e.failure === "unauthorized" ? "unauthorized" : "unreachable");

export function createPoolService(ports: PoolPorts): PoolService {
  let snapshot: PoolSnapshot = { view: null, busy: false, failed: [] };
  const listeners = new Set<() => void>();
  const set = (next: Partial<PoolSnapshot>): void => {
    snapshot = { ...snapshot, ...next };
    for (const l of listeners) l();
  };

  const core = async (op: PoolOp): Promise<PoolReply> => {
    const r = await ports.core(op);
    if (r.view) set({ view: r.view });
    return r;
  };

  /** One change or pass at a time. */
  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };

  const credentials = async (location: string): Promise<S3Credentials | null> => {
    const got = await ports.kv.get(keysAt(location));
    if (!got.ok || got.value === undefined) return null;
    return JSON.parse(new TextDecoder().decode(got.value)) as S3Credentials;
  };

  const openStore = async (s: PoolStoreView): Promise<BlobStore | null> => {
    if (s.store === BEACON) return ports.beaconStore(s.location);
    const keys = await credentials(s.location);
    return keys ? ports.s3Store(s.location, keys) : null;
  };

  const pass = async (): Promise<void> => {
    const view = (await core({ op: "view" })).view;
    if (!view?.on) return;
    const stores = new Map<string, BlobStore>();
    for (const s of view.stores) {
      const store = await openStore(s);
      if (store) stores.set(s.storeId, store);
    }
    const done = await syncPool({ do: core, open: ports.open }, (s) => stores.get(s.storeId) ?? null);
    // A store this device has no key for is one it could not use.
    set({ view: done.view, failed: [...new Set([...done.failed, ...done.view.stores.filter((s) => !stores.has(s.storeId)).map((s) => s.storeId)])] });
  };

  const busy = <T>(run: () => Promise<T>): Promise<T> =>
    inOrder(async () => {
      set({ busy: true });
      try {
        return await run();
      } finally {
        set({ busy: false });
      }
    });

  /** The place as a store that answered, with where it is; or why not. */
  const reach = async (place: PoolPlace): Promise<{ store: BlobStore; kind: 1 | 2; location: string; label: string; keys?: S3Credentials } | PlaceProblem> => {
    try {
      if (place.kind === "beacon") {
        const url = await ports.ownBeacon();
        const store = url === undefined ? null : await ports.beaconStore(url);
        if (url === undefined || !store) return "unreachable";
        await store.pools();
        return { store, kind: BEACON, location: url, label: "Beacon" };
      }
      const at = parseS3Location(place.address.trim());
      if (!at || place.accessKeyId.trim() === "" || place.secretAccessKey === "") return "invalid";
      const location = `${at.origin}/${at.bucket}/${at.prefix}`.replace(/\/$/, "");
      const keys: S3Credentials = { accessKeyId: place.accessKeyId.trim(), secretAccessKey: place.secretAccessKey, ...(place.region?.trim() ? { region: place.region.trim() } : {}) };
      const store = ports.s3Store(location, keys);
      await store.pools();
      return { store, kind: S3, location, label: new URL(at.origin).hostname, keys };
    } catch (e) {
      return problemOf(e);
    }
  };

  const keepKeys = async (location: string, keys: S3Credentials | undefined): Promise<void> => {
    if (keys) await ports.kv.put(keysAt(location), new TextEncoder().encode(JSON.stringify(keys)));
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    resume: () => busy(pass),
    turnOn: (secret) => busy(async () => (await core({ op: "turn_on", ...(secret === undefined ? {} : { secret }) })).refused ?? null),
    codeSaved: () => busy(async () => { await core({ op: "code_saved" }); }),
    addStore: (place) => busy(async () => {
      const at = await reach(place);
      if (typeof at === "string") return at;
      await keepKeys(at.location, at.keys);
      if ((await core({ op: "add_store", store: at.kind, label: at.label, location: at.location })).refused) return "invalid";
      await pass();
      return null;
    }),
    removeStore: (storeId) => busy(async () => {
      await core({ op: "forget_store", storeId });
      await pass();
    }),
    keep: (messageId, count) => busy(async () => {
      let kept = false;
      // A large file's pieces are kept together by the first call; each other file of a message by its own.
      for (let index = 0; index < Math.max(1, count); index++) kept = (await core({ op: "keep", messageId, index })).refused === undefined || kept;
      if (kept) await pass();
      return kept;
    }),
    forget: (fileId) => busy(async () => {
      await core({ op: "forget_file", fileId });
      await pass();
    }),
    join: (secret, place) => busy(async () => {
      const at = await reach(place);
      if (typeof at === "string") return at;
      let reply: PoolReply;
      try {
        reply = await joinPool({ do: core, open: ports.open }, at.store, secret);
      } catch (e) {
        return problemOf(e);
      }
      if (reply.refused) return reply.refused;
      await keepKeys(at.location, at.keys);
      await pass();
      return null;
    }),
    turnOff: () => busy(async () => {
      for (const s of snapshot.view?.stores ?? []) if (s.store === S3) await ports.kv.delete(keysAt(s.location));
      await core({ op: "turn_off" });
      set({ failed: [] });
    }),
  };
}
