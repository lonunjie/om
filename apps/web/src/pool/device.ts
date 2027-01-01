// SPDX-License-Identifier: MPL-2.0
// This device as a place of the storage pool (ADR-0464): the sealed pieces in the identity's sealed storage, and what the
// platform says about that storage and the connection.
import type { BlobStore } from "@om/core-wasm";
import type { EncryptedKv } from "@om/platform-api";
import { PoolStoreError } from "@om/provider-http";

const PREFIX = "pool-piece:";

export function createDevicePoolStore(kv: EncryptedKv): BlobStore {
  const names = async (): Promise<string[]> => {
    const r = await kv.list();
    if (!r.ok) throw new PoolStoreError("unavailable");
    return r.keys.filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length));
  };
  return {
    async put(name, bytes) {
      const r = await kv.put(PREFIX + name, bytes);
      if (!r.ok) throw new PoolStoreError(r.reason === "storage_failed" ? "full" : "unavailable");
    },
    async get(name) {
      const r = await kv.get(PREFIX + name);
      if (r.ok) return r.value ?? null;
      if (r.reason === "not_found") return null;
      throw new PoolStoreError("unavailable");
    },
    async delete(name) {
      const r = await kv.delete(PREFIX + name);
      if (!r.ok && r.reason !== "not_found") throw new PoolStoreError("unavailable");
    },
    list: async (prefix) => (await names()).filter((n) => n.startsWith(prefix)),
    pools: () => Promise.resolve([]),
  };
}

export interface PoolDevicePort {
  /** What the other devices call this one: a platform name. */
  readonly label: string;
  /** True when this storage is not cleared on its own. `press`: asked from a press, so the browser may ask the person. */
  readonly durable: (press: boolean) => Promise<boolean>;
  /** Bytes still free for this app, or undefined where the platform does not say. */
  readonly free: () => Promise<number | undefined>;
  /** The connection costs nothing per byte, as far as the platform tells. */
  readonly unmetered: () => boolean;
}

/** The most a device takes unless the person says more. */
const MOST = 5_000_000_000;
/** Where the platform does not say how much is free. */
const UNKNOWN = 500_000_000;
/** Less than this is not worth keeping files in. */
const LEAST = 50_000_000;

/** A tenth of what is free, 5 GB at most; 0 when the device is too full to keep files by itself. */
export function defaultDeviceCap(free: number | undefined): number {
  if (free === undefined) return UNKNOWN;
  const cap = Math.min(MOST, Math.floor(free / 10));
  return cap < LEAST ? 0 : cap;
}

export function platformLabel(userAgent: string): string {
  return /Android/.test(userAgent) ? "Android" : /iPhone/.test(userAgent) ? "iPhone" : /iPad/.test(userAgent) ? "iPad"
    : /Mac OS/.test(userAgent) ? "Mac" : /Windows/.test(userAgent) ? "Windows" : /CrOS/.test(userAgent) ? "Chromebook" : /Linux/.test(userAgent) ? "Linux" : "";
}

/** `app`: the Android app, whose storage is its own. */
export function browserDevicePort(app: boolean, nav: Navigator = globalThis.navigator): PoolDevicePort {
  const agent = nav.userAgent;
  return {
    label: platformLabel(agent),
    durable: async (press) => {
      if (app) return true;
      try {
        if (await nav.storage.persisted()) return true;
        // Firefox asks the person, so only from their press. The others answer by themselves.
        return press || !/Firefox/.test(agent) ? await nav.storage.persist() : false;
      } catch {
        return false;
      }
    },
    free: async () => {
      try {
        const { quota, usage } = await nav.storage.estimate();
        return quota === undefined ? undefined : Math.max(0, quota - (usage ?? 0));
      } catch {
        return undefined;
      }
    },
    unmetered: () => {
      const c = (nav as { readonly connection?: { readonly type?: string; readonly saveData?: boolean } }).connection;
      if (c?.saveData === true || c?.type === "cellular" || c?.type === "wimax") return false;
      // A phone that does not say what it is on may well be on mobile data.
      return c?.type === "wifi" || c?.type === "ethernet" || !/Android|iPhone|iPad|Mobile/.test(agent);
    },
  };
}
