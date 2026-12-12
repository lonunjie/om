// The list of identities (profiles) created in this browser, as opaque ids only. It is not secret and not the message
// database, so it lives in a tiny dedicated IndexedDB store (localStorage is banned by the lint policy). Labels and
// everything else come from Core after the profile's vault is unlocked.
import { asProfileId, type ProfileId } from "@om/platform-api";

const DB = "om-app-registry";
const STORE = "profiles";

function open(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = idb.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => { resolve(r.result); };
    r.onerror = () => { reject(new Error("registry unavailable")); };
  });
}

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => { resolve(); };
    tx.onerror = () => { reject(new Error("registry write failed")); };
    tx.onabort = () => { reject(new Error("registry write aborted")); };
  });

const request = <T,>(q: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    q.onsuccess = () => { resolve(q.result); };
    q.onerror = () => { reject(new Error("registry read failed")); };
  });

export interface ProfileRegistry {
  list(): Promise<readonly ProfileId[]>;
  add(profileId: ProfileId): Promise<void>;
  /** Forget an identity after it was deleted (ADR-0294). */
  remove(profileId: ProfileId): Promise<void>;
}

export function createProfileRegistry(idb: IDBFactory): ProfileRegistry {
  return {
    async list() {
      const db = await open(idb);
      try {
        const tx = db.transaction(STORE, "readonly");
        const store = tx.objectStore(STORE);
        const [keys, times] = await Promise.all([request(store.getAllKeys()), request(store.getAll())]);
        // Oldest first (the stored value is the creation time), so the first identity stays first after a reload; the id only breaks a tie.
        const rows = keys.flatMap((k, i) => (typeof k === "string" ? [{ id: k, at: typeof times[i] === "number" ? times[i] : 0 }] : []));
        rows.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        return rows.map((r) => asProfileId(r.id));
      } finally {
        db.close();
      }
    },
    async add(profileId) {
      const db = await open(idb);
      try {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put(Date.now(), profileId);
        await done(tx);
      } finally {
        db.close();
      }
    },
    async remove(profileId) {
      const db = await open(idb);
      try {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).delete(profileId);
        await done(tx);
      } finally {
        db.close();
      }
    },
  };
}
