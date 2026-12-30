// SPDX-License-Identifier: AGPL-3.0-or-later
// Optional feature om.publication.mirror.v1 (ADR-0365 decision 5): the pages of the append-only logs of the owner's channels, in one
// SQLite Durable Object for the whole Home, so that the channel count has one view. The Home treats page bytes as opaque: it parses
// nothing, verifies no signature and is never authority for them. It enforces only shape: a publication's first write claims it for
// one publish capability (stored as a hash), each log is claimed by the capability that first wrote it, only a log's last page may
// change and only by growing, and a deleted publication stays as a tombstone so its id cannot be claimed again. A new `posts` log may
// be claimed by another capability, so that a person's second device can post beside the first (ADR-0444 amendment 2026-12-30): every
// writer here already holds the owner's admission, which only this person's devices do. The Worker admits the owner before a write or delete reaches this object; a read
// carries no capability and no identifier, and nothing about a reader is stored.
import { DurableObject } from "cloudflare:workers";
import { HomeError, equalBytes, quotaDetail, sha256, toBase64Url } from "@om/home-wire";
import type { Env } from "./env";
import { LIMITS } from "./limits";
import { all, one, run, metered } from "./sql";
import { capHash, nowSeconds, reply, takeToken, type Reply } from "./util";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS publications (id BLOB PRIMARY KEY, owner_hash TEXT NOT NULL, len INTEGER NOT NULL, deleted INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pages (id BLOB NOT NULL, log TEXT NOT NULL, page INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (id, log, page));
CREATE TABLE IF NOT EXISTS log_claims (id BLOB NOT NULL, log TEXT NOT NULL, owner_hash TEXT NOT NULL, PRIMARY KEY (id, log));
`;

interface PublicationRow { owner_hash: string; len: number; deleted: number }

const startsWith = (long: Uint8Array, short: Uint8Array): boolean => long.length >= short.length && equalBytes(long.subarray(0, short.length), short);

export class PublicationMirror extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  /** Read buckets by publication, in memory only: a read writes no row, and an evicted object starts full again. */
  private readonly reads = new Map<string, { tokens: number; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = metered(ctx, env).sql;
    this.sql.exec(SCHEMA);
  }

  private publication(id: Uint8Array): PublicationRow | undefined {
    return one<PublicationRow>(this.sql, "SELECT owner_hash, len, deleted FROM publications WHERE id = ?", id);
  }

  private page(id: Uint8Array, log: string, page: number): Uint8Array | undefined {
    const row = one<{ bytes: ArrayBuffer }>(this.sql, "SELECT bytes FROM pages WHERE id = ? AND log = ? AND page = ?", id, log, page);
    return row === undefined ? undefined : new Uint8Array(row.bytes);
  }

  /**
   * Writes one page. The same bytes again, or a leading part of what is stored, succeed and change nothing (a retry). The last page of a
   * log may grow; a new page must be the next one. Anything else is `stale_generation`. The value is the stored page's SHA-256.
   */
  put(id: Uint8Array, log: string, page: number, cap: Uint8Array, bytes: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const owner = await capHash(cap);
      // Nothing is awaited from here to the write, so no other request can come between the checks and it.
      const pub = this.publication(id);
      if (pub?.deleted === 1) throw new HomeError("revoked");
      // A log written before claims were kept belongs to the publication's first capability.
      const claim = this.logClaim(id, log) ?? (this.page(id, log, 0) === undefined ? undefined : pub?.owner_hash);
      if (claim !== undefined ? claim !== owner : log === "control" && pub !== undefined && pub.owner_hash !== owner) throw new HomeError("unauthorized");
      const stored = this.page(id, log, page);
      if (stored !== undefined && startsWith(stored, bytes)) return sha256(stored);
      const last = one<{ p: number | null }>(this.sql, "SELECT MAX(page) AS p FROM pages WHERE id = ? AND log = ?", id, log)?.p ?? -1;
      if (stored === undefined ? page !== last + 1 : page !== last || !startsWith(bytes, stored)) throw new HomeError("stale_generation");
      if (pub === undefined && all(this.sql, "SELECT 1 FROM publications WHERE deleted = 0").length >= LIMITS.maxPublications) throw new HomeError("quota", { detail: quotaDetail(4, this.env.OM_HARD_FREE_TIER === "1") });
      const len = (pub?.len ?? 0) + bytes.length - (stored?.length ?? 0);
      if (len > LIMITS.maxPublicationBytes) throw new HomeError("quota", { detail: quotaDetail(4, this.env.OM_HARD_FREE_TIER === "1") });
      this.ctx.storage.transactionSync(() => {
        run(this.sql, "INSERT INTO publications (id, owner_hash, len, deleted) VALUES (?, ?, ?, 0) ON CONFLICT(id) DO UPDATE SET len = excluded.len", id, owner, len);
        run(this.sql, "INSERT OR REPLACE INTO pages (id, log, page, bytes) VALUES (?, ?, ?, ?)", id, log, page, bytes);
        run(this.sql, "INSERT OR IGNORE INTO log_claims (id, log, owner_hash) VALUES (?, ?, ?)", id, log, owner);
      });
      return sha256(bytes);
    });
  }

  private logClaim(id: Uint8Array, log: string): string | undefined {
    return one<{ owner_hash: string }>(this.sql, "SELECT owner_hash FROM log_claims WHERE id = ? AND log = ?", id, log)?.owner_hash;
  }

  /** Public read. An absent and a deleted publication are both `not_found`. */
  get(id: Uint8Array, log: string, page: number): Promise<Reply> {
    return reply(() => {
      const bytes = this.page(id, log, page);
      const key = toBase64Url(id);
      if (bytes === undefined && this.publication(id)?.deleted !== 0) throw new HomeError("not_found");
      const now = nowSeconds();
      const bucket = this.reads.get(key) ?? { tokens: LIMITS.publicationReadBurst, at: now };
      const t = takeToken(bucket.tokens, bucket.at, now, LIMITS.publicationReadBurst, LIMITS.publicationReadRefillPerSecond);
      this.reads.set(key, { tokens: t.tokens, at: now });
      if (!t.allowed) throw new HomeError("rate_limited", { retryAfterSeconds: t.waitSeconds });
      if (bytes === undefined) throw new HomeError("not_found");
      return Promise.resolve(bytes);
    });
  }

  /** Removes every page and leaves the tombstone; also for an id nothing was written to yet. Idempotent. */
  remove(id: Uint8Array, cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const owner = await capHash(cap);
      const pub = this.publication(id);
      const claimed = pub === undefined || pub.owner_hash === owner || one(this.sql, "SELECT 1 AS n FROM log_claims WHERE id = ? AND owner_hash = ?", id, owner) !== undefined;
      if (!claimed) throw new HomeError("unauthorized");
      this.ctx.storage.transactionSync(() => {
        run(this.sql, "DELETE FROM pages WHERE id = ?", id);
        run(this.sql, "DELETE FROM log_claims WHERE id = ?", id);
        run(this.sql, "INSERT INTO publications (id, owner_hash, len, deleted) VALUES (?, ?, 0, 1) ON CONFLICT(id) DO UPDATE SET len = 0, deleted = 1", id, owner);
      });
      this.reads.delete(toBase64Url(id));
      return new Uint8Array(0);
    });
  }
}
