// SPDX-License-Identifier: MPL-2.0
// What channels keep on this device (ADR-0365, amendment on the app), in the identity's vault-sealed store under `ui/`: never sent
// anywhere, never synced or backed up. One record per channel, and the pages of its logs as the Beacon holds them, which are also the
// tails the next upload builds on.
import type { EncryptedKv } from "@om/platform-api";

const PREFIX = "ui/channels/";

export interface OwnRecord {
  readonly beacon: string;
  /** The control log has been uploaded at least once, so a Beacon without it has lost or deleted the channel. */
  readonly sent: boolean;
  readonly deleting?: boolean;
  /** When posters' logs were last asked for, ms (ADR-0444). */
  readonly checkedAt?: number;
  /** How many of the posters' posts the owner has had on screen. */
  readonly seen?: number;
  /** This channel's own choice about alerts for posters' posts; absent: the setting. */
  readonly alerts?: boolean | undefined;
  /** As last read from the Beacon: how many follow, and the names of those who show one. */
  readonly followers?: { readonly count: number; readonly names: readonly string[] } | undefined;
}

export interface FollowRecord {
  readonly pin: string;
  readonly beacon: string;
  readonly name: string;
  readonly description: string;
  readonly discussion?: string | undefined;
  /** Posts read on this device (the last-read position). */
  readonly read: number;
  /** When the Beacon was last asked, ms. */
  readonly checkedAt: number;
  /** This device's standing as a poster when last read (ADR-0444). */
  readonly posting?: "waiting" | "listed" | "full" | "removed" | undefined;
  /** This channel's own choices; absent: the setting. */
  readonly alerts?: boolean | undefined;
  readonly showName?: boolean | undefined;
  /** This device's entry among the channel's followers: its id, when it was last kept and the name sealed in it. */
  readonly follower?: { readonly id: string; readonly at: number; readonly name: string } | undefined;
  /** The logs as last read, each with its Beacon, for alerts. */
  readonly logs?: readonly { readonly log: string; readonly base: string }[] | undefined;
}

export interface ChannelStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** The keys under `prefix`, without it. */
  keys(prefix: string): Promise<readonly string[]>;
  page(id: string, log: string, n: number): Promise<Uint8Array | undefined>;
  putPage(id: string, log: string, n: number, bytes: Uint8Array): Promise<void>;
  deletePage(id: string, log: string, n: number): Promise<void>;
  /** The highest page kept of a log, or -1. */
  lastPage(id: string, log: string): Promise<number>;
  deletePages(id: string): Promise<void>;
}

export function createChannelStorage(kv: EncryptedKv): ChannelStorage {
  const fail = (): never => { throw new Error("channel storage failed"); };
  const read = async (key: string): Promise<Uint8Array | undefined> => {
    const r = await kv.get(PREFIX + key);
    return r.ok ? r.value : fail();
  };
  const write = async (key: string, value: Uint8Array): Promise<void> => { if (!(await kv.put(PREFIX + key, value)).ok) fail(); };
  const remove = async (key: string): Promise<void> => { if (!(await kv.delete(PREFIX + key)).ok) fail(); };
  const keys = async (prefix: string): Promise<readonly string[]> => {
    const r = await kv.list();
    if (!r.ok) return r.reason === "not_found" ? [] : fail();
    return r.keys.filter((k) => k.startsWith(PREFIX + prefix)).map((k) => k.slice(PREFIX.length + prefix.length));
  };
  return {
    async get<T>(key: string) {
      const bytes = await read(key);
      if (bytes === undefined) return undefined;
      try { return JSON.parse(new TextDecoder().decode(bytes)) as T; } catch { return undefined; }
    },
    put: (key, value) => write(key, new TextEncoder().encode(JSON.stringify(value))),
    delete: remove,
    keys,
    page: (id, log, n) => read(`page/${id}/${log}/${String(n)}`),
    putPage: (id, log, n, bytes) => write(`page/${id}/${log}/${String(n)}`, bytes),
    deletePage: (id, log, n) => remove(`page/${id}/${log}/${String(n)}`),
    lastPage: async (id, log) => (await keys(`page/${id}/${log}/`)).reduce((max, k) => Math.max(max, Number(k)), -1),
    deletePages: async (id) => { for (const k of await keys(`page/${id}/`)) await remove(`page/${id}/${k}`); },
  };
}
