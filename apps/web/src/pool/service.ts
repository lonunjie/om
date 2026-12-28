// SPDX-License-Identifier: MPL-2.0
// The storage pool in the app (ADR-0419): Core keeps the key and the file list, `syncPool` moves the sealed bytes, and this
// keeps the two in step. Storage keys (S3, a NAS) stay in the identity's sealed store on this device; Google's hour-long
// token is held in memory only, so closing the app forgets it (ADR-0130 point 2). The pool's list carries only where a store is.
import { joinPool, syncPool, type BlobStore, type PoolCore, type PoolOp, type PoolRefusal, type PoolReply, type PoolStoreView, type PoolView } from "@om/core-wasm";
import type { EncryptedKv } from "@om/platform-api";
import { PoolStoreError, parseS3Location, type S3Credentials } from "@om/provider-http";
import type { DriveGrant } from "./google";

/**
 * Where to keep files: the person's own Beacon (their R2 bucket), S3-compatible storage they have, or their Google Drive.
 * `cap` is the most to write there, in bytes.
 */
export type PoolPlace =
  | { readonly kind: "beacon" }
  | { readonly kind: "s3"; readonly address: string; readonly accessKeyId: string; readonly secretAccessKey: string; readonly region?: string; readonly cap?: number }
  | { readonly kind: "drive"; readonly cap?: number };

export type PlaceProblem = "unreachable" | "unauthorized" | "invalid" | "declined" | "other_account";

/** Below the free allowance of the services people mostly have (ADR-0419 decision 6). */
export const DEFAULT_CAP = 10_000_000_000;

export interface PoolSnapshot {
  /** Null until first read. */
  readonly view: PoolView | null;
  readonly busy: boolean;
  /** Ids of stores the last pass could not use. */
  readonly failed: readonly string[];
  /** Ids of stores with no room left. */
  readonly full: readonly string[];
  /** Ids of Google Drive stores whose hour has passed: they wait for another sign-in. */
  readonly signedOut: readonly string[];
  /** This build can offer Google Drive. */
  readonly drive: boolean;
}

export interface PoolService {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => PoolSnapshot;
  /** Read the pool and, when it is on, make the copies owed. */
  resume(): Promise<void>;
  turnOn(secret?: string): Promise<PoolRefusal | null>;
  codeSaved(): Promise<void>;
  /** For Google Drive, call straight from a press: it opens Google's window. */
  addStore(place: PoolPlace): Promise<PlaceProblem | null>;
  /** Another hour for a Drive store. Call straight from a press. */
  signInAgain(storeId: string): Promise<PlaceProblem | null>;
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
  /** Absent where Google Drive is not offered. */
  readonly drive?: {
    readonly signIn: () => Promise<DriveGrant | null>;
    readonly account: (token: string) => Promise<string>;
    readonly store: (token: string) => BlobStore;
    readonly revoke: (token: string) => Promise<void>;
  };
  readonly now?: () => number;
}

const BEACON = 1;
const S3 = 2;
const DRIVE = 4;
const keysAt = (location: string): string => `pool-s3:${location}`;

interface Reached {
  readonly store: BlobStore;
  readonly kind: 1 | 2 | 4;
  readonly location: string;
  readonly label: string;
  readonly cap: number;
  /** What to keep once the store is in use. */
  readonly keys?: S3Credentials;
  readonly grant?: DriveGrant;
}

const problemOf = (e: unknown): PlaceProblem => (e instanceof PoolStoreError && e.failure === "unauthorized" ? "unauthorized" : "unreachable");

