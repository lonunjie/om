// SPDX-License-Identifier: AGPL-3.0-or-later
// R-266 / PC-D06 against the production guest registry and queue classes, with the SQLite storage surface and a moving clock: once a
// guest's place ends (removed, left, or the grant ran out) its queues keep working for the 30-day floor, announce the end on every drain,
// answer deposits with a typed `moved` once the guest says it moved, and then close with the ordinary closed answer (`revoked`). The key
// pools, descriptors and introduction services the guest made close on the same floor.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { encodeTicketParams } from "@om/home-wire";
import { afterEach, expect, it, vi } from "vitest";
import type { Reply } from "../src/util";
import { messageRequest, newCaps, rand, sealed } from "./kit";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

interface Alarm { time: number | undefined }

function context(db: DatabaseSync, alarm: Alarm) {
  return {
    storage: {
      sql: {
        exec(query: string, ...bindings: SQLInputValue[]) {
          if (bindings.length === 0 && query.includes(";")) { db.exec(query); return { toArray: () => [] }; }
          const statement = db.prepare(query);
          if (statement.columns().length > 0) return { toArray: () => statement.all(...bindings) };
          statement.run(...bindings);
          return { toArray: () => [] };
        },
      },
      transactionSync<T>(apply: () => T): T {
        db.exec("SAVEPOINT s");
        try { const r = apply(); db.exec("RELEASE s"); return r; } catch (e) { db.exec("ROLLBACK TO s; RELEASE s"); throw e; }
      },
      setAlarm: (t: number) => { alarm.time = t; return Promise.resolve(); },
      deleteAlarm: () => { alarm.time = undefined; return Promise.resolve(); },
      deleteAll: () => {
        for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) db.exec(`DROP TABLE "${String(t["name"])}"`);
        return Promise.resolve();
      },
    },
    setWebSocketAutoResponse() {},
    getWebSockets: () => [],
  };
}

interface Q {
  create(r: { requestId: Uint8Array; receiveCap: Uint8Array; depositCap: Uint8Array; adminCap: Uint8Array }, guest?: boolean, maker?: string): Promise<Reply>;
  deposit(r: { requestId: Uint8Array; envelope: Uint8Array; cap: Uint8Array }): Promise<Reply>;
  drain(r: { requestId: Uint8Array; cap: Uint8Array }): Promise<Reply>;
  guestEnded(endedAt: number, moved: boolean, guestId?: string): Promise<void>;
  alarm(): Promise<void>;
}
interface K {
  publish(cap: Uint8Array, deviceId: Uint8Array, req: { requestId: Uint8Array; bundle: Uint8Array; opks: Uint8Array[]; pqopks: Uint8Array[] }, maker?: string): Promise<Reply>;
  grantFetch(cap: Uint8Array, caps: Uint8Array[]): Promise<Reply>;
  fetchItems(cap: Uint8Array): Promise<Reply>;
  inventory(): { ec: number; pq: number };
  alarm(): Promise<void>;
}
interface D {
  put(cap: Uint8Array, req: { requestId: Uint8Array; body: Uint8Array; expiresAt: number }, maker?: string): Promise<Reply>;
  get(): Promise<Reply>;
  alarm(): Promise<void>;
}
interface I {
  issueTickets(cap: Uint8Array, req: { requestId: Uint8Array; params: Uint8Array }, maker?: string): Promise<Reply>;
  submit(request: Uint8Array): Promise<Reply>;
  drain(r: { requestId: Uint8Array; cap: Uint8Array }): Promise<Reply>;
  alarm(): Promise<void>;
}
interface R {
  mint(pass: string, expiresAt: number, now: number): unknown;
  redeem(pass: string, adm: string, now: number): Promise<{ ok: boolean }>;
  admit(adm: string, key: string, now: number): { id: string; guest: boolean } | false;
  remove(id: string, now: number): Promise<void>;
  release(adm: string, now: number, moved?: boolean): Promise<void>;
  list(now: number): { guest_id: string }[];
  alarm(): Promise<void>;
}

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const DAY = 86_400;
const nowS = (): number => Math.floor(Date.now() / 1000);

