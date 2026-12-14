// SPDX-License-Identifier: AGPL-3.0-or-later
// The SfuRoom's upkeep (ADR-0305 rule 8): every started minute of a pulled track is charged at its layer's ceiling, a seat that
// stops checking in is closed, a spent budget closes every pull, and an expired room ends. The production class runs on the
// SQLite storage surface with a fake clock, the Realtime stand-in and a meter stub.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeSfuRoom, decodeSfuSessionReply, type SfuPullItem } from "@om/home-wire";
import type { Reply } from "../src/util";
import { rand } from "./kit";
import { APP, StandIn, TOKEN } from "./realtime-standin";

const BASE = "https://realtime.test/v1";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
}));

function storage(db: DatabaseSync) {
  return {
    sql: {
      exec(query: string, ...bindings: SQLInputValue[]) {
        const statement = db.prepare(query);
        if (statement.columns().length > 0) return { toArray: () => statement.all(...bindings) };
        statement.run(...bindings);
        return { toArray: () => [] };
      },
    },
    setAlarm: () => Promise.resolve(),
    deleteAlarm: () => Promise.resolve(),
    deleteAll: () => {
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) db.exec(`DROP TABLE "${name}"`);
      return Promise.resolve();
    },
  };
}

interface Room {
  create(roomId: Uint8Array, seats: number): Promise<Reply>;
  session(cap: Uint8Array, req: { offer: string; publish: { mid: string; kind: 1 | 2 }[] }): Promise<Reply>;
  tracks(cap: Uint8Array): Promise<Reply>;
  pull(cap: Uint8Array, items: SfuPullItem[]): Promise<Reply>;
  alarm(): Promise<void>;
}

const body = (r: Reply): Uint8Array => { if (!r.ok) throw new Error(r.error); return r.body; };
const errorOf = (r: Reply): string => (r.ok ? "ok" : r.error);

describe("SfuRoom upkeep", () => {
  let t0: number;
  let charges: number[];
  let budgetOk: boolean;
  let standIn: StandIn;
  let room: Room;
  let host: Uint8Array, guest: Uint8Array;
  const audio = { index: 0, serial: 0 }, video = { index: 0, serial: 1 };
  const at = (seconds: number): void => { vi.setSystemTime((t0 + seconds) * 1000); };

  beforeEach(async () => {
    vi.useFakeTimers();
    t0 = 1_800_000_000;
    at(0);
    charges = [];
    budgetOk = true;
    standIn = new StandIn(BASE);
    const meter = { mediaCharge: (bytes: number) => { if (!budgetOk) return false; charges.push(bytes); return true; } };
    const env = {
      OM_REALTIME_API_BASE: BASE, OM_REALTIME_APP_ID: APP, OM_REALTIME_APP_TOKEN: TOKEN, REALTIME_API: { fetch: standIn.fetch },
      USAGE: { idFromName: () => "meter", get: () => meter },
    };
    const { SfuRoom } = await import(/* @vite-ignore */ fileURLToPath(new URL("../src/sfu.ts", import.meta.url))) as { SfuRoom: new (ctx: unknown, env: unknown) => Room };
    room = new SfuRoom({ storage: storage(new DatabaseSync(":memory:")) }, env);
    const made = decodeSfuRoom(body(await room.create(rand(16), 2)), t0);
    [host, guest] = made.capabilities as [Uint8Array, Uint8Array];
    decodeSfuSessionReply(body(await room.session(host, { offer: "o", publish: [{ mid: "0", kind: 1 }, { mid: "1", kind: 2 }] })));
    body(await room.session(guest, { offer: "o", publish: [] }));
  });
  afterEach(() => { vi.useRealTimers(); });

  it("charges the first minute when pulled and each further started minute, at the layer's ceiling", async () => {
    body(await room.pull(guest, [{ track: audio }, { track: video, layer: 1 }]));
    expect(charges).toEqual([300_000 + 5_250_000]);
    at(30); body(await room.tracks(guest)); body(await room.tracks(host)); await room.alarm();
    expect(charges).toHaveLength(1); // the paid minute has not run out
    body(await room.pull(guest, [{ track: video, layer: 2 }])); // a dearer layer pays the rest of this minute now (C-4)
    expect(charges[1]).toBe(13_500_000 - 5_250_000);
    body(await room.pull(guest, [{ track: video, layer: 1 }])); // a cheaper one is not refunded
    expect(charges).toHaveLength(2);
    body(await room.pull(guest, [{ track: video, layer: 2 }]));
    expect(charges[2]).toBe(13_500_000 - 5_250_000);
    charges.splice(1, 2);
    at(60); body(await room.tracks(guest)); body(await room.tracks(host)); await room.alarm();
    expect(charges[1]).toBe(300_000 + 13_500_000); // the next minute at the new layer
    at(119); body(await room.tracks(guest)); body(await room.tracks(host)); await room.alarm();
    expect(charges).toHaveLength(2);
    at(120); body(await room.tracks(guest)); body(await room.tracks(host)); await room.alarm();
    expect(charges).toHaveLength(3);
  });

  it("refuses a pull that lists the same track twice, and charges nothing for it", async () => {
    expect(errorOf(await room.pull(guest, [{ track: audio }, { track: audio }]))).toBe("invalid_request");
    expect(charges).toEqual([]);
  });

  it("closes a seat that stops checking in, and charges nothing more for it", async () => {
    body(await room.pull(guest, [{ track: audio }]));
    const guestSession = standIn.sessions.get("s1");
    expect(guestSession?.pulled.size).toBe(1);
    at(50); body(await room.tracks(host)); await room.alarm(); // the guest last checked in at 0
    expect(guestSession?.pulled.size).toBe(0);
    expect(errorOf(await room.pull(guest, [{ track: audio }]))).toBe("invalid_request"); // its session is gone
    at(70); body(await room.tracks(host)); await room.alarm();
    expect(charges).toEqual([300_000]);
  });

  it("closes every pull when the month's budget runs out, and refuses new pulls for the month", async () => {
    body(await room.pull(guest, [{ track: video, layer: 1 }]));
    budgetOk = false;
    at(60); body(await room.tracks(guest)); body(await room.tracks(host)); await room.alarm();
    expect(standIn.sessions.get("s1")?.pulled.size).toBe(0);
    budgetOk = true;
    const refused = await room.pull(guest, [{ track: audio }]);
    expect(errorOf(refused)).toBe("quota");
  });

  it("ends an expired room and closes everything at the forwarder", async () => {
    body(await room.pull(guest, [{ track: audio }]));
    at(12 * 3600); await room.alarm();
    expect(standIn.sessions.get("s0")?.local.size).toBe(0);
    expect(standIn.sessions.get("s1")?.pulled.size).toBe(0);
    expect(errorOf(await room.tracks(host))).toBe("unauthorized");
  });
});