export function createPoolService(ports: PoolPorts): PoolService {
  let snapshot: PoolSnapshot = { view: null, busy: false, failed: [], full: [], signedOut: [], drive: ports.drive !== undefined };
  const now = ports.now ?? Date.now;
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
  const keep = async (at: Reached): Promise<void> => {
    if (at.keys) await ports.kv.put(keysAt(at.location), new TextEncoder().encode(JSON.stringify(at.keys)));
    if (at.grant) grants.set(at.location, at.grant);
  };

  /** Drive sign-ins of this run of the app, by location. Never written anywhere. */
  const grants = new Map<string, DriveGrant>();
  /** The token, while it has at least a minute left. */
  const grant = (location: string): DriveGrant | null => {
    const g = grants.get(location);
    return g && g.expiresAt > now() + 60_000 ? g : null;
  };

  const openStore = async (s: PoolStoreView): Promise<BlobStore | null> => {
    if (s.store === BEACON) return ports.beaconStore(s.location);
    if (s.store === DRIVE) {
      const g = grant(s.location);
      return g && ports.drive ? ports.drive.store(g.token) : null;
    }
    const keys = await credentials(s.location);
    return keys ? ports.s3Store(s.location, keys) : null;
  };

  const pass = async (): Promise<void> => {
    const view = (await core({ op: "view" })).view;
    if (!view?.on) return;
    const stores = new Map<string, BlobStore>();
    const signedOut: string[] = [];
    for (const s of view.stores) {
      const store = await openStore(s);
      if (store) stores.set(s.storeId, store);
      else if (s.store === DRIVE && ports.drive) signedOut.push(s.storeId);
    }
    const done = await syncPool({ do: core, open: ports.open }, (s) => stores.get(s.storeId) ?? null);
    // A store this device has no key for is one it could not use.
    const unopened = done.view.stores.filter((s) => !stores.has(s.storeId) && !signedOut.includes(s.storeId)).map((s) => s.storeId);
    set({ view: done.view, failed: [...new Set([...done.failed, ...unopened])], full: [...done.full], signedOut });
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

  /** The place as a store that answered, with where it is; or why not. A Drive's `signedIn` was asked for by the press. */
  const reach = async (place: PoolPlace, signedIn?: DriveGrant | null): Promise<Reached | PlaceProblem> => {
    try {
      if (place.kind === "beacon") {
        const url = await ports.ownBeacon();
        const store = url === undefined ? null : await ports.beaconStore(url);
        if (url === undefined || !store) return "unreachable";
        await store.pools();
        // The Beacon keeps its own cap.
        return { store, kind: BEACON, location: url, label: "Beacon", cap: 0 };
      }
      const cap = place.cap ?? DEFAULT_CAP;
      if (!Number.isSafeInteger(cap) || cap <= 0) return "invalid";
      if (place.kind === "drive") {
        if (!ports.drive) return "unreachable";
        if (!signedIn) return "declined";
        const location = `gdrive:${await ports.drive.account(signedIn.token)}`;
        const store = ports.drive.store(signedIn.token);
        await store.pools();
        return { store, kind: DRIVE, location, label: "Google Drive", cap, grant: signedIn };
      }
      const at = parseS3Location(place.address.trim());
      if (!at || place.accessKeyId.trim() === "" || place.secretAccessKey === "") return "invalid";
      const location = `${at.origin}/${at.bucket}/${at.prefix}`.replace(/\/$/, "");
      const keys: S3Credentials = { accessKeyId: place.accessKeyId.trim(), secretAccessKey: place.secretAccessKey, ...(place.region?.trim() ? { region: place.region.trim() } : {}) };
      const store = ports.s3Store(location, keys);
      await store.pools();
      return { store, kind: S3, location, label: new URL(at.origin).hostname, cap, keys };
    } catch (e) {
      return problemOf(e);
    }
  };

  /** Google's window has to open while the press is still being handled, so this runs before anything is waited for. */
  const signInFor = (place: PoolPlace): Promise<DriveGrant | null> | undefined => (place.kind === "drive" ? ports.drive?.signIn() : undefined);

  const forgetSecret = async (s: PoolStoreView): Promise<void> => {
    if (s.store === S3) await ports.kv.delete(keysAt(s.location));
    if (s.store === DRIVE) {
      const g = grant(s.location);
      grants.delete(s.location);
      if (g) await ports.drive?.revoke(g.token);
    }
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
    addStore: async (place) => {
      const signedIn = await signInFor(place);
      return busy(async () => {
        const at = await reach(place, signedIn);
        if (typeof at === "string") return at;
        await keep(at);
        if ((await core({ op: "add_store", store: at.kind, label: at.label, location: at.location, cap: at.cap })).refused) return "invalid";
        await pass();
        return null;
      });
    },
    signInAgain: async (storeId) => {
      const signedIn = await ports.drive?.signIn();
      return busy(async () => {
        const s = snapshot.view?.stores.find((x) => x.storeId === storeId);
        if (!s || !ports.drive) return "unreachable";
        if (!signedIn) return "declined";
        try {
          if (`gdrive:${await ports.drive.account(signedIn.token)}` !== s.location) return "other_account";
        } catch (e) {
          return problemOf(e);
        }
        grants.set(s.location, signedIn);
        await pass();
        return null;
      });
    },
    removeStore: (storeId) => busy(async () => {
      const s = snapshot.view?.stores.find((x) => x.storeId === storeId);
      if (s) await forgetSecret(s);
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
    join: async (secret, place) => {
      const signedIn = await signInFor(place);
      return busy(async () => {
        const at = await reach(place, signedIn);
        if (typeof at === "string") return at;
        let reply: PoolReply;
        try {
          reply = await joinPool({ do: core, open: ports.open }, at.store, secret);
        } catch (e) {
          return problemOf(e);
        }
        if (reply.refused) return reply.refused;
        await keep(at);
        await pass();
        return null;
      });
    },
    turnOff: () => busy(async () => {
      for (const s of snapshot.view?.stores ?? []) await forgetSecret(s);
      await core({ op: "turn_off" });
      set({ failed: [], full: [], signedOut: [] });
    }),
  };
}
