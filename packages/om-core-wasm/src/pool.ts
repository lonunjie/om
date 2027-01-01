// SPDX-License-Identifier: MPL-2.0
// The storage pool (ADR-0419): Core's typed operations (`pool` in crates/om-core/src/flows/pool.rs) and the host's half,
// which moves sealed bytes between the stores the person added. Core holds every key and the file list; this file only
// ever sees sealed objects, except a plaintext it takes from Core's own attachment open to have it sealed again.

export type PoolOp =
  | { readonly op: "view" | "code_saved" | "turn_off" | "list_object" }
  | { readonly op: "turn_on"; readonly secret?: string }
  | { readonly op: "join"; readonly secret: string; readonly objects: readonly string[] }
  | { readonly op: "add_store"; readonly store: PoolStoreKind; readonly label: string; readonly location: string; readonly cap?: number }
  | { readonly op: "forget_store"; readonly storeId: string }
  | { readonly op: "set_device"; readonly label: string; readonly cap: number; readonly durable: boolean }
  | { readonly op: "keep"; readonly messageId: string; readonly index: number }
  | { readonly op: "forget_file"; readonly fileId: string }
  | { readonly op: "stored" | "missing"; readonly blobId: string; readonly storeId: string }
  | { readonly op: "absorb"; readonly objects: readonly string[] }
  | { readonly op: "source"; readonly blobId: string }
  | { readonly op: "seal_piece"; readonly blobId: string; readonly plaintext: string }
  | { readonly op: "open_piece"; readonly blobId: string; readonly ciphertext: string };

/** 1: the owner's Beacon (their R2 bucket). 2: S3-compatible, a NAS included. 4: Google Drive. */
export type PoolStoreKind = 1 | 2 | 4;
/** A device of the person's own (ADR-0464): 3 keeps files durably, 5 may have them cleared and is not counted as a copy. */
export type PoolDeviceKind = 3 | 5;
export const isPoolDevice = (kind: PoolStoreKind | PoolDeviceKind): kind is PoolDeviceKind => kind === 3 || kind === 5;

export interface PoolPieceView { readonly blobId: string; readonly name: string; readonly size: number; readonly digest: string; readonly stores: readonly string[] }
export interface PoolFileView { readonly fileId: string; readonly name: string; readonly mediaType: string; readonly size: number; readonly addedMs: number; readonly copies: number; readonly pieces: readonly PoolPieceView[] }
/** `cap`: the most the pool writes there, in bytes; 0 for no cap of its own. */
export interface PoolStoreView { readonly storeId: string; readonly store: PoolStoreKind | PoolDeviceKind; readonly label: string; readonly location: string; readonly cap: number; readonly mine?: boolean }
export interface PoolView {
  readonly on: boolean;
  /** The files code to write down, until `code_saved`. */
  readonly code: readonly string[] | null;
  readonly recoveryKey: boolean;
  readonly needsRecoveryKey: boolean;
  readonly poolId: string | null;
  readonly listName: string | null;
  readonly stores: readonly PoolStoreView[];
  readonly files: readonly PoolFileView[];
  readonly removedPieces: readonly PoolPieceView[];
}

export type PoolRefusal = "off" | "already_on" | "wrong_key" | "no_recovery_key" | "not_found" | "not_kept" | "invalid" | "full";
export interface PoolReply {
  readonly view?: PoolView;
  readonly name?: string;
  readonly bytes?: string;
  readonly messageId?: string;
  readonly index?: number;
  readonly refused?: PoolRefusal;
}

/**
 * One place that keeps sealed objects. Names are Core's (`pool/<pool id>/list/<writer>`, `pool/<pool id>/piece/<blob id>`).
 * Every call throws when the store cannot be reached or refuses.
 */
export interface BlobStore {
  put(name: string, bytes: Uint8Array): Promise<void>;
  /** Null when there is no such object. */
  get(name: string): Promise<Uint8Array | null>;
  /** Succeeds when the object is already gone. */
  delete(name: string): Promise<void>;
  /** The names that start with `prefix`, which ends in "/". */
  list(prefix: string): Promise<readonly string[]>;
  /** The pools that have a list here (their ids, hex). */
  pools(): Promise<readonly string[]>;
}

export interface PoolCore {
  do(op: PoolOp): Promise<PoolReply>;
  /** The plaintext of a message's file, as Core's attachment open gives it, or null when it cannot be had now. */
  open(messageId: string, index: number): Promise<Uint8Array | null>;
}

export interface PoolSync {
  /** Stores that could not be reached or refused a write, by id. */
  readonly failed: ReadonlySet<string>;
  /** Stores with no room left: at their cap, or saying so themselves. */
  readonly full: ReadonlySet<string>;
  readonly view: PoolView;
}

/** What this device does as a place: which files it keeps, and whether it may move bytes to itself now. */
export interface PoolDeviceChoice {
  readonly wants: (fileId: string) => boolean;
  readonly fetch: boolean;
  /** A piece's sealed bytes straight from another device of ours that is connected (ADR-0466), or null. */
  readonly direct?: PoolSource;
}