async function world(opts: { unreachable?: number } = {}) {
  vi.stubGlobal("WebSocketRequestResponsePair", function ResponsePair() {});
  const { MailboxQueue } = await import(/* @vite-ignore */ fileURLToPath(new URL("../src/queue.ts", import.meta.url))) as { MailboxQueue: new (ctx: unknown, env: unknown) => Q };
  const { GuestRegistry } = await import(/* @vite-ignore */ fileURLToPath(new URL("../src/guests.ts", import.meta.url))) as { GuestRegistry: new (ctx: unknown, env: unknown) => R };
  const queues = new Map<string, { q: Q; alarm: Alarm }>();
  let failures = opts.unreachable ?? 0;
  const QUEUES = {
    idFromName: (n: string) => n,
    get: (n: string) => {
      const known = queues.get(n);
      if (known === undefined) throw new Error(`no queue ${n}`);
      if (failures > 0) { failures--; return { guestEnded: () => Promise.reject(new Error("unreachable")) }; }
      return known.q;
    },
  };
  const { KeyPool } = await import(/* @vite-ignore */ fileURLToPath(new URL("../src/keys.ts", import.meta.url))) as { KeyPool: new (ctx: unknown, env: unknown) => K };
  const { DescriptorStore } = await import(/* @vite-ignore */ fileURLToPath(new URL("../src/descriptors.ts", import.meta.url))) as { DescriptorStore: new (ctx: unknown, env: unknown) => D };
  const { IntroGate } = await import(/* @vite-ignore */ fileURLToPath(new URL("../src/intro.ts", import.meta.url))) as { IntroGate: new (ctx: unknown, env: unknown) => I };
  /** A namespace of real objects made on first use, each with its own database. */
  const namespace = <T extends object>(make: (ctx: unknown, env: unknown) => T) => {
    const all = new Map<string, { o: T; alarm: Alarm }>();
    const at = (n: string): { o: T; alarm: Alarm } => {
      let e = all.get(n);
      if (e === undefined) { const alarm: Alarm = { time: undefined }; e = { o: make(context(new DatabaseSync(":memory:"), alarm), {}), alarm }; all.set(n, e); }
      return e;
    };
    return { at, ns: { idFromName: (n: string) => n, get: (n: string) => {
      if (failures > 0) { failures--; return { guestEnded: () => Promise.reject(new Error("unreachable")) }; }
      return at(n).o;
    } } };
  };
  const keys = namespace((c, e) => new KeyPool(c, e));
  const descriptors = namespace((c, e) => new DescriptorStore(c, e));
  const intro = namespace((c, e) => new IntroGate(c, e));
  const regAlarm: Alarm = { time: undefined };
  const regDb = new DatabaseSync(":memory:");
  const env = { QUEUES, KEYS: keys.ns, DESCRIPTORS: descriptors.ns, INTRO: intro.ns };
  const reg = new GuestRegistry(context(regDb, regAlarm), env);
  /** The registry as an upgraded deployment loads it again. */
  const restart = (): R => new GuestRegistry(context(regDb, regAlarm), env);
  const guestQueue = async (adm: string, guest = true) => {
    const alarm: Alarm = { time: undefined };
    const q = new MailboxQueue(context(new DatabaseSync(":memory:"), alarm), {});
    const c = newCaps();
    const key = `q:${hex(c.receive.slice(0, 16))}`;
    const who = guest ? reg.admit(adm, key, nowS()) : undefined;
    expect(who).not.toBe(false);
    const maker = who === undefined || who === false ? "" : who.id;
    expect((await q.create({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin }, guest, maker)).ok).toBe(true);
    queues.set(key, { q, alarm });
    return { q, c, alarm };
  };
  const join = async (): Promise<{ adm: string; id: string }> => {
    const pass = hex(rand(32));
    const adm = hex(rand(32));
    reg.mint(pass, nowS() + 3600, nowS());
    expect((await reg.redeem(pass, adm, nowS())).ok).toBe(true);
    const id = reg.list(nowS())[0]?.guest_id ?? "";
    return { adm, id };
  };
  /** The id of the guest the registry counts this resource for, or `false`. */
  const admit = (adm: string, key: string): string | false => {
    const who = reg.admit(adm, key, nowS());
    return who === false ? false : who.id;
  };
  return { admit, reg, regAlarm, regDb, restart, guestQueue, join, queues, keys, descriptors, intro };
}

