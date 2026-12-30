// SPDX-License-Identifier: MPL-2.0
// Client of a channel's publication mirror (feature om.publication.mirror.v1, ADR-0365, home-api.md section 9). Log entries are
// opaque bytes: Core makes and verifies them, and this client only cuts them into pages and carries them. A reader needs the Home's
// address alone and sends nothing about itself. The owner's admission and the publish capability are sent only on writes and deletes.
import {
  ADMISSION_HEADER, FEATURES, PUBLICATION_CAP_BYTES, PUBLICATION_PAGE_MAX_BYTES, PUBLICATION_PAGE_TYPE, concat, decodePublicationPage,
  encodePublicationEntry, equalBytes, followerPath, followersPath, fromBase64Url, publicationLogPath, publicationPagePath, publicationPath, toBase64Url,
  decode, Obj, type HomeErrorName, type PublicationLog,
} from "@om/home-wire";
import type { ProviderConfig } from "./config";
import { exchange, type HttpOptions } from "./http";

export interface PublicationOptions {
  readonly config: ProviderConfig;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /** The owner's admission secret for THIS Home (om.admission.v1); sent only to write and delete. A reader has none. */
  readonly admission?: Uint8Array;
}

/**
 * `home`: a typed Home answer (`quota` when held or full, `rate_limited`, `stale_generation` when the Home's page is not the one this
 * write was built on, `revoked` after a delete). `network` and `gateway`: the outcome is unknown; the same call may be made again.
 */
export type PublicationFailure =
  | { readonly kind: "home"; readonly name: HomeErrorName | "unknown"; readonly retryable: boolean; readonly retryAfterSeconds?: number; /** Of a `quota`: which limit (`quotaDetail`; 3 a free-use hold, 4 storage, so a full channel). */ readonly quotaClass?: number }
  | { readonly kind: "network" }
  | { readonly kind: "gateway"; readonly status: number };
export type PublicationResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: PublicationFailure };

/** A log's last page as the Home holds it; an empty log is page 0 with no bytes. */
export interface PublicationTail { readonly page: number; readonly bytes: Uint8Array }
export const EMPTY_PUBLICATION_LOG: PublicationTail = { page: 0, bytes: new Uint8Array(0) };

export type PublicationRead =
  | { readonly kind: "page"; readonly entries: readonly Uint8Array[]; readonly bytes: Uint8Array; readonly etag: string }
  | { readonly kind: "unchanged" };

export interface PublicationClient {
  readonly baseUrl: string;
  /** `no`: this Home, for example an older one, cannot host or serve a channel. `unreachable`: it did not say. */
  supported(): Promise<"yes" | "no" | "unreachable">;
  /** One page. `etag` is the one an earlier read of the same page returned. A page that does not exist is `not_found`. */
  readPage(id: Uint8Array, log: PublicationLog, page: number, etag?: string): Promise<PublicationResult<PublicationRead>>;
  /** The last page of a log, reading forward from `from` (a page known to exist, or 0). */
  readTail(id: Uint8Array, log: PublicationLog, from?: number): Promise<PublicationResult<PublicationTail>>;
  /**
   * Adds entries, in order, after `tail` and returns the new tail, which the caller keeps for the next append. Entries the tail already
   * ends with are not added twice, and the same call with the same arguments writes the same pages, so it is safe to repeat.
   */
  append(id: Uint8Array, publishCap: Uint8Array, log: PublicationLog, entries: readonly Uint8Array[], tail?: PublicationTail): Promise<PublicationResult<PublicationTail>>;
  /** Removes the channel from the Home for good: its id cannot be used again. Idempotent. */
  remove(id: Uint8Array, publishCap: Uint8Array): Promise<PublicationResult<undefined>>;
  /** Removes one log (a photo). A Beacon from before this answers `not_found` and keeps it. Idempotent. */
  removeLog(id: Uint8Array, publishCap: Uint8Array, log: Uint8Array): Promise<PublicationResult<undefined>>;
  /** Keeps or renews this device's entry among a channel's followers (ADR-0365 amendment). `sealed` is empty, or a name only the owner can read. */
  follow(id: Uint8Array, follower: Uint8Array, sealed: Uint8Array): Promise<PublicationResult<undefined>>;
  unfollow(id: Uint8Array, follower: Uint8Array): Promise<PublicationResult<undefined>>;
  /** The owner's view: how many follow, and the sealed names of those who gave one. */
  followers(id: Uint8Array, publishCap: Uint8Array): Promise<PublicationResult<Followers>>;
}