/** Sealed bytes of a piece from somewhere that is not a store. Core checks them like any other. */
export type PoolSource = (piece: PoolPieceView) => Promise<Uint8Array | null>;

/** Copies each kept file should have, in places that can fail separately (ADR-0419 decision 5). */
export const POOL_TARGET_COPIES = 2;

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

const viewOf = async (core: PoolCore, op: PoolOp): Promise<PoolView> => {
  const r = await core.do(op);
  if (!r.view) throw new Error(`pool ${op.op}: ${r.refused ?? "no view"}`);
  return r.view;
};

/** Every list object of one pool in one store, as hex. */
async function readLists(store: BlobStore, poolId: string, skip?: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await store.list(`pool/${poolId}/list/`)) {
    if (name === skip) continue;
    const got = await store.get(name);
    if (got) out.push(toHex(got));
  }
  return out;
}

/**
 * Get the files back, or add this device (ADR-0419 decision 4): try each pool the store holds with the recovery key or
 * files code. Returns the joined view, or the refusal.
 */
export async function joinPool(core: PoolCore, store: BlobStore, secret: string): Promise<PoolReply> {
  let last: PoolReply = { refused: "not_found" };
  for (const poolId of await store.pools()) {
    const objects = await readLists(store, poolId);
    if (objects.length === 0) continue;
    last = await core.do({ op: "join", secret, objects });
    if (!last.refused) break;
  }
  return last;
}

/**
 * One pass: read the other devices' lists, check what each store really holds, make the missing copies, delete the pieces
 * of removed files and write this device's list. A store that fails is left out of the pass; nothing is taken from it as
 * gone. Safe to run again at any point.
 *
 * This device as a place (`mine`, ADR-0464) comes after the stores, so that its copy never means one fewer of theirs. It
 * takes the files it `wants`, up to its cap, when it may `fetch` now, and drops one it no longer wants only when a store
 * reached in this pass holds it. Another device is never opened: it copies for itself.
 */
export async function syncPool(core: PoolCore, open: (store: PoolStoreView) => BlobStore | null, device: PoolDeviceChoice = { wants: () => true, fetch: true }): Promise<PoolSync> {
  const failed = new Set<string>();
  const full = new Set<string>();
  let view = await viewOf(core, { op: "view" });
  if (!view.on || view.poolId === null) return { failed, full, view };
  const poolId = view.poolId;

  // Lists first, from every store: another device may have added files or stores.
  const known = new Map<string, BlobStore>();
  for (let round = 0; round < 2; round++) {
    for (const s of view.stores) {
      if (isPoolDevice(s.store) || known.has(s.storeId) || failed.has(s.storeId)) continue;
      const store = open(s);
      if (!store) continue;
      try {
        const objects = await readLists(store, poolId, view.listName ?? undefined);
        known.set(s.storeId, store);
        if (objects.length > 0) await core.do({ op: "absorb", objects });
      } catch {
        failed.add(s.storeId);
      }
    }
    view = await viewOf(core, { op: "view" });
  }

  // Where pieces are: the stores reached, and this device. Lists are written only to the stores.
  const holding = new Map(known);
  const mine = view.stores.find((s) => s.mine === true);
  const local = mine ? open(mine) : null;
  if (mine && local) holding.set(mine.storeId, local);

  // What each really holds: a lost object counts as no copy, an unlisted one counts again.
  for (const [storeId, store] of holding) {
    let names: Set<string>;
    try {
      names = new Set(await store.list(`pool/${poolId}/piece/`));
    } catch {
      holding.delete(storeId);
      known.delete(storeId);
      failed.add(storeId);
      continue;
    }
    for (const p of view.files.flatMap((f) => f.pieces)) {
      const claimed = p.stores.includes(storeId);
      if (claimed !== names.has(p.name)) await core.do({ op: claimed ? "missing" : "stored", blobId: p.blobId, storeId });
    }
  }
  view = await viewOf(core, { op: "view" });

  // What the kept pieces already take in each store, so that nothing is written past its cap.
  const used = new Map<string, number>();
  const sealedSize = (p: PoolPieceView): number => p.size + 16;
  for (const p of view.files.flatMap((f) => f.pieces)) for (const s of p.stores) used.set(s, (used.get(s) ?? 0) + sealedSize(p));
  const caps = new Map(view.stores.map((s) => [s.storeId, s.cap]));

  /** Write one piece into one store, within its cap. False when it did not go. */
  const copy = async (p: PoolPieceView, storeId: string, store: BlobStore, sealed: () => Promise<Uint8Array | null>): Promise<boolean> => {
    const cap = caps.get(storeId) ?? 0;
    if (cap > 0 && (used.get(storeId) ?? 0) + sealedSize(p) > cap) {
      full.add(storeId);
      return false;
    }
    const bytes = await sealed();
    if (!bytes) return false;
    try {
      await store.put(p.name, bytes);
    } catch (e) {
      (isFull(e) ? full : failed).add(storeId);
      return false;
    }
    used.set(storeId, (used.get(storeId) ?? 0) + sealedSize(p));
    await core.do({ op: "stored", blobId: p.blobId, storeId });
    return true;
  };
  const from = (p: PoolPieceView): BlobStore[] => p.stores.flatMap((s) => holding.get(s) ?? []);

  const uncounted = new Set(view.stores.filter((s) => s.store === 5).map((s) => s.storeId));
  for (const p of view.files.flatMap((f) => f.pieces)) {
    let need = POOL_TARGET_COPIES - p.stores.filter((s) => !uncounted.has(s)).length;
    if (need <= 0) continue;
    let sealed: Uint8Array | null | undefined;
    for (const [storeId, store] of known) {
      if (need <= 0 || p.stores.includes(storeId)) continue;
      if (await copy(p, storeId, store, async () => (sealed ??= await sealedPiece(core, p, from(p), device.direct)))) need--;
      if (sealed === null) break;
    }
  }

  view = await viewOf(core, { op: "view" });

  if (mine && local && holding.has(mine.storeId)) {
    for (const file of view.files) {
      const wanted = device.wants(file.fileId);
      for (const p of file.pieces) {
        const here = p.stores.includes(mine.storeId);
        if (wanted && !here && device.fetch) await copy(p, mine.storeId, local, () => sealedPiece(core, p, from(p), device.direct));
        if (!wanted && here && p.stores.some((s) => known.has(s))) {
          try {
            await local.delete(p.name);
            await core.do({ op: "missing", blobId: p.blobId, storeId: mine.storeId });
          } catch {
            failed.add(mine.storeId);
          }
        }
      }
    }
    view = await viewOf(core, { op: "view" });
  }

  for (const p of view.removedPieces) {
    for (const storeId of p.stores) {
      try {
        const store = holding.get(storeId);
        if (!store) continue;
        await store.delete(p.name);
        await core.do({ op: "missing", blobId: p.blobId, storeId });
      } catch {
        failed.add(storeId);
      }
    }
  }

  const object = await core.do({ op: "list_object" });
  if (object.bytes !== undefined && object.name !== undefined) {
    for (const [storeId, store] of known) {
      try {
        await store.put(object.name, fromHex(object.bytes));
      } catch (e) {
        (isFull(e) ? full : failed).add(storeId);
      }
    }
  }
  return { failed, full, view: await viewOf(core, { op: "view" }) };
}