/** A key pool, a descriptor and an introduction service, each written by the guest `adm` (or by the owner when `adm` is undefined). */
async function made(w: Awaited<ReturnType<typeof world>>, adm: string | undefined, name = hex(rand(16))) {
  const who = (key: string): string => {
    if (adm === undefined) return "";
    const id = w.admit(adm, key);
    expect(id).not.toBe(false);
    return id as string;
  };
  const cap = rand(48);
  const fetchCap = rand(32);
  const prefix = hex(cap.slice(0, 8));
  const pool = w.keys.at(`k:${name}`);
  const desc = w.descriptors.at(`d:${name}`);
  const gate = w.intro.at(`i:${prefix}`);
  const publish = (by = who(`k:${name}`)) => pool.o.publish(cap, rand(16), { requestId: rand(16), bundle: rand(64), opks: [rand(32)], pqopks: [] }, by);
  const put = (by = who(`d:${name}`)) => desc.o.put(cap, { requestId: rand(16), body: rand(64), expiresAt: nowS() + 90 * DAY }, by);
  const tickets = () => gate.o.issueTickets(cap, { requestId: rand(16), params: encodeTicketParams({ ttlSeconds: 14 * DAY, maxUses: 4, payloadLimitBytes: 2048 }) }, who(`i:${prefix}`));
  expect((await publish()).ok).toBe(true);
  expect((await pool.o.grantFetch(cap, [fetchCap])).ok).toBe(true);
  expect((await put()).ok).toBe(true);
  expect((await tickets()).ok).toBe(true);
  return { cap, fetchCap, pool, desc, gate, publish, put, tickets };
}
type Made = Awaited<ReturnType<typeof made>>;

/** The alarm each object set, run once its time has come. */
async function ring(m: Made): Promise<void> {
  for (const { o, alarm } of [m.pool, m.desc, m.gate]) if (alarm.time !== undefined && alarm.time <= Date.now()) await o.alarm();
}

async function expectOpen(m: Made): Promise<void> {
  expect((await m.pool.o.fetchItems(m.fetchCap)).ok).toBe(true);
  expect((await m.desc.o.get()).ok).toBe(true);
  expect((await m.tickets()).ok).toBe(true);
  expect((await m.gate.o.drain({ requestId: rand(16), cap: m.cap })).ok).toBe(true);
}

async function expectClosed(m: Made): Promise<void> {
  expect(await m.pool.o.fetchItems(m.fetchCap)).toMatchObject({ ok: false, error: "revoked" });
  expect(m.pool.o.inventory()).toEqual({ ec: 0, pq: 0 });
  expect(await m.desc.o.get()).toMatchObject({ ok: false, error: "not_found" });
  expect(await m.desc.o.put(m.cap, { requestId: rand(16), body: rand(64), expiresAt: nowS() + DAY }, "")).toMatchObject({ ok: false, error: "revoked" });
  expect((await m.gate.o.submit(messageRequest(rand(16)))).ok).toBe(false);
  expect(await m.gate.o.drain({ requestId: rand(16), cap: m.cap })).toMatchObject({ ok: false, error: "unauthorized" }); // nothing is kept
}

const start = () => { vi.useFakeTimers(); vi.setSystemTime(new Date("2027-01-10T12:00:00Z")); };

it("a guest's key pool, descriptor and introduction service work through the floor and close after it", async () => {
  start();
  const w = await world();
  const { adm, id } = await w.join();
  const m = await made(w, adm);
  const removedAt = nowS();
  await w.reg.remove(id, removedAt);
  vi.setSystemTime((removedAt + 30 * DAY - 5) * 1000);
  await ring(m);
  // the owner's side keeps working; nobody new can be admitted, so only the reads and the owner of each resource are tried
  expect((await m.pool.o.fetchItems(m.fetchCap)).ok).toBe(true);
  expect((await m.desc.o.get()).ok).toBe(true);
  expect((await m.gate.o.drain({ requestId: rand(16), cap: m.cap })).ok).toBe(true);
  vi.setSystemTime((removedAt + 30 * DAY + 2) * 1000);
  await ring(m);
  await expectClosed(m);
  // the key pool's tombstone is swept after the retry horizon, like a retired queue's
  vi.setSystemTime((removedAt + 37 * DAY + 5) * 1000);
  await ring(m);
  expect(await m.pool.o.fetchItems(m.fetchCap)).toMatchObject({ ok: false, error: "unauthorized" });
});

it("a guest that moved closes the same way, and a closed object refuses even before its alarm runs", async () => {
  start();
  const w = await world();
  const { adm } = await w.join();
  const m = await made(w, adm);
  await w.reg.release(adm, nowS(), true);
  vi.setSystemTime(Date.now() + (30 * DAY + 2) * 1000);
  expect(await m.pool.o.fetchItems(m.fetchCap)).toMatchObject({ ok: false, error: "revoked" });
  expect(await m.desc.o.get()).toMatchObject({ ok: false, error: "not_found" });
  expect(await m.gate.o.drain({ requestId: rand(16), cap: m.cap })).toMatchObject({ ok: false, error: "revoked" });
  await ring(m);
  await expectClosed(m);
});

