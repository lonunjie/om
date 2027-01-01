// SPDX-License-Identifier: MPL-2.0
// The storage pool in the app (ADR-0419): Core keeps the key and the file list, `syncPool` moves the sealed bytes, and this
// keeps the two in step. Storage keys (S3, a NAS) stay in the identity's sealed store on this device; Google's hour-long
// token is held in memory only, so closing the app forgets it (ADR-0130 point 2). The pool's list carries only where a store is.
import { isPoolDevice, joinPool, openPoolPiece, syncPool, type BlobStore, type PoolCore, type PoolOp, type PoolPieceView, type PoolRefusal, type PoolReply, type PoolStoreView, type PoolView } from "@om/core-wasm";
import type { EncryptedKv } from "@om/platform-api";
import { PoolStoreError, parseS3Location, type S3Credentials } from "@om/provider-http";
import { createDevicePoolStore, defaultDeviceCap, type PoolDevicePort } from "./device";
import type { PoolDirect } from "./direct";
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

/** How this device keeps files (ADR-0464). Kept on this device only. */
export interface DeviceChoice {
  /** The person switched keeping files here off. */
  readonly off?: boolean;
  /** The place this device last was, so that a removal from another device is not undone. */
  readonly storeId?: string | undefined;
  readonly mode: "all" | "chosen";
  /** File ids, for "chosen". */
  readonly chosen: readonly string[];
  /** Copy files here over a connection that may cost money too. */
  readonly anyNetwork: boolean;
}
const FRESH: DeviceChoice = { mode: "all", chosen: [], anyNetwork: false };
const DEVICE_KEY = "pool-device";

export interface PoolDeviceState extends DeviceChoice {
  readonly durable: boolean;
  /** Files wait for a connection that costs nothing. */
  readonly waiting: boolean;
}

export interface SavedFile { readonly name: string; readonly mediaType: string; readonly parts: readonly Uint8Array[] }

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
  /** A channel to another of the person's devices is open. */
  readonly linked: boolean;
  /** Null where this device cannot be a place, or the pool is off. */
  readonly device: PoolDeviceState | null;
}

export interface PoolService {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => PoolSnapshot;
  /** "Connect now" between the person's own devices (ADR-0466); absent where this build or device cannot. */
  readonly direct?: PoolDirect["link"];
  /** Closes the channels to other devices; the service is not used after. */
  close(): void;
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
  /** Keep files on this device, at most `cap` bytes. Call straight from a press: the browser may ask to keep them. */
  keepHere(cap: number): Promise<PlaceProblem | null>;
  /** Ask the browser again not to clear the files. Call straight from a press. */
  askToKeep(): Promise<void>;
  setDevice(change: Partial<Pick<DeviceChoice, "mode" | "anyNetwork">>): Promise<void>;
  chooseFile(fileId: string, on: boolean): Promise<void>;
  /** A kept file's bytes, from this device or a store that can be reached; null when neither has it. */
  read(fileId: string): Promise<SavedFile | null>;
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
  /** This device as a place; absent where it cannot be one. */
  readonly device?: PoolDevicePort;
  /** The channel to the person's other devices; absent where there is none. */
  readonly direct?: PoolDirect;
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
  let snapshot: PoolSnapshot = { view: null, busy: false, failed: [], full: [], signedOut: [], drive: ports.drive !== undefined, linked: false, device: null };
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

  const local = createDevicePoolStore(ports.kv);
  const choice = async (): Promise<DeviceChoice> => {
    const got = await ports.kv.get(DEVICE_KEY);
    if (!got.ok || got.value === undefined) return FRESH;
    return { ...FRESH, ...(JSON.parse(new TextDecoder().decode(got.value)) as Partial<DeviceChoice>) };
  };
  const remember = async (next: DeviceChoice): Promise<void> => {
    await ports.kv.put(DEVICE_KEY, new TextEncoder().encode(JSON.stringify(next)));
  };
  const clearLocal = async (): Promise<void> => {
    for (const name of await local.list("pool/")) await local.delete(name);
  };

