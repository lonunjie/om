// SPDX-License-Identifier: MPL-2.0
// Channel watch (om.relay.watch.v1, ADR-0365 amendment 2026-12-30). A device asks its OWN Home to look at some channel pages on other
// Homes from time to time, and to send the device's push endpoint an empty push (ADR-0210) when one has grown. The Home learns which
// public channel pages its owner cares about; the watched Homes see a request from this Home. Nothing else is sent.
import { PUBLICATION_PAGE_MAX_INDEX } from "./publication";

export const WATCH_FEATURE = "om.relay.watch.v1";
export const WATCH_PATH = "/v1/push/watch";

export const WATCH_LIMITS = {
  /** Pages one registration may name. */
  perDevice: 48,
  /** Largest registration body, bytes. */
  maxBodyBytes: 16 * 1024,
} as const;

export interface Watch {
  /** The watched Home's base address. */
  readonly base: string;
  /** PublicationID, 64 lowercase hex. */
  readonly publication: string;
  /** `"control"` or the key reference of a posts log, 64 lowercase hex. */
  readonly log: string;
  readonly page: number;
  /** The ETag of the page as the device has it; absent: the page did not exist. */
  readonly etag?: string | undefined;
  /** The page is large enough that a further one may follow. */
  readonly more?: boolean | undefined;
}

export interface WatchRequest { readonly endpoint: string; readonly watches: readonly Watch[] }

const HEX64 = /^[0-9a-f]{64}$/;
const ETAG = /^[A-Za-z0-9_-]{43}$/;

function parseWatch(v: unknown): Watch | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const { base, publication, log, page, etag, more } = o;
  if (typeof base !== "string" || base.length === 0 || base.length > 512 || typeof publication !== "string" || !HEX64.test(publication)) return undefined;
  if (typeof log !== "string" || (log !== "control" && !HEX64.test(log))) return undefined;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0 || page >= PUBLICATION_PAGE_MAX_INDEX) return undefined;
  if (etag !== undefined && (typeof etag !== "string" || !ETAG.test(etag))) return undefined;
  if (more !== undefined && typeof more !== "boolean") return undefined;
  return { base, publication, log, page, ...(etag === undefined ? {} : { etag }), ...(more === true ? { more } : {}) };
}

/** `{"endpoint": …, "watches": […]}`. An empty list ends the watch. */
export function parseWatchRequest(text: string): WatchRequest | undefined {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return undefined; }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const { endpoint, watches } = v as Record<string, unknown>;
  if (typeof endpoint !== "string" || endpoint.length === 0 || !Array.isArray(watches) || watches.length > WATCH_LIMITS.perDevice) return undefined;
  const out: Watch[] = [];
  for (const w of watches) {
    const parsed = parseWatch(w);
    if (parsed === undefined) return undefined;
    out.push(parsed);
  }
  return { endpoint, watches: out };
}

/**
 * The one other place (with the push endpoint) where a request could turn a Home into something that calls arbitrary addresses. A
 * watched base is https on the default port, with no credentials, query or fragment and a public-looking name (not an address).
 * `loopback` is for tests only. Returns the normal form without a trailing slash, or undefined.
 */
export function checkWatchBase(base: string, loopback = false): string | undefined {
  let u: URL;
  try { u = new URL(base); } catch { return undefined; }
  if (u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "" || base.includes("#") || base.includes("?")) return undefined;
  const normal = `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  const host = u.hostname.toLowerCase();
  if (loopback && u.protocol === "http:" && host === "127.0.0.1") return normal;
  if (u.protocol !== "https:" || u.port !== "" || !host.includes(".") || host.endsWith(".") || host.startsWith("[") || /^[0-9.]+$/.test(host)) return undefined;
  return /\.(localhost|local|internal|home\.arpa|invalid)$/.test(host) ? undefined : normal;
}