it("what the owner or a later guest wrote is not closed by an earlier guest's end", async () => {
  start();
  const w = await world();
  const first = await w.join();
  const owners = await made(w, undefined);
  // a guest is counted for a key it could not write (the capability is not its own): the owner's resource stays
  const probe = hex(rand(16));
  const theirs = await made(w, undefined, probe);
  expect(w.admit(first.adm, `d:${probe}`)).not.toBe(false);
  const shared = hex(rand(16));
  const before = await made(w, first.adm, shared);
  const again = await w.join();
  const later = w.admit(again.adm, `k:${shared}`) as string;
  expect((await before.publish(later)).ok).toBe(true); // the same person, back on a new pass before the floor ended
  await w.reg.remove(first.id, nowS());
  vi.setSystemTime(Date.now() + (30 * DAY + 2) * 1000);
  for (const m of [owners, theirs, before]) await ring(m);
  expect((await theirs.desc.o.get()).ok).toBe(true);
  expect((await before.pool.o.fetchItems(before.fetchCap)).ok).toBe(true);
  expect((await owners.pool.o.fetchItems(owners.fetchCap)).ok).toBe(true);
});

it("an object that cannot be reached is told by the next alarm", async () => {
  start();
  const w = await world({ unreachable: 1 });
  const { adm, id } = await w.join();
  const m = await made(w, adm);
  const removedAt = nowS();
  await w.reg.remove(id, removedAt);
  expect(w.regAlarm.time).toBe((removedAt + 60) * 1000 + 1000);
  vi.setSystemTime(Date.now() + 61_000);
  await w.reg.alarm();
  vi.setSystemTime((removedAt + 30 * DAY + 2) * 1000);
  await ring(m);
  await expectClosed(m);
});

it("after an upgrade, an ending already told to the queues is told to the rest", async () => {
  start();
  const w = await world();
  const { adm, id } = await w.join();
  const m = await made(w, adm);
  const removedAt = nowS();
  // what the older version left: the ending marked told, the objects with no writer recorded and no closing time
  w.regDb.exec(`UPDATE guests SET removed_at = ${String(removedAt)}`);
  w.regDb.exec(`INSERT INTO endings (guest_id, ended_at, moved, told) VALUES ('${id}', ${String(removedAt)}, 0, 1)`);
  w.regAlarm.time = undefined;
  const upgraded = w.restart();
  expect(w.regAlarm.time).toBeDefined();
  vi.setSystemTime(Date.now() + 2000);
  await upgraded.alarm();
  vi.setSystemTime((removedAt + 30 * DAY - 5) * 1000);
  await ring(m);
  expect((await m.desc.o.get()).ok).toBe(true);
  vi.setSystemTime((removedAt + 30 * DAY + 2) * 1000);
  await ring(m);
  await expectClosed(m);
  w.restart(); // told once: a later start sets no alarm
});

it("before anyone leaves, nothing has a closing time", async () => {
  start();
  const w = await world();
  const { adm } = await w.join();
  const m = await made(w, adm);
  vi.setSystemTime(Date.now() + 10 * DAY * 1000);
  await ring(m);
  await expectOpen(m);
});

const closesHeader = (r: Reply): number | undefined => {
  const v = r.ok ? r.headers?.["OM-Mailbox-Closes-At"] : undefined;
  return v === undefined ? undefined : Number(v);
};

it("a removed guest's queue keeps working for 30 days, says so on every drain, then closes", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T12:00:00Z"));
  const w = await world();
  const { adm, id } = await w.join();
  const { q, c, alarm } = await w.guestQueue(adm);
  expect(closesHeader(await q.drain({ requestId: rand(16), cap: c.receive }))).toBeUndefined();
  const removedAt = nowS();
  await w.reg.remove(id, removedAt);
  const d = await q.drain({ requestId: rand(16), cap: c.receive });
  expect(d.ok).toBe(true);
  expect(closesHeader(d)).toBe(removedAt + 30 * DAY);
  // deposits and drains keep working inside the floor
  vi.setSystemTime(Date.now() + 29 * DAY * 1000);
  expect((await q.deposit({ requestId: rand(16), envelope: sealed(), cap: c.deposit })).ok).toBe(true);
  expect(closesHeader(await q.drain({ requestId: rand(16), cap: c.receive }))).toBe(removedAt + 30 * DAY);
  // the alarm is set no later than the end of the floor; after it the queue gives the ordinary closed answer
  expect(alarm.time).toBeLessThanOrEqual((removedAt + 30 * DAY) * 1000 + 1000);
  vi.setSystemTime((removedAt + 30 * DAY + 5) * 1000);
  await q.alarm();
  expect(await q.deposit({ requestId: rand(16), envelope: sealed(), cap: c.deposit })).toMatchObject({ ok: false, error: "revoked" });
  expect(await q.drain({ requestId: rand(16), cap: c.receive })).toMatchObject({ ok: false, error: "revoked" });
});