  /** Make, keep or drop this device's place, as the person's choice says. On by default (ADR-0464). */
  const settleDevice = async (view: PoolView): Promise<DeviceChoice> => {
    let c = await choice();
    const port = ports.device;
    if (!port) return c;
    let mine = view.stores.find((s) => s.mine === true);
    // Removed from another device: that was the person's choice too.
    if (!mine && c.storeId !== undefined) {
      c = { ...c, off: true, storeId: undefined };
      await remember(c);
    }
    const cap = mine ? mine.cap : c.off === true ? 0 : defaultDeviceCap(await port.free());
    if (cap <= 0) {
      set({ device: { ...c, durable: false, waiting: false } });
      return c;
    }
    const durable = await port.durable(false);
    if (!mine || (mine.store === 3) !== durable) {
      const r = await core({ op: "set_device", label: port.label, cap, durable });
      mine = r.view?.stores.find((s) => s.mine === true);
    }
    if (mine && c.storeId !== mine.storeId) {
      c = { ...c, storeId: mine.storeId };
      await remember(c);
    }
    set({ device: { ...c, durable, waiting: !c.anyNetwork && !port.unmetered() } });
    return c;
  };

  const openStore = async (s: PoolStoreView): Promise<BlobStore | null> => {
    if (isPoolDevice(s.store)) return s.mine === true ? local : null;
    if (s.store === BEACON) return ports.beaconStore(s.location);
    if (s.store === DRIVE) {
      const g = grant(s.location);
      return g && ports.drive ? ports.drive.store(g.token) : null;
    }
    const keys = await credentials(s.location);
    return keys ? ports.s3Store(s.location, keys) : null;
  };

  const linked = (): boolean => ports.direct?.linked() ?? false;
  /** Straight from another device of ours, when one is connected. */
  const fromDevice = async (p: PoolPieceView): Promise<Uint8Array | null> => {
    const poolId = snapshot.view?.poolId;
    return poolId ? (await ports.direct?.fetch(poolId, p)) ?? null : null;
  };
  /** What another device of ours may have: a kept piece this device holds itself. Runs beside a pass, never behind one. */
  const offer = async (blobId: string): Promise<{ poolId: string; bytes: Uint8Array } | null> => {
    const view = (await ports.core({ op: "view" })).view;
    const mine = view?.stores.find((s) => s.mine === true);
    const piece = view?.files.flatMap((f) => f.pieces).find((p) => p.blobId === blobId);
    if (!view?.on || view.poolId === null || !mine || !piece?.stores.includes(mine.storeId)) return null;
    const bytes = await local.get(piece.name);
    return bytes ? { poolId: view.poolId, bytes } : null;
  };