/** A kept piece's plaintext, from the first of `from` with a good copy, else straight from another device. Core checks the
 *  digest and the seal. */
export async function openPoolPiece(core: PoolCore, piece: PoolPieceView, from: readonly BlobStore[], direct?: PoolSource): Promise<Uint8Array | null> {
  for (const get of sources(piece, from, direct)) {
    try {
      const got = await get();
      if (!got) continue;
      const opened = await core.do({ op: "open_piece", blobId: piece.blobId, ciphertext: toHex(got) });
      if (opened.bytes !== undefined) return fromHex(opened.bytes);
    } catch { /* try the next */ }
  }
  return null;
}

/** The stores first (this device among them), then another device that is connected. */
const sources = (piece: PoolPieceView, from: readonly BlobStore[], direct?: PoolSource): (() => Promise<Uint8Array | null>)[] => [
  ...from.map((store) => () => store.get(piece.name)),
  ...(direct ? [() => direct(piece)] : []),
];

/** A store's own "no room" (`PoolStoreError` of the real stores). */
const isFull = (e: unknown): boolean => (e as { failure?: unknown } | null)?.failure === "full";

/** The piece's sealed bytes: from a store or a connected device that has a good copy, else sealed again from this device's
 *  copy of the message. */
async function sealedPiece(core: PoolCore, piece: PoolPieceView, from: readonly BlobStore[], direct?: PoolSource): Promise<Uint8Array | null> {
  for (const get of sources(piece, from, direct)) {
    try {
      const got = await get();
      // Core checks the digest and the seal before these bytes are copied anywhere.
      if (got && !(await core.do({ op: "open_piece", blobId: piece.blobId, ciphertext: toHex(got) })).refused) return got;
    } catch { /* try the next */ }
  }
  const source = await core.do({ op: "source", blobId: piece.blobId });
  if (source.messageId === undefined || source.index === undefined) return null;
  const plain = await core.open(source.messageId, source.index);
  if (!plain) return null;
  const sealed = await core.do({ op: "seal_piece", blobId: piece.blobId, plaintext: toHex(plain) });
  return sealed.bytes === undefined ? null : fromHex(sealed.bytes);
}

/** A store in memory, for tests and as the shape the real stores follow. */
export function createMemoryBlobStore(objects: Map<string, Uint8Array> = new Map()): BlobStore & { readonly objects: Map<string, Uint8Array> } {
  return {
    objects,
    put: (name, bytes) => { objects.set(name, bytes.slice()); return Promise.resolve(); },
    get: (name) => Promise.resolve(objects.get(name) ?? null),
    delete: (name) => { objects.delete(name); return Promise.resolve(); },
    list: (prefix) => Promise.resolve([...objects.keys()].filter((k) => k.startsWith(prefix))),
    pools: () => Promise.resolve([...new Set([...objects.keys()].flatMap((k) => /^pool\/([0-9a-f]{64})\/list\//.exec(k)?.[1] ?? []))]),
  };
}