export interface Followers {
  readonly count: number;
  readonly named: readonly { readonly follower: Uint8Array; readonly sealed: Uint8Array }[];
}

const MAX_CAPABILITIES_REPLY = 64 * 1024;
const MAX_ERROR_REPLY = 8 * 1024;
const MAX_FOLLOWERS_REPLY = 2 * 1024 * 1024;
/** The limit a `quota` answer names; nothing when the Beacon sent no readable detail. */
function quotaClassOf(e: { readonly name: string; readonly detail?: Uint8Array }): { readonly quotaClass?: number } {
  if (e.name !== "quota" || e.detail === undefined) return {};
  try { return { quotaClass: new Obj(decode(e.detail)).uint(0) }; } catch { return {}; }
}
const INVALID: PublicationFailure = { kind: "home", name: "invalid_request", retryable: false };

/** The pages to write (number and whole bytes) to put `entries` after `tail`, and the tail that results. Throws on an unreadable tail or an entry too large for a page. */
function paginate(tail: PublicationTail, entries: readonly Uint8Array[]): { readonly writes: readonly PublicationTail[]; readonly tail: PublicationTail } {
  const have = decodePublicationPage(tail.bytes);
  let skip = Math.min(have.length, entries.length);
  while (skip > 0 && !entries.slice(0, skip).every((e, i) => equalBytes(e, have[have.length - skip + i] as Uint8Array))) skip--;
  const writes: PublicationTail[] = [];
  let page = tail.page;
  let bytes = tail.bytes;
  let grew = false;
  for (const entry of entries.slice(skip)) {
    const next = encodePublicationEntry(entry);
    if (bytes.length + next.length > PUBLICATION_PAGE_MAX_BYTES) {
      if (grew) writes.push({ page, bytes });
      page += 1;
      bytes = new Uint8Array(0);
    }
    bytes = concat(bytes, next);
    grew = true;
  }
  if (grew) writes.push({ page, bytes });
  return { writes, tail: { page, bytes } };
}