  const pass = async (): Promise<void> => {
    let view = (await core({ op: "view" })).view;
    if (!view?.on) {
      set({ device: null });
      return;
    }
    const c = await settleDevice(view);
    view = (await core({ op: "view" })).view ?? view;
    // A place this device no longer is keeps nothing.
    if (ports.device && !view.stores.some((s) => s.mine === true)) await clearLocal();
    const stores = new Map<string, BlobStore>();
    const signedOut: string[] = [];
    for (const s of view.stores) {
      const store = await openStore(s);
      if (store) stores.set(s.storeId, store);
      else if (s.store === DRIVE && ports.drive) signedOut.push(s.storeId);
    }
    const chosen = new Set(c.chosen);
    const done = await syncPool({ do: core, open: ports.open }, (s) => stores.get(s.storeId) ?? null, {
      wants: (fileId) => c.mode === "all" || chosen.has(fileId),
      fetch: c.anyNetwork || (ports.device?.unmetered() ?? true),
      ...(ports.direct ? { direct: fromDevice } : {}),
    });
    // A store this device has no key for is one it could not use.
    const unopened = done.view.stores.filter((s) => !isPoolDevice(s.store) && !stores.has(s.storeId) && !signedOut.includes(s.storeId)).map((s) => s.storeId);
    set({ view: done.view, failed: [...new Set([...done.failed, ...unopened])], full: [...done.full], signedOut, linked: linked() });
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

  /** Keys of a place that is being left. */
  const forgetSecret = async (s: PoolStoreView): Promise<void> => {
    if (s.mine === true) await clearLocal();
    if (s.store === S3) await ports.kv.delete(keysAt(s.location));
    if (s.store === DRIVE) {
      const g = grant(s.location);
      grants.delete(s.location);
      if (g) await ports.drive?.revoke(g.token);
    }
  };

  ports.direct?.attach({
    offer,
    connected: () => {
      set({ linked: true });
      void busy(pass).catch(() => undefined);
    },
  });

  return {
    ...(ports.direct ? { direct: ports.direct.link } : {}),
    close: () => { ports.direct?.close(); },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    resume: () => busy(pass),
    turnOn: async (secret) => {
      // Asked while the press is being handled.
      await ports.device?.durable(true);
      return busy(async () => {
        const refused = (await core({ op: "turn_on", ...(secret === undefined ? {} : { secret }) })).refused ?? null;
        if (refused === null) await pass();
        return refused;
      });
    },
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
      if (s?.mine === true) await remember({ ...(await choice()), off: true, storeId: undefined });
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
      // Google's window first: it has to open while the press is being handled.
      const signingIn = signInFor(place);
      await ports.device?.durable(true);
      const signedIn = await signingIn;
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
      // Tell the other devices that this one no longer holds anything, while the stores can still be written.
      const mine = snapshot.view?.stores.find((s) => s.mine === true);
      if (mine) {
        await core({ op: "forget_store", storeId: mine.storeId });
        await remember({ ...FRESH, off: true });
        await pass();
      }
      for (const s of snapshot.view?.stores ?? []) await forgetSecret(s);
      await core({ op: "turn_off" });
      ports.direct?.close();
      if (ports.device) {
        await clearLocal();
        await ports.kv.delete(DEVICE_KEY);
      }
      set({ failed: [], full: [], signedOut: [], linked: false, device: null });
    }),
    keepHere: async (cap) => {
      if (!Number.isSafeInteger(cap) || cap <= 0) return "invalid";
      const durable = await ports.device?.durable(true);
      return busy(async () => {
        if (!ports.device || durable === undefined) return "unreachable";
        const r = await core({ op: "set_device", label: ports.device.label, cap, durable });
        const mine = r.view?.stores.find((s) => s.mine === true);
        if (r.refused || !mine) return "invalid";
        await remember({ ...(await choice()), off: false, storeId: mine.storeId });
        await pass();
        return null;
      });
    },
    askToKeep: async () => {
      await ports.device?.durable(true);
      await busy(pass);
    },
    setDevice: (change) => busy(async () => {
      await remember({ ...(await choice()), ...change });
      await pass();
    }),
    chooseFile: (fileId, on) => busy(async () => {
      const c = await choice();
      await remember({ ...c, chosen: on ? [...new Set([...c.chosen, fileId])] : c.chosen.filter((f) => f !== fileId) });
      await pass();
    }),
    read: (fileId) => busy(async () => {
      const file = snapshot.view?.files.find((f) => f.fileId === fileId);
      if (!file) return null;
      const parts: Uint8Array[] = [];
      for (const p of file.pieces) {
        // This device first, then the stores that answered.
        const holders = (snapshot.view?.stores ?? []).filter((s) => p.stores.includes(s.storeId)).sort((a, b) => Number(b.mine === true) - Number(a.mine === true));
        const from: BlobStore[] = [];
        for (const s of holders) {
          const store = await openStore(s);
          if (store) from.push(store);
        }
        const plain = await openPoolPiece({ do: core, open: ports.open }, p, from, ports.direct ? fromDevice : undefined);
        if (!plain) return null;
        parts.push(plain);
      }
      return { name: file.name, mediaType: file.mediaType, parts };
    }),
  };
}
