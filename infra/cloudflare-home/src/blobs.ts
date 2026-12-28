// SPDX-License-Identifier: AGPL-3.0-or-later
// Optional feature om.blob.spool.v1: a bounded temporary spool of client-side-encrypted blobs in one SQLite Durable Object
// (STORAGE_AND_BLOB_ARCHITECTURE "Zero-payment personal bootstrap"; no R2, no card). The Home sees ciphertext, its length and
// a digest, never a key, a name, a type or an identity. Creating a blob needs the owner's admission (the Worker checks it
// before this object is reached), exactly as creating a queue does; the minted read capability then lets a peer fetch it.
//
// Two capabilities per blob, both stored only as hashes: the owner `blob_cap` the sender chose (read and delete) and a read
// `blob_cap` the Home derives from it with a per-spool secret (read only). Deriving rather than storing it makes a retried
// put return the same capability without keeping the capability itself anywhere.
import { DurableObject } from "cloudflare:workers";
import { HomeError, blobCiphertextDigest, concat, encodeBlobPutResponse, equalBytes, quotaDetail, toHex, utf8, type BlobPutRequest } from "@om/home-wire";
import type { Env } from "./env";
import { LIMITS, POOL_LIMITS, blobLimitsOf } from "./limits";
import { all, one, run, metered, type Metered } from "./sql";
import { capHash, fingerprint, nowSeconds, randomBytes, reply, type Reply } from "./util";