it("a guest that moved: deposits get a typed moved, only with a good capability; drains still work", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T12:00:00Z"));
  const w = await world();
  const { adm } = await w.join();
  const { q, c } = await w.guestQueue(adm);
  await w.reg.release(adm, nowS(), true);
  expect(await q.deposit({ requestId: rand(16), envelope: sealed(), cap: c.deposit })).toMatchObject({ ok: false, error: "moved" });
  // a forged capability learns nothing (the same answer as a full queue, PC-A02)
  expect(await q.deposit({ requestId: rand(16), envelope: sealed(), cap: newCaps().deposit })).toMatchObject({ ok: false, error: "quota" });
  const d = await q.drain({ requestId: rand(16), cap: c.receive });
  expect(d.ok).toBe(true);
  expect(closesHeader(d)).toBe(nowS() + 30 * DAY);
});

it("a guest that left without moving only announces the end; moving later turns the moved answer on", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T12:00:00Z"));
  const w = await world();
  const { adm, id } = await w.join();
  const { q, c } = await w.guestQueue(adm);
  const t0 = nowS();
  await w.reg.remove(id, t0);
  expect((await q.deposit({ requestId: rand(16), envelope: sealed(), cap: c.deposit })).ok).toBe(true);
  vi.setSystemTime(Date.now() + 3 * DAY * 1000);
  await w.reg.release(adm, nowS(), true); // finished setting up elsewhere after the owner removed them: the earlier end still counts
  expect(await q.deposit({ requestId: rand(16), envelope: sealed(), cap: c.deposit })).toMatchObject({ ok: false, error: "moved" });
  expect(closesHeader(await q.drain({ requestId: rand(16), cap: c.receive }))).toBe(t0 + 30 * DAY);
});

it("a grant that runs out is announced by the registry's alarm, with the floor counted from the grant's end", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T12:00:00Z"));
  const w = await world();
  const { adm } = await w.join();
  const redeemedAt = nowS();
  const { q, c } = await w.guestQueue(adm);
  expect(w.regAlarm.time).toBe((redeemedAt + 30 * DAY) * 1000 + 1000);
  vi.setSystemTime((redeemedAt + 30 * DAY + 2) * 1000);
  await w.reg.alarm();
  expect(closesHeader(await q.drain({ requestId: rand(16), cap: c.receive }))).toBe(redeemedAt + 60 * DAY);
  expect((await q.deposit({ requestId: rand(16), envelope: sealed(), cap: c.deposit })).ok).toBe(true);
});

it("a queue that cannot be told now is told by the next alarm; an owner's queue never closes this way", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T12:00:00Z"));
  const w = await world({ unreachable: 1 });
  const { adm, id } = await w.join();
  const { q, c } = await w.guestQueue(adm);
  await w.reg.remove(id, nowS());
  expect(closesHeader(await q.drain({ requestId: rand(16), cap: c.receive }))).toBeUndefined();
  expect(w.regAlarm.time).toBe((nowS() + 60) * 1000 + 1000);
  vi.setSystemTime(Date.now() + 61_000);
  await w.reg.alarm();
  expect(closesHeader(await q.drain({ requestId: rand(16), cap: c.receive }))).toBeDefined();
  // an owner's queue ignores the call even if a guest's key named it
  const owner = await w.guestQueue(adm, false);
  await owner.q.guestEnded(nowS(), true);
  expect((await owner.q.deposit({ requestId: rand(16), envelope: sealed(), cap: owner.c.deposit })).ok).toBe(true);
  expect(closesHeader(await owner.q.drain({ requestId: rand(16), cap: owner.c.receive }))).toBeUndefined();
});

it("a guest who names another guest's queue cannot close it by leaving", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T12:00:00Z"));
  const w = await world();
  const victim = await w.join();
  const { q, c } = await w.guestQueue(victim.adm);
  const other = await w.join();
  // Counted for the address (contacts know it), though the queue itself refuses the create.
  const otherId = w.admit(other.adm, `q:${hex(c.receive.slice(0, 16))}`);
  await w.reg.remove(otherId as string, nowS());
  await w.reg.alarm();
  expect(closesHeader(await q.drain({ requestId: rand(16), cap: c.receive }))).toBeUndefined();
  expect((await q.deposit({ requestId: rand(16), envelope: sealed(), cap: c.deposit })).ok).toBe(true);
});
