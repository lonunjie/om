// SPDX-License-Identifier: MPL-2.0
/**
 * Sealed copies of files, kept so that another of the person's devices can ask for one again after the Beacon dropped it:
 * files sent from this device (ADR-0407) and files received from others (ADR-0416). Only ciphertext is kept. Each of the
 * two stores is bounded by count and size on its own, so received files never push out sent ones; the oldest give way.
 */
import type { EncryptedKv } from "@om/platform-api";

export type KeptPool = "sent" | "received";

export const KEPT_MAX_FILES = 64;
export const KEPT_MAX_BYTES = 64 * 1024 * 1024;
export const RECEIVED_MAX_FILES = 256;
export const RECEIVED_MAX_BYTES = 64 * 1024 * 1024;

const POOLS = {
  sent: { prefix: "kept/", index: "kept-index", maxFiles: KEPT_MAX_FILES, maxBytes: KEPT_MAX_BYTES },
  received: { prefix: "received/", index: "received-index", maxFiles: RECEIVED_MAX_FILES, maxBytes: RECEIVED_MAX_BYTES },
} as const;
type Pool = (typeof POOLS)[KeptPool];

type Entry = readonly [blobId: string, length: number];

/** Changes to an index are made one at a time: two at once would lose an entry, and its copy could never be evicted. */
let tail: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = tail.then(work, work);
  tail = run.catch(() => undefined);
  return run;
}

async function readIndex(kv: EncryptedKv, pool: Pool): Promise<Entry[] | undefined> {
  const r = await kv.get(pool.index);
  if (!r.ok) return r.reason === "not_found" ? [] : undefined;
  if (r.value === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(r.value));
    return Array.isArray(parsed) ? (parsed as Entry[]) : [];
  } catch {
    return [];
  }
}

const writeIndex = (kv: EncryptedKv, pool: Pool, entries: readonly Entry[]) => kv.put(pool.index, new TextEncoder().encode(JSON.stringify(entries)));

/** Keep one sealed copy. Best effort: a full or unreadable store keeps nothing, and sending or opening is never affected. */
export function keepSealed(kv: EncryptedKv, blobId: string, ciphertext: Uint8Array, into: KeptPool = "sent"): Promise<void> {
  return inTurn(async () => {
    const pool = POOLS[into];
    try {
      const index = await readIndex(kv, pool);
      if (index === undefined || ciphertext.length > pool.maxBytes) return;
      const next = index.filter(([id]) => id !== blobId);
      next.push([blobId, ciphertext.length]);
      let total = next.reduce((sum, [, length]) => sum + length, 0);
      while (next.length > pool.maxFiles || total > pool.maxBytes) {
        const [id, length] = next.shift() as Entry;
        total -= length;
        await kv.delete(pool.prefix + id);
      }
      // The index is written first, so that a copy is never left that no eviction can find.
      if (!(await writeIndex(kv, pool, next)).ok) return;
      await kv.put(pool.prefix + blobId, ciphertext);
    } catch { /* nothing kept */ }
  });
}

/** The kept copy, from either store; `undefined` when there is none, `null` when a store could not be read just now. */
export async function keptSealed(kv: EncryptedKv, blobId: string): Promise<Uint8Array | undefined | null> {
  let unread = false;
  for (const pool of [POOLS.sent, POOLS.received]) {
    try {
      const r = await kv.get(pool.prefix + blobId);
      if (r.ok && r.value !== undefined) return r.value;
      if (!r.ok && r.reason !== "not_found") unread = true;
    } catch {
      unread = true;
    }
  }
  return unread ? null : undefined;
}

/** The files a copy is kept of. */
export function keptIds(kv: EncryptedKv): Promise<string[]> {
  return inTurn(async () => {
    const ids: string[] = [];
    for (const pool of [POOLS.sent, POOLS.received]) {
      try {
        for (const [id] of (await readIndex(kv, pool)) ?? []) ids.push(id);
      } catch { /* read again next time */ }
    }
    return ids;
  });
}

/** Drop the copies of files whose message is gone. */
export function dropKept(kv: EncryptedKv, blobIds: readonly string[]): Promise<void> {
  const gone = new Set(blobIds);
  return inTurn(async () => {
    for (const pool of [POOLS.sent, POOLS.received]) {
      try {
        const index = await readIndex(kv, pool);
        if (index === undefined || !index.some(([id]) => gone.has(id))) continue;
        // The copies go first here: an index entry without a copy is harmless, a copy without an entry is never evicted.
        for (const [id] of index) if (gone.has(id)) await kv.delete(pool.prefix + id);
        await writeIndex(kv, pool, index.filter(([id]) => !gone.has(id)));
      } catch { /* tried again at the next sweep */ }
    }
  });
}
