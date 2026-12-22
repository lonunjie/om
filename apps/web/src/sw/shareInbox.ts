// The PWA share target (ADR-0364): the system posts what was shared to /share-target, the worker answers it itself, so nothing
// reaches any server, and keeps it in this origin's storage until the page takes it. Plaintext, one share at a time, gone once
// taken, cancelled or ten minutes old.
export const SHARE_PATH = "/share-target";
export const SHARE_MAX_FILES = 8;
export const SHARE_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const SHARE_KEEP_MS = 10 * 60 * 1000;

export interface ShareRecord {
  readonly title: string;
  readonly text: string;
  readonly url: string;
  readonly files: readonly File[];
  /** Files left out for being too many or too big. */
  readonly skipped: number;
  readonly at: number;
}

export interface ShareSlot {
  put(record: ShareRecord): Promise<void>;
  /** Reads and removes in one step. */
  take(): Promise<ShareRecord | undefined>;
}

const open = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open("om-share", 1);
    req.onupgradeneeded = () => { req.result.createObjectStore("inbox"); };
    req.onsuccess = () => { resolve(req.result); };
    req.onerror = () => { reject(req.error ?? new Error("idb open failed")); };
  });

const inStore = async <T>(f: (s: IDBObjectStore) => () => T): Promise<T> => {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction("inbox", "readwrite");
      const result = f(tx.objectStore("inbox"));
      tx.oncomplete = () => { resolve(result()); };
      tx.onerror = tx.onabort = () => { reject(tx.error ?? new Error("idb tx failed")); };
    });
  } finally {
    db.close();
  }
};

export const idbShareSlot: ShareSlot = {
  put: async (record) => { await inStore((s) => { s.put(record, "pending"); return () => undefined; }); },
  take: () => inStore((s) => {
    const read = s.get("pending");
    s.delete("pending");
    return () => read.result as ShareRecord | undefined;
  }),
};

/** Always lands the person in the app, whether or not the share could be kept. */
export async function receiveShare(request: Pick<Request, "formData">, slot: ShareSlot, now: number = Date.now()): Promise<Response> {
  try {
    const form = await request.formData();
    const word = (name: string): string => { const v = form.get(name); return typeof v === "string" ? v : ""; };
    const all = form.getAll("files").filter((v): v is File => typeof v !== "string" && v.size > 0);
    const files = all.filter((f) => f.size <= SHARE_MAX_FILE_BYTES).slice(0, SHARE_MAX_FILES);
    await slot.put({ title: word("title"), text: word("text"), url: word("url"), files, skipped: all.length - files.length, at: now });
  } catch { /* nothing kept: the app opens as usual */ }
  return new Response(null, { status: 303, headers: { Location: "/" } });
}
