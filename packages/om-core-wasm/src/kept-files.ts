// SPDX-License-Identifier: MPL-2.0
/**
 * ADR-0407: the sealed copies of files sent from this device, kept so that another of the person's devices can ask for one
 * again after the Beacon dropped it. Only ciphertext is kept, bounded by count and size; the oldest give way.
 */
import type { EncryptedKv } from "@om/platform-api";

const PREFIX = "kept/";
const INDEX = "kept-index";
export const KEPT_MAX_FILES = 64;
export const KEPT_MAX_BYTES = 64 * 1024 * 1024;

type Entry = readonly [blobId: string, length: number];

async function readIndex(kv: EncryptedKv): Promise<Entry[] | undefined> {
  const r = await kv.get(INDEX);
  if (!r.ok) return r.reason === "not_found" ? [] : undefined;
  if (r.value === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(r.value));
    return Array.isArray(parsed) ? (parsed as Entry[]) : [];
  } catch {
    return [];
  }
}

const writeIndex = (kv: EncryptedKv, entries: readonly Entry[]) => kv.put(INDEX, new TextEncoder().encode(JSON.stringify(entries)));

/** Keep one sealed copy. Best effort: a full or unreadable store keeps nothing, and sending is never affected. */
export async function keepSealed(kv: EncryptedKv, blobId: string, ciphertext: Uint8Array): Promise<void> {
  try {
    const index = await readIndex(kv);
    if (index === undefined || ciphertext.length > KEPT_MAX_BYTES) return;
    const next = index.filter(([id]) => id !== blobId);
    next.push([blobId, ciphertext.length]);
    let total = next.reduce((sum, [, length]) => sum + length, 0);
    while (next.length > KEPT_MAX_FILES || total > KEPT_MAX_BYTES) {
      const [id, length] = next.shift() as Entry;
      total -= length;
      await kv.delete(PREFIX + id);
    }
    // The index is written first, so that a copy is never left that no eviction can find.
    if (!(await writeIndex(kv, next)).ok) return;
    await kv.put(PREFIX + blobId, ciphertext);
  } catch { /* nothing kept */ }
}

/** The kept copy; `undefined` when there is none, `null` when the store could not be read just now. */
export async function keptSealed(kv: EncryptedKv, blobId: string): Promise<Uint8Array | undefined | null> {
  try {
    const r = await kv.get(PREFIX + blobId);
    if (!r.ok) return r.reason === "not_found" ? undefined : null;
    return r.value;
  } catch {
    return null;
  }
}
