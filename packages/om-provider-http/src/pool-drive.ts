// SPDX-License-Identifier: MPL-2.0
// The person's Google Drive as a store of the storage pool (ADR-0428). OM asks for `drive.file` only, so it sees the files it
// made and nothing else. Objects are files named as Core names them, in one folder. The access token lasts an hour and is
// given by the caller; an expired one reads as `unauthorized`.
import type { BlobStore } from "@om/core-wasm";
import { PoolStoreError } from "./pool-beacon";

const FOLDER = "OM storage";
const FOLDER_TYPE = "application/vnd.google-apps.folder";
const NAME = /^pool\/[0-9a-f]{64}\/(list|piece)\/[0-9a-f]+$/;
const MAX_PAGES = 100;

export interface DriveStoreOptions {
  readonly token: string;
  readonly fetch?: typeof fetch;
  /** Google's API origin, from the app's configuration. */
  readonly api: string;
  readonly timeoutMs?: number;
}

interface DriveFile {
  readonly id: string;
  readonly name: string;
}

async function failure(res: Response): Promise<PoolStoreError> {
  if (res.status === 401) return new PoolStoreError("unauthorized");
  if (res.status === 403) {
    const text = await res.text().catch(() => "");
    return new PoolStoreError(text.includes("storageQuotaExceeded") ? "full" : "unavailable");
  }
  return new PoolStoreError("unavailable");
}

function caller(opts: DriveStoreOptions) {
  const send = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  return async (url: string, init: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: Uint8Array | string } = {}, allow404 = false): Promise<Response> => {
    let res: Response;
    try {
      res = await send(url, {
        method: init.method ?? "GET",
        headers: { ...init.headers, authorization: `Bearer ${opts.token}` },
        ...(init.body === undefined ? {} : { body: init.body as BodyInit }),
        credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", mode: "cors",
        signal: AbortSignal.timeout((opts.timeoutMs ?? 30_000) + Math.ceil((typeof init.body === "object" ? init.body.length : 16 * 1024 * 1024) / 16)),
      });
    } catch {
      throw new PoolStoreError("unavailable");
    }
    if (res.ok || (allow404 && res.status === 404)) return res;
    throw await failure(res);
  };
}

/** Which Google account the token is for: an id of Google's own, never the address. */
export async function driveAccount(opts: DriveStoreOptions): Promise<string> {
  const res = await caller(opts)(`${opts.api}/drive/v3/about?fields=user(permissionId)`);
  const id = ((await res.json()) as { user?: { permissionId?: unknown } }).user?.permissionId;
  if (typeof id !== "string" || !/^[0-9A-Za-z_-]+$/.test(id)) throw new PoolStoreError("unavailable");
  return id;
}

export function createDrivePoolStore(opts: DriveStoreOptions): BlobStore {
  const call = caller(opts);
  const { api } = opts;
  /** name -> file ids (two devices can make the same name twice). Filled by listing; kept current by this store's writes. */
  const known = new Map<string, string[]>();
  let folder: Promise<string> | undefined;

  async function search(q: string): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ q, pageSize: "1000", fields: "nextPageToken,files(id,name)", spaces: "drive", ...(token ? { pageToken: token } : {}) });
      const body = (await (await call(`${api}/drive/v3/files?${query.toString()}`)).json()) as { files?: DriveFile[]; nextPageToken?: string };
      out.push(...(body.files ?? []).filter((f) => typeof f.id === "string" && typeof f.name === "string"));
      token = body.nextPageToken;
      if (token === undefined) return out;
    }
    throw new PoolStoreError("unavailable");
  }

  /** Every object OM keeps here. */
  async function all(): Promise<string[]> {
    const files = await search(`trashed = false and mimeType != '${FOLDER_TYPE}'`);
    known.clear();
    for (const f of files) if (NAME.test(f.name)) known.set(f.name, [...(known.get(f.name) ?? []), f.id]);
    return [...known.keys()];
  }

  async function idsOf(name: string): Promise<string[]> {
    if (!NAME.test(name)) throw new PoolStoreError("unavailable");
    const had = known.get(name);
    if (had) return had;
    const ids = (await search(`trashed = false and name = '${name}'`)).map((f) => f.id);
    if (ids.length > 0) known.set(name, ids);
    return ids;
  }

  const folderId = (): Promise<string> =>
    (folder ??= (async () => {
      const found = await search(`trashed = false and mimeType = '${FOLDER_TYPE}' and name = '${FOLDER}'`);
      if (found[0]) return found[0].id;
      const res = await call(`${api}/drive/v3/files?fields=id`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: FOLDER, mimeType: FOLDER_TYPE }) });
      return ((await res.json()) as { id: string }).id;
    })().catch((e: unknown) => {
      folder = undefined;
      throw e;
    }));

  return {
    async put(name, bytes) {
      const [existing] = await idsOf(name);
      // Resumable upload: the only kind that takes an object larger than 5 MB.
      const start = await call(
        existing === undefined ? `${api}/upload/drive/v3/files?uploadType=resumable&fields=id` : `${api}/upload/drive/v3/files/${existing}?uploadType=resumable&fields=id`,
        {
          method: existing === undefined ? "POST" : "PATCH",
          headers: { "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "application/octet-stream" },
          body: JSON.stringify(existing === undefined ? { name, parents: [await folderId()] } : {}),
        },
      );
      const session = start.headers.get("location");
      // The session address comes from Google's answer; the token goes nowhere else.
      if (!session || new URL(session).origin !== new URL(api).origin) throw new PoolStoreError("unavailable");
      const done = await call(session, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: bytes });
      const id = ((await done.json()) as { id?: unknown }).id;
      if (typeof id !== "string") throw new PoolStoreError("unavailable");
      known.set(name, existing === undefined ? [id] : (known.get(name) ?? [id]));
    },
    async get(name) {
      for (const id of await idsOf(name)) {
        const res = await call(`${api}/drive/v3/files/${id}?alt=media`, {}, true);
        if (res.status !== 404) return new Uint8Array(await res.arrayBuffer());
      }
      known.delete(name);
      return null;
    },
    async delete(name) {
      for (const id of await idsOf(name)) await call(`${api}/drive/v3/files/${id}`, { method: "DELETE" }, true);
      known.delete(name);
    },
    async list(prefix) {
      return (await all()).filter((n) => n.startsWith(prefix));
    },
    async pools() {
      return [...new Set((await all()).flatMap((n) => /^pool\/([0-9a-f]{64})\/list\//.exec(n)?.[1] ?? []))];
    },
  };
}
