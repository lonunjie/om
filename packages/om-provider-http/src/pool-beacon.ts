// SPDX-License-Identifier: MPL-2.0
// The owner's Beacon as a store of their storage pool (ADR-0419, ADR-0425; home-api.md section 11): kept sealed objects in
// their own bucket, reached with the admission this device already holds, so the app keeps no new key.
import type { BlobStore } from "@om/core-wasm";
import { exchange, type Exchange, type HttpOptions } from "./http";

/** `full`: a cap of the store. `unauthorized`: the key or admission is not accepted. `unavailable`: try again later. */
export type PoolStoreFailure = "full" | "unauthorized" | "unavailable";

export class PoolStoreError extends Error {
  constructor(readonly failure: PoolStoreFailure) {
    super(`pool store: ${failure}`);
  }
}

const failureOf = (res: Exclude<Exchange, { kind: "ok" }>): PoolStoreError =>
  new PoolStoreError(res.kind !== "home" ? "unavailable" : res.error.name === "quota" || res.error.name === "payload_too_large" ? "full" : res.error.name === "unauthorized" || res.error.name === "admission_denied" ? "unauthorized" : "unavailable");

/** Core's object names are `pool/<64 hex>/(list|piece)/<hex>`, which are the Beacon's own paths under `/v1/`. */
const NAME = /^pool\/[0-9a-f]{64}\/(list|piece)\/[0-9a-f]+$/;
const PREFIX = /^pool\/[0-9a-f]{64}\/(list|piece)\/$/;
/** The largest object a pool holds (a sealed piece of a large file). */
const MAX_OBJECT = 16 * 1024 * 1024;
const MAX_LISTING = 4 * 1024 * 1024;

export function createBeaconPoolStore(opts: { readonly baseUrl: string; readonly admission: Uint8Array; readonly fetch?: typeof fetch; readonly timeoutMs?: number }): BlobStore {
  const http: HttpOptions = { fetch: opts.fetch ?? ((...a) => fetch(...a)), timeoutMs: opts.timeoutMs ?? 20_000, admission: opts.admission };
  const base = `${opts.baseUrl}/v1/`;
  const url = (name: string, pattern: RegExp): string => {
    if (!pattern.test(name)) throw new PoolStoreError("unavailable");
    return base + name;
  };
  const json = async (path: string): Promise<Record<string, unknown>> => {
    const res = await exchange(http, path, { method: "GET", maxReplyBytes: MAX_LISTING });
    if (res.kind !== "ok") throw failureOf(res);
    return JSON.parse(new TextDecoder().decode(res.body)) as Record<string, unknown>;
  };
  return {
    async put(name, bytes) {
      const res = await exchange(http, url(name, NAME), { method: "PUT", body: bytes, headers: { "content-type": "application/octet-stream" }, fileBytes: bytes.length });
      if (res.kind !== "ok") throw failureOf(res);
    },
    async get(name) {
      const res = await exchange(http, url(name, NAME), { method: "GET", maxReplyBytes: MAX_OBJECT, fileBytes: MAX_OBJECT });
      if (res.kind === "ok") return res.body;
      if (res.kind === "home" && res.error.name === "not_found") return null;
      throw failureOf(res);
    },
    async delete(name) {
      const res = await exchange(http, url(name, NAME), { method: "DELETE" });
      if (res.kind !== "ok") throw failureOf(res);
    },
    async list(prefix) {
      const listed = await json(url(prefix, PREFIX).replace(/\/$/, ""));
      const objects = Array.isArray(listed["objects"]) ? (listed["objects"] as { id?: unknown }[]) : [];
      return objects.flatMap((o) => (typeof o.id === "string" && /^[0-9a-f]+$/.test(o.id) ? [prefix + o.id] : []));
    },
    async pools() {
      const listed = await json(`${base}pool`);
      const pools = Array.isArray(listed["pools"]) ? (listed["pools"] as unknown[]) : [];
      return pools.filter((p): p is string => typeof p === "string" && /^[0-9a-f]{64}$/.test(p));
    },
  };
}
