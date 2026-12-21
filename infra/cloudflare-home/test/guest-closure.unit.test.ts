// SPDX-License-Identifier: AGPL-3.0-or-later
// R-266 / PC-D06 against the production guest registry and queue classes, with the SQLite storage surface and a moving clock: once a
// guest's place ends (removed, left, or the grant ran out) its queues keep working for the 30-day floor, announce the end on every drain,
// answer deposits with a typed `moved` once the guest says it moved, and then close with the ordinary closed answer (`revoked`).
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import type { Reply } from "../src/util";
import { newCaps, rand, sealed } from "./kit";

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
      deleteAll: () => Promise.resolve(),
    },
    setWebSocketAutoResponse() {},
    getWebSockets: () => [],
  };
}

interface Q {
  create(r: { requestId: Uint8Array; receiveCap: Uint8Array; depositCap: Uint8Array; adminCap: Uint8Array }, guest?: boolean): Promise<Reply>;
  deposit(r: { requestId: Uint8Array; envelope: Uint8Array; cap: Uint8Array }): Promise<Reply>;
  drain(r: { requestId: Uint8Array; cap: Uint8Array }): Promise<Reply>;
  guestEnded(endedAt: number, moved: boolean): Promise<void>;
  alarm(): Promise<void>;
}
interface R {
  mint(pass: string, expiresAt: number, now: number): unknown;
  redeem(pass: string, adm: string, now: number): Promise<{ ok: boolean }>;
  admit(adm: string, key: string, now: number): boolean;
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
  const regAlarm: Alarm = { time: undefined };
  const reg = new GuestRegistry(context(new DatabaseSync(":memory:"), regAlarm), { QUEUES });
  const guestQueue = async (adm: string, guest = true) => {
    const alarm: Alarm = { time: undefined };
    const q = new MailboxQueue(context(new DatabaseSync(":memory:"), alarm), {});
    const c = newCaps();
    const key = `q:${hex(c.receive.slice(0, 16))}`;
    if (guest) expect(reg.admit(adm, key, nowS())).toBe(true);
    expect((await q.create({ requestId: rand(16), receiveCap: c.receive, depositCap: c.deposit, adminCap: c.admin }, guest)).ok).toBe(true);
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
  return { reg, regAlarm, guestQueue, join, queues };
}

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
