// SPDX-License-Identifier: AGPL-3.0-or-later
// The optional push wake (om.relay.push.v1, ADR-0210). One Durable Object for the whole Home holds (a) the Home's own VAPID key, made
// here on first use and never exported, and (b) the browser push endpoints this Home's owner registered, per mailbox. When an item
// arrives for a mailbox nobody is listening on, it sends each endpoint an EMPTY push: no body, no content, no id, no identity. The
// push service therefore learns an endpoint and a time, nothing else. A push is a hint; losing it costs time only.
//
// Channel watch (om.relay.watch.v1, ADR-0365 amendment 2026-12-30): a device may also name public channel pages on other Homes. An
// alarm looks at them about every half hour and sends the same empty push when one has grown. The Home parses nothing of a page.
//
// Guests (om.relay.push.guest.v1, ADR-0354 amendment 2026-12-31): a hosted guest may register for its own mailboxes, never a channel watch.
// Its registrations have their own small limit, share one day's pushes, and end with its place.
import { DurableObject } from "cloudflare:workers";
import { PUBLICATION_PAGE_MAX_BYTES, PUSH_LIMITS, checkPushEndpoint, checkWatchBase, fromHex, publicationPagePath, pushSubscriptionId, sha256, toBase64Url, type Watch } from "@om/home-wire";
import type { Env } from "./env";
import { GUEST_LIMITS } from "./limits";
import { metaString, one, all, run, setMeta, metered, type Metered } from "./sql";
import { nowSeconds } from "./util";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v);
CREATE TABLE IF NOT EXISTS subs (label TEXT NOT NULL, id TEXT NOT NULL, endpoint TEXT NOT NULL, expires_at INTEGER NOT NULL, last_sent INTEGER NOT NULL DEFAULT 0, day INTEGER NOT NULL DEFAULT 0, day_count INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (label, id));
CREATE TABLE IF NOT EXISTS watches (sub TEXT NOT NULL, base TEXT NOT NULL, publication TEXT NOT NULL, log TEXT NOT NULL, page INTEGER NOT NULL, etag TEXT NOT NULL, more INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (sub, base, publication, log));
CREATE TABLE IF NOT EXISTS guest_labels (label TEXT PRIMARY KEY, guest TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS guest_days (guest TEXT PRIMARY KEY, day INTEGER NOT NULL, sent INTEGER NOT NULL);
`;

/** A registration that fails this many sends in a row (not "gone") is forgotten; the device registers again at its next start. */
const MAX_FAILURES = 5;
const SEND_TIMEOUT_MS = 8000;
const JWT_SECONDS = 6 * 3600;
/** How often each watched page is looked at. */
const WATCH_INTERVAL_SECONDS = 30 * 60;
/** Pages looked at in one alarm: each takes up to three requests and a Worker on the free plan may make 50 in a run. */
const WATCH_BATCH = 12;
/** Registrations of a watch are kept beside the mailboxes' under labels no mailbox can have. */
const watchLabel = (id: string): string => `w:${id}`;

interface WatchRow { sub: string; base: string; publication: string; log: string; page: number; etag: string; more: number }

const positive = (v: string | undefined, fallback: number): number => { const n = Number(v); return v !== undefined && v.trim() !== "" && Number.isSafeInteger(n) && n >= 0 ? n : fallback; };
export const pushPacing = (env: Env): { minInterval: number; perDay: number } => ({ minInterval: positive(env.OM_PUSH_MIN_INTERVAL_SECONDS, PUSH_LIMITS.minIntervalSeconds), perDay: positive(env.OM_PUSH_PER_DAY, PUSH_LIMITS.perDay) });
export const extraPushHosts = (env: Env): readonly string[] => (env.OM_PUSH_HOSTS ?? "").split(",").map((h) => h.trim()).filter((h) => h !== "");

export type RegisterResult = { readonly ok: true; readonly id: string; readonly expiresAt: number } | { readonly ok: false; readonly error: "invalid_request" | "quota" };

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const part = (o: unknown): string => toBase64Url(utf8(JSON.stringify(o)));

export class PushHub extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly store: Metered;
  private key: Promise<{ priv: CryptoKey; pub: string }> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = metered(ctx, env);
    this.sql = this.store.sql;
    this.sql.exec(SCHEMA);
  }

  /** The Home's VAPID key: made on first use from the Worker's own randomness, kept only in this object's storage. Returns the public half. */
  private vapid(): Promise<{ priv: CryptoKey; pub: string }> {
    return this.key ??= this.loadVapid().catch((error: unknown) => {
      this.key = undefined;
      throw error;
    });
  }

  private async loadVapid(): Promise<{ priv: CryptoKey; pub: string }> {
    const saved = metaString(this.sql, "vapid_key");
    const pairRecord = saved === undefined ? undefined : JSON.parse(saved) as { jwk: string; pub: string };
    let jwk = pairRecord?.jwk ?? metaString(this.sql, "vapid_jwk");
    let pub = pairRecord?.pub ?? metaString(this.sql, "vapid_pub");
    if (jwk === undefined || pub === undefined) {
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
      jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
      pub = toBase64Url(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer));
    }
    const priv = await crypto.subtle.importKey("jwk", JSON.parse(jwk) as JsonWebKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    if (saved === undefined) {
      this.ctx.storage.transactionSync(() => {
        setMeta(this.sql, "vapid_key", JSON.stringify({ jwk, pub }));
        run(this.sql, "DELETE FROM meta WHERE k IN ('vapid_jwk', 'vapid_pub')");
      });
    }
    return { priv, pub };
  }

  async publicKey(): Promise<string> { return (await this.vapid()).pub; }

  /** `guest`: the hosted guest whose mailbox this is, and when its place ends. */
  async register(label: string, endpoint: string, subject: string, guest?: { readonly id: string; readonly until: number }): Promise<RegisterResult> {
    if (!checkPushEndpoint(endpoint, extraPushHosts(this.env)).ok) return { ok: false, error: "invalid_request" };
    const now = nowSeconds();
    run(this.sql, "DELETE FROM subs WHERE expires_at <= ?", now);
    const id = await pushSubscriptionId(endpoint);
    const expiresAt = Math.min(now + PUSH_LIMITS.lifetimeSeconds, guest?.until ?? Infinity);
    const have = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM subs WHERE label = ? AND id = ?", label, id)?.n === 1;
    if (!have) {
      if ((one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM subs WHERE label = ?", label)?.n ?? 0) >= PUSH_LIMITS.perQueue) return { ok: false, error: "quota" };
      // Guests are counted apart, so they can never use up the owner's registrations.
      const [held, most] = guest === undefined
        ? [one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM subs WHERE label NOT IN (SELECT label FROM guest_labels)"), PUSH_LIMITS.perHome]
        : [one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM subs WHERE label IN (SELECT label FROM guest_labels WHERE guest = ?)", guest.id), GUEST_LIMITS.pushSubscriptions];
      if ((held?.n ?? 0) >= most) return { ok: false, error: "quota" };
      run(this.sql, "INSERT INTO subs (label, id, endpoint, expires_at) VALUES (?, ?, ?, ?)", label, id, endpoint, expiresAt);
    } else {
      run(this.sql, "UPDATE subs SET expires_at = ?, failures = 0 WHERE label = ? AND id = ?", expiresAt, label, id);
    }
    if (guest !== undefined) run(this.sql, "INSERT OR REPLACE INTO guest_labels (label, guest) VALUES (?, ?)", label, guest.id);
    run(this.sql, "DELETE FROM guest_labels WHERE label NOT IN (SELECT label FROM subs)");
    setMeta(this.sql, "subject", subject);
    await this.vapid();
    return { ok: true, id, expiresAt };
  }

  async unregister(label: string, endpoint: string): Promise<void> {
    run(this.sql, "DELETE FROM subs WHERE label = ? AND id = ?", label, await pushSubscriptionId(endpoint));
  }

  /** A guest's place ended: its registrations go at once. */
  dropGuest(guest: string): void {
    run(this.sql, "DELETE FROM subs WHERE label IN (SELECT label FROM guest_labels WHERE guest = ?)", guest);
    run(this.sql, "DELETE FROM guest_labels WHERE guest = ?", guest);
    run(this.sql, "DELETE FROM guest_days WHERE guest = ?", guest);
  }

  /**
   * How many of `wanted` pushes a guest may still have today: all its registrations together get what one of the owner's gets. Counted
   * apart from the registrations, so that registering again does not start the day over.
   */
  private takeGuestPushes(guest: string, wanted: number, today: number, perDay: number): number {
    run(this.sql, "DELETE FROM guest_days WHERE day < ?", today);
    const sent = one<{ sent: number }>(this.sql, "SELECT sent FROM guest_days WHERE guest = ?", guest)?.sent ?? 0;
    const may = Math.max(0, Math.min(wanted, perDay - sent));
    if (may > 0) run(this.sql, "INSERT OR REPLACE INTO guest_days (guest, day, sent) VALUES (?, ?, ?)", guest, today, sent + may);
    return may;
  }

  /** Whether the guest's place is still live; what cannot be asked is not sent to (a push is only a hint). */
  private async guestLive(guest: string, now: number): Promise<boolean> {
    const { GUESTS } = this.env;
    if (GUESTS === undefined) return false;
    let until: number;
    try { until = await GUESTS.get(GUESTS.idFromName("guests")).liveUntil(guest, now); } catch { return false; }
    if (until === 0) this.dropGuest(guest);
    return until !== 0;
  }

  private get watchInterval(): number { return positive(this.env.OM_WATCH_INTERVAL_SECONDS, WATCH_INTERVAL_SECONDS); }
  private get watchLoopback(): boolean { return this.env.OM_WATCH_LOOPBACK === "1"; }

  /** Replaces what one device watches. An empty list ends it. */
  async watch(endpoint: string, watches: readonly Watch[], subject: string): Promise<RegisterResult> {
    if (watches.some((w) => checkWatchBase(w.base, this.watchLoopback) === undefined)) return { ok: false, error: "invalid_request" };
    const id = await pushSubscriptionId(endpoint);
    if (watches.length === 0) {
      run(this.sql, "DELETE FROM watches WHERE sub = ?", id);
      run(this.sql, "DELETE FROM subs WHERE label = ? AND id = ?", watchLabel(id), id);
      return { ok: true, id, expiresAt: 0 };
    }
    const registered = await this.register(watchLabel(id), endpoint, subject);
    if (!registered.ok) return registered;
    const checked = new Map(all<WatchRow & { checked: number }>(this.sql, "SELECT base, publication, log, checked FROM watches WHERE sub = ?", id).map((r) => [`${r.base} ${r.publication} ${r.log}`, r.checked]));
    this.ctx.storage.transactionSync(() => {
      run(this.sql, "DELETE FROM watches WHERE sub = ?", id);
      for (const w of watches) {
        const base = checkWatchBase(w.base, this.watchLoopback) as string;
        run(this.sql, "INSERT OR REPLACE INTO watches (sub, base, publication, log, page, etag, more, checked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, base, w.publication, w.log, w.page, w.etag ?? "", w.more === true ? 1 : 0, checked.get(`${base} ${w.publication} ${w.log}`) ?? nowSeconds());
      }
    });
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + this.watchInterval * 1000);
    return registered;
  }

  /** One page of a watched log, or undefined when it is not there or could not be read. Never follows a redirect. */
  private async readPage(row: WatchRow, page: number, etag: string): Promise<{ etag: string; more: boolean } | "same" | undefined> {
    try {
      const log = row.log === "control" ? row.log : fromHex(row.log);
      const res = await fetch(`${row.base}${publicationPagePath(fromHex(row.publication), log, page)}`, {
        redirect: "manual", signal: AbortSignal.timeout(SEND_TIMEOUT_MS), ...(etag === "" ? {} : { headers: { "if-none-match": `"${etag}"` } }),
      });
      if (res.status !== 200 || res.body === null) { await res.body?.cancel(); return res.status === 304 ? "same" : undefined; }
      const parts: Uint8Array[] = [];
      let length = 0;
      for (const reader = (res.body as ReadableStream<Uint8Array>).getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > PUBLICATION_PAGE_MAX_BYTES) { await reader.cancel(); return undefined; }
        parts.push(value);
      }
      const bytes = new Uint8Array(length);
      parts.reduce((at, p) => { bytes.set(p, at); return at + p.length; }, 0);
      const now = toBase64Url(await sha256(bytes));
      return now === etag ? "same" : { etag: now, more: length > PUBLICATION_PAGE_MAX_BYTES / 2 };
    } catch { return undefined; }
  }

  /** Where the log stands now, if it has grown since `row` was last seen. */
  private async grown(row: WatchRow): Promise<{ page: number; etag: string; more: boolean } | undefined> {
    const at = await this.readPage(row, row.page, row.etag);
    if (at === undefined) return undefined;
    const current = at === "same" ? { page: row.page, etag: row.etag, more: row.more === 1 } : { page: row.page, ...at };
    if (current.more) {
      const next = await this.readPage(row, row.page + 1, "");
      if (next !== undefined && next !== "same") return { page: row.page + 1, ...next };
    }
    return at === "same" ? undefined : current;
  }

  override async alarm(): Promise<void> {
    const now = nowSeconds();
    run(this.sql, "DELETE FROM subs WHERE expires_at <= ?", now);
    run(this.sql, "DELETE FROM watches WHERE NOT EXISTS (SELECT 1 FROM subs WHERE subs.id = watches.sub AND subs.label = 'w:' || watches.sub)");
    const rows = all<WatchRow>(this.sql, "SELECT sub, base, publication, log, page, etag, more FROM watches ORDER BY checked LIMIT ?", WATCH_BATCH);
    const seen = new Map<string, Promise<{ page: number; etag: string; more: boolean } | undefined>>();
    const wake = new Set<string>();
    for (const r of rows) {
      // Two devices that watch the same page ask for it once.
      const key = [r.base, r.publication, r.log, r.page, r.etag, r.more].join(" ");
      let found = seen.get(key);
      if (found === undefined) seen.set(key, (found = this.grown(r)));
      const next = await found;
      run(this.sql, "UPDATE watches SET checked = ?, page = ?, etag = ?, more = ? WHERE sub = ? AND base = ? AND publication = ? AND log = ?", now, next?.page ?? r.page, next?.etag ?? r.etag, (next?.more ?? r.more === 1) ? 1 : 0, r.sub, r.base, r.publication, r.log);
      if (next !== undefined) wake.add(r.sub);
    }
    for (const sub of wake) await this.notify(watchLabel(sub));
    const total = one<{ n: number }>(this.sql, "SELECT COUNT(*) AS n FROM watches")?.n ?? 0;
    // More than one batch: the rest follow sooner, so each page is still looked at about once an interval.
    if (total > 0) await this.ctx.storage.setAlarm(Date.now() + Math.max(1, Math.floor(this.watchInterval / Math.ceil(total / WATCH_BATCH))) * 1000);
  }

  /** Something new arrived for `label` and no client is listening. Sends at most one empty push per registration per interval and per UTC day. */
  async notify(label: string): Promise<void> {
    const now = nowSeconds();
    const { minInterval, perDay } = pushPacing(this.env);
    const today = Math.floor(now / 86_400);
    const rows = all<{ id: string; endpoint: string; expires_at: number; last_sent: number; day: number; day_count: number; failures: number }>(this.sql, "SELECT id, endpoint, expires_at, last_sent, day, day_count, failures FROM subs WHERE label = ?", label);
    let due = rows.filter((r) => r.expires_at > now && now - r.last_sent >= minInterval && (r.day !== today || r.day_count < perDay));
    if (due.length === 0) return;
    const guest = one<{ guest: string }>(this.sql, "SELECT guest FROM guest_labels WHERE label = ?", label)?.guest;
    if (guest !== undefined) due = due.slice(0, this.takeGuestPushes(guest, due.length, today, perDay));
    if (due.length === 0) return;
    // Claim the slot before the network call: a second arrival that interleaves with the send must find the interval already used.
    for (const r of due) run(this.sql, "UPDATE subs SET last_sent = ?, day = ?, day_count = ? WHERE label = ? AND id = ?", now, today, r.day === today ? r.day_count + 1 : 1, label, r.id);
    if (guest !== undefined && !(await this.guestLive(guest, now))) return;
    const { priv, pub } = await this.vapid();
    const subject = metaString(this.sql, "subject");
    if (subject === undefined) return; // no registration was ever made here
    await Promise.all(due.map(async (r) => {
      const verdict = await this.send(r.endpoint, priv, pub, subject, now);
      if (verdict === "gone") run(this.sql, "DELETE FROM subs WHERE label = ? AND id = ?", label, r.id);
      else if (verdict === "failed") run(this.sql, r.failures + 1 >= MAX_FAILURES ? "DELETE FROM subs WHERE label = ? AND id = ?" : "UPDATE subs SET failures = failures + 1 WHERE label = ? AND id = ?", label, r.id);
      else if (r.failures > 0) run(this.sql, "UPDATE subs SET failures = 0 WHERE label = ? AND id = ?", label, r.id);
    }));
  }

  private async send(endpoint: string, priv: CryptoKey, pub: string, subject: string, now: number): Promise<"sent" | "gone" | "failed"> {
    try {
      const head = part({ typ: "JWT", alg: "ES256" });
      const claims = part({ aud: new URL(endpoint).origin, exp: now + JWT_SECONDS, sub: subject });
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, priv, utf8(`${head}.${claims}`)));
      // No body, no Content-Encoding, no Crypto-Key: an empty push needs no payload encryption. Never follows a redirect.
      const res = await fetch(endpoint, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        headers: { Authorization: `vapid t=${head}.${claims}.${toBase64Url(sig)}, k=${pub}`, TTL: String(PUSH_LIMITS.ttlSeconds), Urgency: "normal" },
      });
      await res.body?.cancel();
      if (res.status === 404 || res.status === 410) return "gone";
      return res.status >= 200 && res.status < 300 ? "sent" : "failed";
    } catch { return "failed"; }
  }
}