export function createPublicationClient(opts: PublicationOptions): PublicationClient {
  const base = opts.config.baseUrl;
  const http: HttpOptions = { fetch: opts.fetch ?? ((...a) => fetch(...a)), timeoutMs: opts.timeoutMs ?? 20_000 }; // no admission here: it is attached by hand, to writes and deletes only
  const owner: Record<string, string> = opts.admission === undefined ? {} : { [ADMISSION_HEADER]: toBase64Url(opts.admission) };

  const failed = (r: Exclude<Awaited<ReturnType<typeof exchange>>, { kind: "ok" }>): { readonly ok: false; readonly failure: PublicationFailure } => {
    if (r.kind !== "home") return { ok: false, failure: r.kind === "network" ? { kind: "network" } : { kind: "gateway", status: r.status } };
    const e = r.error;
    return { ok: false, failure: { kind: "home", name: e.name, retryable: e.retryable, ...(e.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: e.retryAfterSeconds }), ...quotaClassOf(e) } };
  };

  async function readPage(id: Uint8Array, log: PublicationLog, page: number, etag?: string): Promise<PublicationResult<PublicationRead>> {
    let path: string;
    try { path = publicationPagePath(id, log, page); } catch { return { ok: false, failure: INVALID }; }
    const r = await exchange(http, `${base}${path}`, { method: "GET", maxReplyBytes: PUBLICATION_PAGE_MAX_BYTES, ...(etag === undefined ? {} : { headers: { "if-none-match": `"${etag}"` } }) });
    if (r.kind === "gateway" && r.status === 304 && etag !== undefined) return { ok: true, value: { kind: "unchanged" } };
    if (r.kind !== "ok") return failed(r);
    const tag = /^"([A-Za-z0-9_-]{43})"$/.exec((r.headers.get("etag") ?? "").trim())?.[1];
    try {
      if (tag !== undefined) return { ok: true, value: { kind: "page", entries: decodePublicationPage(r.body), bytes: r.body.slice(), etag: tag } };
    } catch { /* falls through */ }
    // A success that is not a page of this log is not the Home's answer.
    return { ok: false, failure: { kind: "gateway", status: r.status } };
  }

  async function erase(at: () => string, publishCap: Uint8Array): Promise<PublicationResult<undefined>> {
    let path: string;
    try { path = at(); } catch { return { ok: false, failure: INVALID }; }
    if (publishCap.length !== PUBLICATION_CAP_BYTES) return { ok: false, failure: INVALID };
    const r = await exchange(http, `${base}${path}`, { method: "DELETE", bearer: publishCap, maxReplyBytes: MAX_ERROR_REPLY, headers: owner });
    return r.kind === "ok" ? { ok: true, value: undefined } : failed(r);
  }

  return {
    baseUrl: base,
    readPage,

    async supported() {
      const r = await exchange(http, `${base}/.well-known/om-provider-capabilities`, { method: "GET", maxReplyBytes: MAX_CAPABILITIES_REPLY });
      if (r.kind !== "ok") return "unreachable";
      try {
        const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(r.body)) as { features?: unknown } | null;
        const features = doc?.features;
        return Array.isArray(features) ? (features.includes(FEATURES.publicationMirror) ? "yes" : "no") : "unreachable";
      } catch { return "unreachable"; }
    },

    async readTail(id, log, from = 0) {
      let tail: PublicationTail = EMPTY_PUBLICATION_LOG;
      for (let page = from; ; page++) {
        const r = await readPage(id, log, page);
        if (!r.ok) {
          const end = r.failure.kind === "home" && r.failure.name === "not_found" && (page > from || from === 0);
          return end ? { ok: true, value: tail } : r;
        }
        if (r.value.kind === "page") tail = { page, bytes: r.value.bytes };
      }
    },

    async append(id, publishCap, log, entries, tail = EMPTY_PUBLICATION_LOG) {
      if (publishCap.length !== PUBLICATION_CAP_BYTES) return { ok: false, failure: INVALID };
      let plan: ReturnType<typeof paginate>;
      let paths: string[];
      try {
        plan = paginate(tail, entries);
        paths = plan.writes.map((w) => publicationPagePath(id, log, w.page));
      } catch { return { ok: false, failure: INVALID }; }
      for (const [i, w] of plan.writes.entries()) {
        const r = await exchange(http, `${base}${paths[i] as string}`, { method: "PUT", body: w.bytes, bearer: publishCap, maxReplyBytes: MAX_ERROR_REPLY, headers: { "content-type": PUBLICATION_PAGE_TYPE, ...owner } });
        if (r.kind !== "ok") return failed(r);
      }
      return { ok: true, value: plan.tail };
    },

    remove: (id, publishCap) => erase(() => publicationPath(id), publishCap),
    removeLog: (id, publishCap, log) => erase(() => publicationLogPath(id, log), publishCap),
    async follow(id, follower, sealed) {
      let path: string;
      try { path = followerPath(id, follower); } catch { return { ok: false, failure: INVALID }; }
      const r = await exchange(http, `${base}${path}`, { method: "PUT", body: sealed, maxReplyBytes: MAX_ERROR_REPLY, headers: { "content-type": "application/octet-stream" } });
      return r.kind === "ok" ? { ok: true, value: undefined } : failed(r);
    },

    async unfollow(id, follower) {
      let path: string;
      try { path = followerPath(id, follower); } catch { return { ok: false, failure: INVALID }; }
      const r = await exchange(http, `${base}${path}`, { method: "DELETE", maxReplyBytes: MAX_ERROR_REPLY });
      return r.kind === "ok" ? { ok: true, value: undefined } : failed(r);
    },

    async followers(id, publishCap) {
      if (publishCap.length !== PUBLICATION_CAP_BYTES) return { ok: false, failure: INVALID };
      const r = await exchange(http, `${base}${followersPath(id)}`, { method: "GET", bearer: publishCap, maxReplyBytes: MAX_FOLLOWERS_REPLY, headers: owner });
      if (r.kind !== "ok") return failed(r);
      try {
        const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(r.body)) as { count?: unknown; named?: unknown };
        const { count, named } = doc;
        if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0 && Array.isArray(named)) {
          return { ok: true, value: { count, named: (named as unknown[]).map((n) => { const [f, sealed] = n as [string, string]; return { follower: fromBase64Url(f), sealed: fromBase64Url(sealed) }; }) } };
        }
      } catch { /* falls through */ }
      return { ok: false, failure: { kind: "gateway", status: r.status } };
    },
  };
}