/** One row of a SQLite Durable Object must stay under 2 MB; blobs are stored in chunks of this size. */
const CHUNK = 1024 * 1024;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v);
CREATE TABLE IF NOT EXISTS blobs (id BLOB PRIMARY KEY, owner_hash TEXT NOT NULL, read_hash TEXT NOT NULL, len INTEGER NOT NULL, chunks INTEGER NOT NULL, digest BLOB NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chunks (id BLOB NOT NULL, idx INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (id, idx));
CREATE TABLE IF NOT EXISTS ops (request_id TEXT PRIMARY KEY, fp TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS uploads (id BLOB PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pool (key TEXT PRIMARY KEY, len INTEGER NOT NULL, done INTEGER NOT NULL);
`;

/** An object written to the bucket for a put that never finished is removed after this long. */
const UPLOAD_GRACE_SECONDS = 3600;
/** A row with no chunk in this database keeps its bytes in the owner's bucket, under its locator. */
const objectKey = (id: Uint8Array): string => `spool/${toHex(id)}`;

/** One kept object of the storage pool. The Worker has checked every part's form before it reaches this object. */
export interface PoolName { readonly pool: string; readonly kind: "list" | "piece"; readonly id: string }
const poolKey = (n: PoolName): string => `pool/${n.pool}/${n.kind}/${n.id}`;

interface BlobRow { id: Uint8Array; owner_hash: string; read_hash: string; len: number; chunks: number; digest: Uint8Array; expires_at: number }

export class BlobSpool extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly store: Metered;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = metered(ctx, env);
    this.sql = this.store.sql;
    this.sql.exec(SCHEMA);
  }

  private get hard(): boolean {
    return this.env.OM_HARD_FREE_TIER === "1";
  }

  /** The per-spool secret the read capabilities derive from; created on first use and never leaves this object. */
  private readSecret(): Uint8Array {
    const row = one<{ v: Uint8Array | null }>(this.sql, "SELECT v FROM meta WHERE k = 'spool_key'");
    if (row?.v) return new Uint8Array(row.v);
    const key = randomBytes(32);
    run(this.sql, "INSERT INTO meta (k, v) VALUES ('spool_key', ?)", key);
    return key;
  }

  private async readCapFor(id: Uint8Array, ownerHash: string): Promise<Uint8Array> {
    const k = await crypto.subtle.importKey("raw", this.readSecret(), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, concat(utf8("OM-BLOB-READ-CAP-v1"), id, utf8(ownerHash))));
    return concat(id, mac);
  }

  private usage(): { count: number; bytes: number } {
    const r = one<{ n: number; b: number | null }>(this.sql, "SELECT COUNT(*) AS n, SUM(len) AS b FROM blobs");
    return { count: r?.n ?? 0, bytes: r?.b ?? 0 };
  }

  private async purge(now: number): Promise<void> {
    const gone = all<{ id: Uint8Array }>(this.sql, "SELECT id FROM blobs WHERE chunks = 0 AND expires_at + ? < ?", LIMITS.skewSeconds, now)
      .concat(all<{ id: Uint8Array }>(this.sql, "SELECT id FROM uploads WHERE at + ? < ?", UPLOAD_GRACE_SECONDS, now));
    run(this.sql, "DELETE FROM chunks WHERE id IN (SELECT id FROM blobs WHERE expires_at + ? < ?)", LIMITS.skewSeconds, now);
    run(this.sql, "DELETE FROM blobs WHERE expires_at + ? < ?", LIMITS.skewSeconds, now);
    run(this.sql, "DELETE FROM ops WHERE expires_at < ?", now);
    run(this.sql, "DELETE FROM uploads WHERE at + ? < ?", UPLOAD_GRACE_SECONDS, now);
    await this.forget(gone.map((g) => new Uint8Array(g.id)));
  }

  /** Removes objects from the owner's bucket. A bucket the owner unbound keeps them; nothing here can reach it. */
  private async forget(ids: readonly Uint8Array[]): Promise<void> {
    for (let i = 0; i < ids.length; i += 1000) await this.env.OM_STORE?.delete(ids.slice(i, i + 1000).map(objectKey));
  }

  private async schedule(): Promise<void> {
    const t = one<{ t: number | null }>(this.sql, "SELECT MIN(expires_at) + ? AS t FROM (SELECT expires_at FROM blobs UNION ALL SELECT at + ? AS expires_at FROM uploads)", LIMITS.skewSeconds, UPLOAD_GRACE_SECONDS)?.t;
    if (t === null || t === undefined) { await this.ctx.storage.deleteAlarm(); return; }
    await this.store.setAlarm(Math.max(Date.now() + 1000, t * 1000 + 1000));
  }

  override async alarm(): Promise<void> {
    await this.purge(nowSeconds());
    await this.schedule();
  }

  private async drop(row: BlobRow): Promise<void> {
    const id = new Uint8Array(row.id);
    run(this.sql, "DELETE FROM chunks WHERE id = ?", id);
    run(this.sql, "DELETE FROM blobs WHERE id = ?", id);
    if (row.chunks === 0) await this.forget([id]);
  }

  private room(len: number): void {
    const u = this.usage();
    const max = blobLimitsOf(this.env);
    if (u.count >= max.maxBlobs || u.bytes + len > max.maxBlobSpoolBytes) throw new HomeError("quota", { detail: quotaDetail(4, this.hard) });
  }

  private async putResponse(row: BlobRow): Promise<Uint8Array> {
    return encodeBlobPutResponse({ readCap: await this.readCapFor(new Uint8Array(row.id), row.owner_hash), digest: new Uint8Array(row.digest), expiresAt: row.expires_at });
  }

  /**
   * Stores one ciphertext. `expected` is the digest the sender computed over it (OM-BLOB-CIPHERTEXT-HASH-v1); the Home
   * recomputes and refuses a mismatch, so a truncated or altered upload is never stored. The same owner capability with the
   * same bytes is an exact retry and returns the original answer; anything else under an existing locator is `invalid_request`.
   */
  put(req: BlobPutRequest, expected: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const len = req.ciphertext.length;
      if (len > blobLimitsOf(this.env).maxBlobBytes) throw new HomeError("payload_too_large");
      let ttl = LIMITS.defaultRetentionSeconds;
      if (req.retentionSeconds !== undefined) {
        // Refused rather than shortened: a sender must never believe in a longer life than it gets (as for a sealed wrapper).
        if (req.retentionSeconds < 1 || req.retentionSeconds > LIMITS.maxRetentionSeconds) throw new HomeError("invalid_request", { hint: "retention outside this Home's bound" });
        ttl = req.retentionSeconds;
      }
      const id = req.cap.slice(0, 16);
      const ownerHash = await capHash(req.cap);
      const fp = await fingerprint(req.cap, expected);
      const rid = await fingerprint(req.requestId);
      const seen = one<{ fp: string }>(this.sql, "SELECT fp FROM ops WHERE request_id = ?", rid);
      if (seen && seen.fp !== fp) throw new HomeError("invalid_request", { hint: "request_id reused with different operation" });
      const now = nowSeconds();
      await this.purge(now);
      const existing = one<BlobRow>(this.sql, "SELECT * FROM blobs WHERE id = ?", id);
      if (existing) {
        if (existing.owner_hash === ownerHash && equalBytes(new Uint8Array(existing.digest), expected)) return this.putResponse(existing);
        throw new HomeError("invalid_request", { hint: "locator in use" });
      }
      const got = await blobCiphertextDigest(req.ciphertext);
      if (!equalBytes(got, expected)) throw new HomeError("invalid_request", { hint: "ciphertext digest mismatch" });
      this.room(len);
      const bucket = this.env.OM_STORE;
      if (bucket) {
        // Noted first, so that an object written for a put that dies here is removed later.
        run(this.sql, "INSERT OR REPLACE INTO uploads (id, at) VALUES (?, ?)", id, now);
        await this.schedule();
        await bucket.put(objectKey(id), req.ciphertext);
        // Other requests ran while the bytes went out: the same checks again before the row is written.
        const raced = one<BlobRow>(this.sql, "SELECT * FROM blobs WHERE id = ?", id);
        if (raced) {
          if (raced.owner_hash === ownerHash && equalBytes(new Uint8Array(raced.digest), expected)) return this.putResponse(raced);
          throw new HomeError("invalid_request", { hint: "locator in use" });
        }
        this.room(len);
      }
      const readCap = await this.readCapFor(id, ownerHash);
      const row: BlobRow = { id, owner_hash: ownerHash, read_hash: await capHash(readCap), len, chunks: bucket ? 0 : Math.ceil(len / CHUNK), digest: got, expires_at: now + ttl };
      this.ctx.storage.transactionSync(() => {
        run(this.sql, "INSERT INTO blobs (id, owner_hash, read_hash, len, chunks, digest, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)", row.id, row.owner_hash, row.read_hash, row.len, row.chunks, row.digest, row.expires_at);
        for (let i = 0; i < row.chunks; i++) run(this.sql, "INSERT INTO chunks (id, idx, bytes) VALUES (?, ?, ?)", id, i, req.ciphertext.slice(i * CHUNK, (i + 1) * CHUNK));
        run(this.sql, "INSERT OR REPLACE INTO ops (request_id, fp, expires_at) VALUES (?, ?, ?)", rid, fp, now + LIMITS.idempotencySeconds);
        run(this.sql, "DELETE FROM uploads WHERE id = ?", id);
        run(this.sql, "DELETE FROM ops WHERE rowid <= (SELECT MAX(rowid) FROM ops) - ?", LIMITS.maxReplayRows);
      });
      await this.schedule();
      return encodeBlobPutResponse({ readCap, digest: got, expiresAt: row.expires_at });
    });
  }

  /** The row a presented capability opens, and which kind it is. A wrong capability and an absent locator answer alike (`not_found`): no existence oracle. */
  private async open(locator: Uint8Array, cap: Uint8Array): Promise<{ row: BlobRow; owner: boolean }> {
    await this.purge(nowSeconds());
    const row = one<BlobRow>(this.sql, "SELECT * FROM blobs WHERE id = ?", locator);
    const h = await capHash(cap);
    if (!row || !equalBytes(cap.slice(0, 16), locator)) throw new HomeError("not_found");
    const owner = row.owner_hash === h;
    if (!owner && row.read_hash !== h) throw new HomeError("not_found");
    return { row, owner };
  }

  /** The ciphertext, re-hashed against the digest stored at put: a blob that no longer matches is deleted and reported absent. */
  get(locator: Uint8Array, cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const { row } = await this.open(locator, cap);
      if (nowSeconds() > row.expires_at) throw new HomeError("expired");
      const bytes = row.chunks === 0
        ? new Uint8Array((await (await this.env.OM_STORE?.get(objectKey(locator)))?.arrayBuffer()) ?? new ArrayBuffer(0))
        : concat(...all<{ bytes: Uint8Array }>(this.sql, "SELECT bytes FROM chunks WHERE id = ? ORDER BY idx", locator).map((c) => new Uint8Array(c.bytes)));
      if (bytes.length !== row.len || !equalBytes(await blobCiphertextDigest(bytes), new Uint8Array(row.digest))) {
        await this.drop(row);
        await this.schedule();
        throw new HomeError("not_found");
      }
      return bytes;
    });
  }

  /** Owner only. Deleting a blob that is already gone is success-equivalent (home-api: idempotent). */
  remove(locator: Uint8Array, cap: Uint8Array): Promise<Reply> {
    return reply(async () => {
      let opened;
      try { opened = await this.open(locator, cap); } catch (e) { if (e instanceof HomeError && e.errorName === "not_found") return new Uint8Array(0); throw e; }
      if (!opened.owner) throw new HomeError("unauthorized"); // a valid read capability is not the owner's
      await this.drop(opened.row);
      await this.schedule();
      return new Uint8Array(0);
    });
  }

  // --------------------------------------------------------------------------------------------- the storage pool (om.pool.v1)
  // Kept objects: no expiry, no capability of their own (the Worker admits the owner or one of their devices). The bytes are sealed
  // by the device; this object sees names, lengths and times.

  private bucket(): R2Bucket {
    const b = this.env.OM_STORE;
    if (!b) throw new HomeError("not_found");
    return b;
  }

  /** Stores or replaces one object. The space is counted before the bytes go out, so requests that run meanwhile cannot pass the cap. */
  poolPut(name: PoolName, bytes: Uint8Array): Promise<Reply> {
    return reply(async () => {
      const bucket = this.bucket();
      if (bytes.length === 0) throw new HomeError("invalid_request");
      if (bytes.length > POOL_LIMITS.maxObjectBytes) throw new HomeError("payload_too_large");
      const key = poolKey(name);
      const old = one<{ len: number; done: number }>(this.sql, "SELECT len, done FROM pool WHERE key = ?", key);
      const used = one<{ n: number; b: number | null }>(this.sql, "SELECT COUNT(*) AS n, SUM(len) AS b FROM pool");
      const held = Math.max(old?.len ?? 0, bytes.length);
      if ((!old && (used?.n ?? 0) >= POOL_LIMITS.maxObjects) || (used?.b ?? 0) - (old?.len ?? 0) + held > POOL_LIMITS.maxPoolBytes) throw new HomeError("quota", { detail: quotaDetail(4, this.hard) });
      run(this.sql, "INSERT OR REPLACE INTO pool (key, len, done) VALUES (?, ?, ?)", key, held, old?.done ?? 0);
      await bucket.put(key, bytes);
      run(this.sql, "UPDATE pool SET len = ?, done = 1 WHERE key = ?", bytes.length, key);
      return new Uint8Array(0);
    });
  }

  poolGet(name: PoolName): Promise<Reply> {
    return reply(async () => {
      const got = await this.bucket().get(poolKey(name));
      if (!got) throw new HomeError("not_found");
      return new Uint8Array(await got.arrayBuffer());
    });
  }

  /** Idempotent. The row goes only once the object is gone, so a failed delete is still counted and can be tried again. */
  poolRemove(name: PoolName): Promise<Reply> {
    return reply(async () => {
      const key = poolKey(name);
      await this.bucket().delete(key);
      run(this.sql, "DELETE FROM pool WHERE key = ?", key);
      return new Uint8Array(0);
    });
  }

  /** JSON: the pools held here, or the objects of one kind in one pool. A device that lost everything finds its lists this way. */
  poolList(of?: Pick<PoolName, "pool" | "kind">): Promise<Reply> {
    return reply(() => Promise.resolve(this.listed(of)));
  }

  private listed(of?: Pick<PoolName, "pool" | "kind">): Uint8Array {
    this.bucket();
    if (!of) {
      const rows = all<{ p: string }>(this.sql, "SELECT DISTINCT substr(key, 6, 64) AS p FROM pool WHERE done = 1 ORDER BY p");
      return utf8(JSON.stringify({ pools: rows.map((r) => r.p) }));
    }
    const prefix = `pool/${of.pool}/${of.kind}/`;
    // "0" follows "/", so the range holds exactly the names under the prefix.
    const rows = all<{ key: string; len: number }>(this.sql, "SELECT key, len FROM pool WHERE done = 1 AND key >= ? AND key < ? ORDER BY key", prefix, `${prefix.slice(0, -1)}0`);
    return utf8(JSON.stringify({ objects: rows.map((r) => ({ id: r.key.slice(prefix.length), size: r.len })) }));
  }
}
