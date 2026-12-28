// The host driver for groups over the real carriage (ADR-0189): settle, drain the outbox in order, the 1:1 lane, per-Room polling,
// held frames, route updates, retry and restart. The first block scripts Core (no wasm); the second runs two real wasm Cores with
// OpenMLS over the in-memory provider (needs `pnpm --filter @om/core-wasm build:wasm:groups`; skipped, loudly, only if absent).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { asConversationId, asGroupId, asOperationId, asProfileId, captureProfileContext } from "@om/platform-api";
import type { ConfirmationToken, ConversationId, GroupEvent, GroupStep, GroupTarget, GroupWire, HomeSummary, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { createCoreRuntime, instantiateCore } from "./index";
import type { WasmCoreClient } from "./index";
import { createGroupDriver } from "./groups-driver";
import type { FrameSend, GroupCarriageStatus, GroupCore, GroupOutItem, LargeFrameRef, LargePieceRef, LargePrepared } from "./groups-driver";
import { createGroupFaults } from "./groups-loopback";
import type { GroupFaults } from "./groups-loopback";
import { createMemoryKv, createMemoryProvider, TEST_RELAY_URI } from "./test-support";
import type { MemoryKv, MemoryProvider } from "./test-support";
import type { DepositRevocation, QueueRetirement, Inbound, RoomRouteMint, NetCall, NetResult, Provider } from "./types";

const P = asProfileId("p1");
const ctx: ProfileExecutionContext = captureProfileContext(P, "g1" as never);
const dev = (n: number): GroupTarget => ({ device: `d${String(n)}`, account: "a1" });
const empty: GroupStep = { ok: true, events: [], out: [] };
const entry = { relayUri: TEST_RELAY_URI, capability: "c4".repeat(16) + "00".repeat(16) };

/** A scripted Core: a durable-looking outbox, a queue of answers for `do`, and a record of every call made. */
function scripted(over: { steps?: GroupStep[]; lane?: (rel: string, wire: GroupWire) => { ok: true } | { ok: false; refused: string }; seal?: (item: GroupOutItem) => FrameSend } = {}): GroupCore & {
  calls: string[]; box: GroupOutItem[]; mailboxes: { mailbox: string; relayUri: string }[]; routeOwed: string[]; pendingFrames: number; laneKept: GroupWire[]; laneLost: number; received: string[]; frameAnswers: Map<string, GroupStep>;
} {
  const steps = [...(over.steps ?? [])];
  const c = {
    calls: [] as string[], box: [] as GroupOutItem[], mailboxes: [] as { mailbox: string; relayUri: string }[], routeOwed: [] as string[], pendingFrames: 0, laneKept: [] as GroupWire[], laneLost: 0, received: [] as string[], frameAnswers: new Map<string, GroupStep>(),
    available: () => true,
    do: (_c: ProfileExecutionContext, i: { kind: string }) => { c.calls.push(`do:${i.kind}`); return Promise.resolve(steps.shift() ?? empty); },
    receive: () => Promise.resolve(empty),
    list: () => [], get: () => null, invites: () => [], messages: () => [], notices: () => [],
    settle: () => { c.calls.push("settle"); return Promise.resolve(empty); },
    outbox: () => [...c.box],
    status: (): GroupCarriageStatus => ({ mailboxes: c.mailboxes, routeOwed: c.routeOwed, outbox: c.box.length, pending: c.pendingFrames, laneOut: c.laneKept.length, laneLost: c.laneLost }),
    frameSend: (_c: ProfileExecutionContext, to: GroupTarget, wire: GroupWire): Promise<FrameSend> => {
      const item = c.box.find((i) => i.wire === wire && i.to === to);
      c.calls.push(`seal:${wire.t}`);
      if (item === undefined) return Promise.resolve({ ok: false, refused: "unknown" });
      return Promise.resolve(over.seal?.(item) ?? { ok: true, sealed: [{ device: "device" in to ? to.device : "", wrapper: `w${String(item.id)}`, entry }] });
    },
    outboxDone: (_c: ProfileExecutionContext, ids: readonly number[]) => { c.calls.push(`done:${ids.join(",")}`); c.box = c.box.filter((i) => !ids.includes(i.id)); return Promise.resolve(); },
    laneSend: (_c: ProfileExecutionContext, rel: string, wire: GroupWire) => { c.calls.push(`lane:${wire.t}`); return Promise.resolve(over.lane?.(rel, wire) ?? { ok: true as const }); },
    laneFlush: () => {
      const w = c.laneKept[0];
      if (w === undefined) return Promise.resolve({ ok: true as const, moved: false });
      c.calls.push(`lane:${w.t}`);
      const r = over.lane?.("r", w) ?? { ok: true as const };
      if (!r.ok) return Promise.resolve(r);
      c.laneKept.shift();
      return Promise.resolve({ ok: true as const, moved: true });
    },
    lanePump: () => { c.calls.push("pump"); return Promise.resolve(empty); },
    frameReceive: (_c: ProfileExecutionContext, wrapper: string) => { c.received.push(wrapper); return Promise.resolve(c.frameAnswers.get(wrapper) ?? empty); },
    pendingRefresh: () => { c.calls.push("refresh"); return Promise.resolve(); },
    pendingRetry: () => { c.calls.push("retry"); return Promise.resolve(empty); },
    routeUpdate: (_c: ProfileExecutionContext, room: string) => { c.calls.push(`route_update:${room}`); c.routeOwed = c.routeOwed.filter((r) => r !== room); c.box.push(item(900, { device: "d9", account: "a9" }, "route_update")); return Promise.resolve({ ok: true as const, queued: 1 }); },
    held: () => ({ invitations: [], overflow: { invites: 0, replies: 0 } }),
    ackHeldOverflow: () => Promise.resolve(),
    routeRevoked: (_ctx: ProfileExecutionContext, grant: DepositRevocation) => { c.calls.push(`revoked:${grant.id}`); return Promise.resolve(); },
    routesExpire: () => { c.calls.push("expire"); return Promise.resolve([] as { relayUri: string; mailbox: string; id: string }[]); },
    queueRetires: () => { c.calls.push("retires"); return Promise.resolve([] as QueueRetirement[]); },
    queueRetired: (_c: ProfileExecutionContext, q: QueueRetirement) => { c.calls.push(`retired:${q.requestId}`); return Promise.resolve(); },
    largePrepare: (): Promise<LargePrepared> => Promise.resolve({ ok: false, refused: "frame_not_large" }),
    largeReceipt: () => Promise.resolve({ ok: false as const, refused: "large_unknown" }),
    largeSend: (): Promise<FrameSend> => Promise.resolve({ ok: false, refused: "large_not_uploaded" }),
    largeRef: (): LargeFrameRef | null => null,
    frameReceiveLarge: () => Promise.resolve<GroupStep>({ ok: false, refused: "large_frame_integrity" }),
    pendingLarge: (): readonly string[] => [],
  };
  return c;
}
const item = (id: number, to: GroupTarget, t = "app"): GroupOutItem => ({ id, intentId: null, to, wire: { t, n: id } });

/** A provider that records deposits, fails them on demand and serves scripted mailboxes. */
function relay(): Provider & { deposits: string[]; fail: Set<number>; boxes: Map<string, Inbound[]>; acks: number[]; revoked: string[]; reject: boolean; n: number } {
  const r = {
    deposits: [] as string[], fail: new Set<number>(), boxes: new Map<string, Inbound[]>(), acks: [] as number[], revoked: [] as string[], reject: false, n: 0,
    perform(call: NetCall): Promise<NetResult> {
      if (call.call === "ack") { r.acks.push(call.seq); return Promise.resolve({ result: "ok" }); }
      if (call.call !== "deposit") return Promise.resolve({ result: "ok" });
      r.n++;
      if (r.fail.has(r.n)) return Promise.resolve({ result: "err", error: { kind: "unavailable" } });
      if (r.reject) return Promise.resolve({ result: "err", error: { kind: "rejected", reason: "unauthorized" } });
      r.deposits.push(call.bytes);
      return Promise.resolve({ result: "ok" });
    },
    poll: (mailbox: string, after: number): Promise<readonly Inbound[]> => Promise.resolve((r.boxes.get(mailbox) ?? []).filter((i) => i.seq > after)),
    revokeDeposit: (grant: DepositRevocation): Promise<void> => { r.revoked.push(grant.id); return Promise.resolve(); },
  };
  return r;
}
const mk = (core: GroupCore, provider: Provider, kv: MemoryKv, topUp: () => Promise<void> = () => Promise.resolve()): ReturnType<typeof createGroupDriver> =>
  createGroupDriver({ core, provider, storage: () => kv, contextFor: () => ctx, topUp, retryMs: 0 });

describe("group driver (scripted Core)", () => {
  it("is unavailable, and refuses every step, when the module has no engine", async () => {
    const core = scripted();
    core.available = () => false;
    const d = mk(core, relay(), createMemoryKv());
    expect(d.available()).toBe(false);
    expect(await d.do(ctx, { kind: "send_text", conversationId: asGroupId("aa"), text: "x" })).toEqual({ ok: false, refused: "groups_unavailable" });
    expect(await d.flush(ctx)).toBe(false);
    expect(core.calls).toEqual([]);
  });

  it("passes the optional queries on to Core", () => {
    const core = Object.assign(scripted(), { communities: () => [{ id: "s1", name: "Neighbours", mine: true, groups: [] }], topics: () => [] });
    const d = mk(core, relay(), createMemoryKv());
    expect(d.communities?.(ctx).map((c) => c.name)).toEqual(["Neighbours"]);
    expect(d.topics?.(ctx, asGroupId("g"))).toEqual([]);
    d.dispose();
  });

  it("settles after each durable step and first thing at start-up", async () => {
    const core = scripted();
    const d = mk(core, relay(), createMemoryKv());
    await d.do(ctx, { kind: "send_text", conversationId: asGroupId("aa"), text: "x" });
    await d.idle();
    expect(core.calls.slice(0, 2)).toEqual(["do:send_text", "settle"]);
    core.calls.length = 0;
    await d.flush(ctx); // a restart: nothing is waiting for a report, Core is simply asked first
    expect(core.calls[0]).toBe("settle");
  });

  it("asks Core for due key updates at start-up, then about hourly, and settles what they queued (ADR-0331)", async () => {
    const core = scripted();
    let t = 1_000_000;
    const now = vi.spyOn(Date, "now").mockImplementation(() => t);
    try {
      const upd: GroupStep = { ok: true, events: [], out: [{ to: dev(1), wire: { t: "key_update" } }] };
      const answers = [upd, empty];
      core.keyUpdates = () => { core.calls.push("keys"); return Promise.resolve(answers.shift() ?? empty); };
      const d = mk(core, relay(), createMemoryKv());
      await d.flush(ctx);
      expect(core.calls.slice(0, 3)).toEqual(["settle", "keys", "settle"]); // the update's Commit is settled like any other
      core.calls.length = 0;
      await d.flush(ctx);
      expect(core.calls).not.toContain("keys"); // not again within the hour
      t += 3_600_000;
      await d.flush(ctx);
      expect(core.calls.filter((c) => c === "keys")).toEqual(["keys"]);
    } finally {
      now.mockRestore();
    }
  });

  it("drains the outbox in order: seal, deposit, then done; an outage keeps order and repeats the same item", async () => {
    const core = scripted();
    core.box = [item(1, dev(1)), item(2, dev(1)), item(3, dev(1))];
    const r = relay();
    r.fail.add(2); // the second deposit finds the relay down
    const d = mk(core, r, createMemoryKv());
    await d.flush(ctx);
    expect(r.deposits).toEqual(["w1"]); // w2 failed, w3 did not overtake it
    expect(core.box.map((i) => i.id)).toEqual([2, 3]);
    expect(core.calls.filter((c) => c.startsWith("done"))).toEqual(["done:1"]);
    expect(await d.pending(ctx)).toBe(2);
    await d.flush(ctx);
    expect(r.deposits).toEqual(["w1", "w2", "w3"]);
    expect(core.box).toEqual([]);
  });

  it("reports many deposits in one call, and what went before a failure", async () => {
    const core = scripted();
    const r = relay();
    core.box = Array.from({ length: 70 }, (_, i) => item(i + 1, dev(i)));
    const d = mk(core, r, createMemoryKv());
    r.fail.add(68);
    await d.flush(ctx);
    const reports = (): number[] => core.calls.filter((c) => c.startsWith("done:")).map((c) => c.slice(5).split(",").length);
    expect(reports()).toEqual([1, 2, 4, 8, 16, 32, 6]);
    expect(core.box.map((i) => i.id)).toEqual([68]);
    await d.flush(ctx);
    expect(reports()).toEqual([1, 2, 4, 8, 16, 32, 6, 1]);
    expect(core.box).toEqual([]);
  });

  it("a member whose delivery service is down or full does not hold back the others", async () => {
    const core = scripted({ seal: (i) => ({ ok: true, sealed: [{ device: "", wrapper: `${"device" in i.to ? i.to.device : ""}:${String(i.id)}`, entry }] }) });
    const r = relay();
    const perform = r.perform.bind(r);
    const down = new Set(["d1", "d2", "d3", "d4"]);
    let tries = 0;
    r.perform = (call) => {
      if (call.call === "deposit" && down.has(call.bytes.split(":")[0] ?? "")) { tries++; return Promise.resolve({ result: "err", error: { kind: "unavailable" } }); }
      return perform(call);
    };
    // Four members in a row cannot be reached; two that can come after them.
    core.box = [item(1, dev(1)), item(2, dev(1)), item(3, dev(2)), item(4, dev(3)), item(5, dev(4)), item(6, dev(5)), item(7, dev(6))];
    const d = mk(core, r, createMemoryKv());
    await d.flush(ctx);
    expect(tries).toBe(3); // three in a row: it could be this device that is offline, so the pass ends there
    await d.flush(ctx);
    expect(r.deposits).toEqual(["d5:6", "d6:7"]);
    expect(core.box.map((i) => i.id)).toEqual([1, 2, 3, 4, 5]);
    down.clear();
    await d.flush(ctx);
    expect(core.box).toEqual([]);
    expect(r.deposits.indexOf("d1:1")).toBeLessThan(r.deposits.indexOf("d1:2"));
  });

  it("repeats a pass that could not finish at one steady pace, however often something else asks for a pass", async () => {
    vi.useFakeTimers();
    try {
      const core = scripted();
      core.box = [item(1, dev(1))];
      const r = relay();
      r.perform = () => Promise.resolve({ result: "err", error: { kind: "unavailable" } });
      const d = createGroupDriver({ core, provider: r, storage: () => createMemoryKv(), contextFor: () => ctx, topUp: () => Promise.resolve(), retryMs: 2000 });
      const passes = (): number => core.calls.filter((c) => c === "pump").length;
      for (let i = 0; i < 20; i++) { await d.flush(ctx); await vi.advanceTimersByTimeAsync(3000); } // a minute offline, with the app's own polls
      const before = passes();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(passes() - before).toBeLessThanOrEqual(10);
      d.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("a report that cannot be stored does not repeat a whole batch of deposits on every try", async () => {
    const core = scripted();
    const r = relay();
    core.box = Array.from({ length: 70 }, (_, i) => item(i + 1, dev(i)));
    const d = mk(core, r, createMemoryKv());
    const done = core.outboxDone.bind(core);
    core.outboxDone = () => Promise.reject(new Error("could not persist"));
    for (let i = 0; i < 3; i++) await d.flush(ctx);
    expect(r.deposits).toEqual(["w1", "w1", "w1"]);
    expect(core.box).toHaveLength(70);
    core.outboxDone = done;
    await d.flush(ctx);
    expect(core.box).toEqual([]);
  });

  it("a page that closes after a few deposits has reported most of them", async () => {
    const core = scripted();
    const r = relay();
    core.box = Array.from({ length: 70 }, (_, i) => item(i + 1, dev(i)));
    const perform = r.perform.bind(r);
    r.perform = (call) => (r.deposits.length >= 10 ? new Promise<NetResult>(() => undefined) : perform(call)); // the page is gone
    void mk(core, r, createMemoryKv()).flush(ctx);
    await vi.waitFor(() => { expect(r.deposits).toHaveLength(10); });
    expect(core.box[0]?.id).toBe(8); // 1, 2 and 4 were reported; only 8 to 10 go again
  });

  it("a destination without a usable route waits; the others go ahead", async () => {
    const core = scripted({ seal: (i) => ("device" in i.to && i.to.device === "d1" ? { ok: false, refused: "route_missing" } : { ok: true, sealed: [{ device: "d2", wrapper: `w${String(i.id)}`, entry }] }) });
    core.box = [item(1, dev(1)), item(2, dev(1)), item(3, dev(2))];
    const r = relay();
    const d = mk(core, r, createMemoryKv());
    await d.flush(ctx);
    expect(r.deposits).toEqual(["w3"]);
    expect(core.box.map((i) => i.id)).toEqual([1, 2]); // nothing was dropped and nothing for d1 reordered
  });

  it("tops up route offers when sealing needs one, then seals", async () => {
    let offers = 0;
    const core = scripted({ seal: (i) => (offers === 0 ? { ok: false, refused: "no_route_offer" } : { ok: true, sealed: [{ device: "d1", wrapper: `w${String(i.id)}`, entry }] }) });
    core.box = [item(1, dev(1))];
    const r = relay();
    const d = mk(core, r, createMemoryKv(), () => { offers = 4; return Promise.resolve(); });
    await d.flush(ctx);
    expect(r.deposits).toEqual(["w1"]);
  });

  it("a relay that refuses a route for good ends the item and is counted; it does not block the group", async () => {
    const core = scripted();
    core.box = [item(1, dev(1)), item(2, dev(2))];
    const r = relay();
    r.reject = true;
    const d = mk(core, r, createMemoryKv());
    const seen: unknown[] = [];
    d.onEvents?.((_p, ev) => seen.push(...ev));
    await d.flush(ctx);
    expect(core.box).toEqual([]);
    expect(d.dropped()).toBe(2);
    expect(seen).toContainEqual({ kind: "undeliverable", count: 2 });
  });

  it("keeps route distribution owed when the destination relay refuses the frame", async () => {
    const core = scripted(); core.box = [item(1, dev(1), "route_update")];
    const r = relay(); r.reject = true;
    const d = mk(core, r, createMemoryKv());
    await d.flush(ctx); d.dispose();
    expect(core.box.map((i) => i.id)).toEqual([1]);
    expect(d.dropped()).toBe(0);
    r.reject = false;
    const next = mk(core, r, createMemoryKv());
    await next.flush(ctx); next.dispose();
    expect(core.box).toEqual([]);
  });

  it("Core keeps an Invite, Accept or Decline until its 1:1 queue takes it; the driver keeps nothing and asks again", async () => {
    const kv = createMemoryKv();
    const core = scripted({ lane: () => ({ ok: false, refused: "no_route_offer" }) });
    core.laneKept = [{ t: "accept", n: 1 }];
    const d1 = mk(core, relay(), kv);
    await d1.flush(ctx);
    expect(await d1.pending(ctx)).toBe(1); // still Core's: nothing of it is in the driver's own storage
    const listed = await kv.list();
    expect(listed.ok ? listed.keys.filter((k) => k.startsWith("gdrv/lane") || k.startsWith("gdrv/dep")) : []).toEqual([]);
    d1.dispose();
    // after a restart Core still holds it, so the next pass moves it
    core.laneKept = [{ t: "accept", n: 1 }];
    const second = scripted();
    second.laneKept = [{ t: "accept", n: 1 }, { t: "decline", n: 2 }];
    await mk(second, relay(), kv).flush(ctx);
    expect(second.calls.filter((c) => c.startsWith("lane:"))).toEqual(["lane:accept", "lane:decline"]);
    expect(await mk(second, relay(), kv).pending(ctx)).toBe(0);
  });

  it("tells the client when Core dropped a lane item for good", async () => {
    const core = scripted();
    core.laneLost = 2;
    const d = mk(core, relay(), createMemoryKv());
    const seen: unknown[] = [];
    d.onEvents?.((_p, ev) => seen.push(...ev));
    await d.flush(ctx);
    expect(seen).toContainEqual({ kind: "undeliverable", count: 2 });
  });

  it("polls each per-Room mailbox in order, acknowledges after the step, and never repeats a frame (also across a restart)", async () => {
    const core = scripted();
    core.mailboxes = [{ mailbox: "m1", relayUri: TEST_RELAY_URI }];
    core.frameAnswers.set("f2", { ok: false, refused: "frame_invalid" }); // a drop changes nothing and is not repeated
    const r = relay();
    r.boxes.set("m1", [{ seq: 2, bytes: "f2" }, { seq: 1, bytes: "f1" }, { seq: 3, bytes: "f3" }]);
    const kv = createMemoryKv();
    const d = mk(core, r, kv);
    await d.flush(ctx);
    expect(core.received).toEqual(["f1", "f2", "f3"]);
    expect(r.acks).toEqual([1, 2, 3]);
    d.dispose();
    const again = scripted();
    again.mailboxes = core.mailboxes;
    await mk(again, r, kv).flush(ctx);
    expect(again.received).toEqual([]);
  });

  it("reads what waits in the Rooms before it joins a running call, and does not join while no mailbox answers (ADR-0383)", async () => {
    const core = scripted();
    core.mailboxes = [{ mailbox: "m1", relayUri: "r1" }, { mailbox: "m2", relayUri: "r2" }];
    const r = relay();
    r.boxes.set("m2", [{ seq: 1, bytes: "removal" }]);
    const up = relay();
    up.boxes = r.boxes;
    let down = ["m1", "m2"];
    r.poll = (mailbox, after) => (down.includes(mailbox) ? Promise.reject(new Error("no answer")) : up.poll(mailbox, after));
    const heardAtJoin: number[] = [];
    core.do = () => { heardAtJoin.push(core.received.length); return Promise.resolve(empty); };
    const d = mk(core, r, createMemoryKv());
    const join = (callId?: string): Promise<GroupStep> => d.do(ctx, { kind: "join_call", conversationId: asGroupId("aa"), ...(callId === undefined ? {} : { callId }) });
    expect(await join("11".repeat(16))).toEqual({ ok: false, refused: "unavailable" });
    expect(heardAtJoin).toEqual([]);
    expect(await join()).toMatchObject({ ok: true }); // a call of one's own has nobody in it yet
    down = ["m1"]; // one old Home that never answers again must not end calls
    expect(await join("11".repeat(16))).toMatchObject({ ok: true });
    await d.idle();
    expect(heardAtJoin).toEqual([0, 1]);
  });

  it("after a poll, held frames ask for the missing heads and are retried", async () => {
    const core = scripted();
    core.pendingFrames = 1;
    await mk(core, relay(), createMemoryKv()).flush(ctx);
    expect(core.calls).toEqual(expect.arrayContaining(["refresh", "retry"]));
    expect(core.calls.indexOf("refresh")).toBeLessThan(core.calls.indexOf("retry"));
  });

  it("after a removal asks Core for a route update, which Core queues in its outbox; the driver deposits it, repeats it after an outage and revokes what expired", async () => {
    const core = scripted();
    core.routeOwed = ["room1"];
    const r = relay();
    r.fail.add(1);
    const d = mk(core, r, createMemoryKv());
    await d.flush(ctx);
    expect(core.calls).toContain("route_update:room1");
    expect(r.deposits).toEqual([]); // the relay was down
    expect(core.box.length).toBe(1); // the frame is still Core's, not the driver's
    expect(await d.pending(ctx)).toBe(1);
    d.dispose();
    await mk(core, r, createMemoryKv()).flush(ctx);
    expect(r.deposits).toEqual(["w900"]);
    expect(core.box).toEqual([]);
    expect(core.calls.filter((c) => c === "route_update:room1").length).toBe(1);
    const third = scripted();
    third.routesExpire = () => Promise.resolve([{ relayUri: TEST_RELAY_URI, mailbox: "mailbox1", id: "cap1" }]);
    await mk(third, r, createMemoryKv()).flush(ctx);
    expect(r.revoked).toEqual(["cap1"]);
    expect(third.calls).toContain("revoked:cap1");
  });

  it("retires a due queue only at the Home named, clears the debt only on an acknowledgement and retries otherwise", async () => {
    const q: QueueRetirement = { relayUri: TEST_RELAY_URI, mailbox: "aa".repeat(16), requestId: "bb".repeat(16) };
    const sent: QueueRetirement[] = [];
    let answer: () => Promise<"retired" | "unsupported"> = () => Promise.reject(new Error("reply lost"));
    const core = scripted();
    core.queueRetires = () => { core.calls.push("retires"); return Promise.resolve([q]); };
    const provider: Provider = { ...relay(), retireQueue: (r) => { sent.push(r); return answer(); } };
    const d = mk(core, provider, createMemoryKv());
    await d.flush(ctx);
    expect(sent).toEqual([q]);
    expect(core.calls.some((c) => c.startsWith("retired:"))).toBe(false); // a lost reply leaves the debt in Core
    answer = () => Promise.resolve("unsupported");
    await d.flush(ctx);
    expect(core.calls.some((c) => c.startsWith("retired:"))).toBe(false); // a Home without the operation is not an acknowledgement
    answer = () => Promise.resolve("retired");
    await d.flush(ctx);
    expect(core.calls).toContain(`retired:${q.requestId}`);
    expect(sent.every((r) => r.relayUri === q.relayUri && r.requestId === q.requestId)).toBe(true);
    d.dispose();
  });

  it("reports background events to a listener", async () => {
    const core = scripted();
    core.mailboxes = [{ mailbox: "m1", relayUri: TEST_RELAY_URI }];
    const ev: GroupEvent = { kind: "held", reason: "head_missing" };
    core.frameAnswers.set("f1", { ok: true, events: [ev], out: [] });
    const r = relay();
    r.boxes.set("m1", [{ seq: 1, bytes: "f1" }]);
    const d = mk(core, r, createMemoryKv());
    const seen: GroupEvent[] = [];
    d.onEvents?.((_p, e) => { seen.push(...e); });
    await d.flush(ctx);
    expect(seen).toEqual([ev]);
  });
});

// ------------------------------------------------------------------------------------------------ real Cores
const WITH_GROUPS = join(import.meta.dirname, "../dist/om_wasm_groups.wasm");
const HOME: HomeSummary = { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] };
const op = asOperationId;
if (!existsSync(WITH_GROUPS)) console.warn("om_wasm_groups.wasm not built: run `pnpm --filter @om/core-wasm build:wasm:groups`; skipping the driver suite over real Cores");

interface Boot { rt: WasmCoreClient; ctx: ProfileExecutionContext; id: ProfileId; kv: MemoryKv }
interface Party extends Boot { rel: ConversationId }

async function boot(provider: Provider, id: ProfileId, kv: MemoryKv = createMemoryKv(), driver = true): Promise<Boot> {
  const core = await instantiateCore(readFileSync(WITH_GROUPS));
  const rt = await createCoreRuntime({ core, provider, storage: () => kv, home: HOME, autoDrain: false, retryMs: 0, ...(driver ? { groupDriver: { retryMs: 0 } } : {}) });
  return { rt, ctx: await rt.openProfile(id), id, kv };
}
async function settle(...ps: Boot[]): Promise<void> {
  for (let i = 0; i < 20; i++) for (const p of ps) await p.rt.flush(p.id);
  for (const p of ps) await p.rt.idle();
}
async function connect(): Promise<{ alice: Party; bob: Party; faults: GroupFaults; relay: MemoryProvider }> {
  const relayStore = createMemoryProvider();
  const faults = createGroupFaults(relayStore);
  const a = await boot(faults.provider("alice"), asProfileId("alice"));
  const b = await boot(faults.provider("bob"), asProfileId("bob"));
  await a.rt.dispatch({ kind: "CreateIdentityProfile", ctx: a.ctx, operationId: op("a-create"), label: "Alice" });
  await b.rt.dispatch({ kind: "CreateIdentityProfile", ctx: b.ctx, operationId: op("b-create"), label: "Bob" });
  await settle(a, b);
  await a.rt.dispatch({ kind: "CreateInvite", ctx: a.ctx, operationId: op("a-invite") });
  await settle(a, b);
  const invite = await a.rt.query({ kind: "GetInvite", ctx: a.ctx, operationId: op("a-invite") });
  if (!invite) throw new Error("no invite");
  await b.rt.dispatch({ kind: "AcceptInvitation", ctx: b.ctx, operationId: op("b-accept"), link: invite.link });
  await settle(a, b);
  const [intro] = await a.rt.query({ kind: "GetIntroductions", ctx: a.ctx });
  if (!intro) throw new Error("no introduction");
  await a.rt.dispatch({ kind: "AcceptIntroduction", ctx: a.ctx, operationId: op("a-intro"), requestId: intro.id });
  await settle(a, b);
  const [ac] = await a.rt.query({ kind: "GetConversationList", ctx: a.ctx });
  const [bc] = await b.rt.query({ kind: "GetConversationList", ctx: b.ctx });
  if (!ac || !bc) throw new Error("no conversation");
  return { alice: { ...a, rel: asConversationId(ac.id) }, bob: { ...b, rel: asConversationId(bc.id) }, faults, relay: relayStore };
}
const texts = (p: Boot, conv: ReturnType<typeof asGroupId>): string[] => p.rt.groups.messages(p.ctx, conv).map((m) => m.text);

describe.skipIf(!existsSync(WITH_GROUPS))("the driver over two real wasm Cores with OpenMLS, through the sealed carriage", () => {
  it("makes a group link right after a restart, when no other command has run yet", async () => {
    const { alice, bob, faults } = await connect();
    expect((await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Walkers", relationshipIds: [alice.rel] })).ok).toBe(true);
    await settle(alice, bob);
    const conversationId = asGroupId(alice.rt.groups.list(alice.ctx)[0]?.conversationId ?? "");

    const again = await boot(faults.provider("alice"), alice.id, alice.kv);
    const expires = Math.floor(Date.now() / 1000) + 86_400;
    expect(await again.rt.groups.do(again.ctx, { kind: "link_create", conversationId, name: "Walkers", expires })).toMatchObject({ ok: true });
    await settle(again, bob);
    expect(again.rt.groups.get(again.ctx, conversationId)?.links?.[0]?.text).toEqual(expect.stringMatching(/^om:group\//));
  });

  it("sends a new person's request to join by a link at once", async () => {
    const { alice, bob, faults } = await connect();
    expect((await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Walkers", relationshipIds: [alice.rel] })).ok).toBe(true);
    await settle(alice, bob);
    const conversationId = asGroupId(alice.rt.groups.list(alice.ctx)[0]?.conversationId ?? "");
    expect((await alice.rt.groups.do(alice.ctx, { kind: "link_create", conversationId, name: "Walkers", expires: Math.floor(Date.now() / 1000) + 86_400 })).ok).toBe(true);
    await settle(alice, bob);
    const text = alice.rt.groups.get(alice.ctx, conversationId)?.links?.[0]?.text ?? "";

    const rex = await boot(faults.provider("rex"), asProfileId("rex"));
    await rex.rt.dispatch({ kind: "CreateIdentityProfile", ctx: rex.ctx, operationId: op("r-create"), label: "Rex" });
    await settle(rex);
    expect(await rex.rt.groups.do(rex.ctx, { kind: "link_join", text })).toMatchObject({ ok: true });
    await settle(rex);
    const again = await boot(faults.provider("alice"), alice.id, alice.kv); // a link's mailbox is read every few minutes; a restart reads it now
    await settle(again);
    expect(again.rt.groups.get(again.ctx, conversationId)?.joinRequests).toMatchObject([{ claimedName: "Rex" }]);
  });

  it("a group reaches the other device a member links later, and both can talk in it (ADR-0380)", async () => {
    const { alice, bob, faults } = await connect();
    expect((await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Walkers", relationshipIds: [alice.rel] })).ok).toBe(true);
    await settle(alice, bob);
    expect((await bob.rt.groups.do(bob.ctx, { kind: "accept", inviteId: bob.rt.groups.invites(bob.ctx)[0]?.id ?? "" })).ok).toBe(true);
    await settle(alice, bob);
    const conversationId = asGroupId(bob.rt.groups.list(bob.ctx)[0]?.conversationId ?? "");

    const phone = await boot(faults.provider("bob-phone"), asProfileId("bob-phone"));
    await bob.rt.dispatch({ kind: "OfferDeviceLink", ctx: bob.ctx, operationId: op("offer") });
    await settle(bob);
    const offer = await bob.rt.query({ kind: "GetLinkOffer", ctx: bob.ctx, operationId: op("offer") });
    await phone.rt.dispatch({ kind: "RequestDeviceLink", ctx: phone.ctx, operationId: op("ask"), link: offer?.link ?? "" });
    await settle(phone, bob);
    const requestId = (await bob.rt.query({ kind: "GetDevices", ctx: bob.ctx })).linkRequests[0]?.requestId ?? "";
    await bob.rt.dispatch({ kind: "IssueConfirmation", ctx: bob.ctx, operationId: op("sure"), intentKind: "ApproveDeviceLink", target: requestId });
    const nonce = await bob.rt.query({ kind: "GetConfirmation", ctx: bob.ctx, operationId: op("sure") });
    await bob.rt.dispatch({ kind: "ApproveDeviceLink", ctx: bob.ctx, operationId: op("ok"), requestId, confirmation: { nonce: nonce?.nonce ?? "" } as unknown as ConfirmationToken });
    for (let i = 0; i < 4; i++) await settle(alice, bob, phone);

    expect(phone.rt.groups.list(phone.ctx).map((g) => [g.name, g.members])).toEqual([["Walkers", 2]]);
    for (const p of [alice, bob, phone]) expect(p.rt.groups.get(p.ctx, conversationId)?.ownDevice).toBeNull();
    for (const [p, text] of [[phone, "from the phone"], [alice, "from Alice"], [bob, "from the laptop"]] as const) {
      expect((await p.rt.groups.do(p.ctx, { kind: "send_text", conversationId, text })).ok).toBe(true);
      await settle(alice, bob, phone);
    }
    for (const p of [alice, bob, phone]) expect(texts(p, conversationId)).toEqual(["from the phone", "from Alice", "from the laptop"]);
  });

  it("a file sent from one device is put back for the other after the Beacon drops it, in a chat and in a group (ADR-0407)", async () => {
    const { alice, bob, faults, relay: store } = await connect();
    expect((await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Walkers", relationshipIds: [alice.rel] })).ok).toBe(true);
    await settle(alice, bob);
    expect((await bob.rt.groups.do(bob.ctx, { kind: "accept", inviteId: bob.rt.groups.invites(bob.ctx)[0]?.id ?? "" })).ok).toBe(true);
    await settle(alice, bob);
    const group = asGroupId(bob.rt.groups.list(bob.ctx)[0]?.conversationId ?? "");

    const phone = await boot(faults.provider("bob-phone"), asProfileId("bob-phone"));
    await bob.rt.dispatch({ kind: "OfferDeviceLink", ctx: bob.ctx, operationId: op("offer") });
    await settle(bob);
    const offer = await bob.rt.query({ kind: "GetLinkOffer", ctx: bob.ctx, operationId: op("offer") });
    await phone.rt.dispatch({ kind: "RequestDeviceLink", ctx: phone.ctx, operationId: op("ask"), link: offer?.link ?? "" });
    await settle(phone, bob);
    const requestId = (await bob.rt.query({ kind: "GetDevices", ctx: bob.ctx })).linkRequests[0]?.requestId ?? "";
    await bob.rt.dispatch({ kind: "IssueConfirmation", ctx: bob.ctx, operationId: op("sure"), intentKind: "ApproveDeviceLink", target: requestId });
    const nonce = await bob.rt.query({ kind: "GetConfirmation", ctx: bob.ctx, operationId: op("sure") });
    await bob.rt.dispatch({ kind: "ApproveDeviceLink", ctx: bob.ctx, operationId: op("ok"), requestId, confirmation: { nonce: nonce?.nonce ?? "" } as unknown as ConfirmationToken });
    for (let i = 0; i < 4; i++) await settle(alice, bob, phone);

    const inChat = Uint8Array.from({ length: 3000 }, (_, i) => (i * 31) & 255);
    const inGroup = Uint8Array.from({ length: 2000 }, (_, i) => (i * 7) & 255);
    for (const [to, bytes, words] of [[bob.rel, inChat, "for Alice"], [asConversationId(group), inGroup, "for Walkers"]] as const) {
      const prep = await bob.rt.attachments.prepare(bob.ctx, bytes, { mediaType: "application/pdf", filename: "plan.pdf" });
      if (!prep.ok) throw new Error(JSON.stringify(prep));
      await bob.rt.dispatch({ kind: "SendAttachments", ctx: bob.ctx, operationId: op(words.replace(" ", "-")), conversationId: to, draft: { text: words }, attachments: [{ blobId: prep.blobId }] });
      for (let i = 0; i < 3; i++) await settle(alice, bob, phone);
    }
    const chats = await phone.rt.query({ kind: "GetConversationList", ctx: phone.ctx });
    const chat = chats[0]?.id ?? "";
    const chatItem = (await phone.rt.query({ kind: "GetConversationView", ctx: phone.ctx, conversationId: asConversationId(chat) })).timeline.find((t) => t.text === "for Alice");
    const groupItem = phone.rt.groups.messages(phone.ctx, group).find((m) => m.text === "for Walkers");
    const files = [[chatItem?.messageId, inChat], [groupItem?.attachmentMessageId, inGroup]] as const;

    store.expireBlobs();
    for (const [messageId, bytes] of files) {
      if (messageId === undefined) throw new Error("the phone does not hold its own message");
      expect(await phone.rt.attachments.open(phone.ctx, messageId, 0)).toEqual({ ok: false, refusal: { error: "asked_own_device" } });
      for (let i = 0; i < 3; i++) await settle(phone, bob);
      const got = await phone.rt.attachments.open(phone.ctx, messageId, 0);
      expect(got.ok ? Array.from(got.bytes) : got).toEqual(Array.from(bytes));
    }
    // The person who received it has nobody of their own to ask.
    const hers = (await alice.rt.query({ kind: "GetConversationView", ctx: alice.ctx, conversationId: alice.rel })).timeline.find((t) => t.text === "for Alice");
    store.expireBlobs();
    expect(await alice.rt.attachments.open(alice.ctx, hers?.messageId as never, 0)).toEqual({ ok: false, refusal: { error: "not_found" } });
  });

  it("a file received from someone else comes back for the other device from the one that opened it (ADR-0416)", async () => {
    const { alice, bob, faults, relay: store } = await connect();
    expect((await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Walkers", relationshipIds: [alice.rel] })).ok).toBe(true);
    await settle(alice, bob);
    expect((await bob.rt.groups.do(bob.ctx, { kind: "accept", inviteId: bob.rt.groups.invites(bob.ctx)[0]?.id ?? "" })).ok).toBe(true);
    await settle(alice, bob);
    const group = asGroupId(bob.rt.groups.list(bob.ctx)[0]?.conversationId ?? "");

    const phone = await boot(faults.provider("bob-phone"), asProfileId("bob-phone"));
    await bob.rt.dispatch({ kind: "OfferDeviceLink", ctx: bob.ctx, operationId: op("offer") });
    await settle(bob);
    const offer = await bob.rt.query({ kind: "GetLinkOffer", ctx: bob.ctx, operationId: op("offer") });
    await phone.rt.dispatch({ kind: "RequestDeviceLink", ctx: phone.ctx, operationId: op("ask"), link: offer?.link ?? "" });
    await settle(phone, bob);
    const requestId = (await bob.rt.query({ kind: "GetDevices", ctx: bob.ctx })).linkRequests[0]?.requestId ?? "";
    await bob.rt.dispatch({ kind: "IssueConfirmation", ctx: bob.ctx, operationId: op("sure"), intentKind: "ApproveDeviceLink", target: requestId });
    const nonce = await bob.rt.query({ kind: "GetConfirmation", ctx: bob.ctx, operationId: op("sure") });
    await bob.rt.dispatch({ kind: "ApproveDeviceLink", ctx: bob.ctx, operationId: op("ok"), requestId, confirmation: { nonce: nonce?.nonce ?? "" } as unknown as ConfirmationToken });
    for (let i = 0; i < 4; i++) await settle(alice, bob, phone);

    const inChat = Uint8Array.from({ length: 3000 }, (_, i) => (i * 29) & 255);
    const inGroup = Uint8Array.from({ length: 2000 }, (_, i) => (i * 11) & 255);
    for (const [to, bytes, words] of [[alice.rel, inChat, "for Bob"], [asConversationId(group), inGroup, "for Walkers"]] as const) {
      const prep = await alice.rt.attachments.prepare(alice.ctx, bytes, { mediaType: "application/pdf", filename: "map.pdf" });
      if (!prep.ok) throw new Error(JSON.stringify(prep));
      await alice.rt.dispatch({ kind: "SendAttachments", ctx: alice.ctx, operationId: op(words.replace(" ", "-")), conversationId: to, draft: { text: words }, attachments: [{ blobId: prep.blobId }] });
      for (let i = 0; i < 3; i++) await settle(alice, bob, phone);
    }
    const filesOn = async (p: Boot): Promise<(readonly [string, Uint8Array])[]> => {
      const chats = await p.rt.query({ kind: "GetConversationList", ctx: p.ctx });
      const items = (await p.rt.query({ kind: "GetConversationView", ctx: p.ctx, conversationId: asConversationId(chats[0]?.id ?? "") })).timeline;
      const chatId = items.find((t) => t.text === "for Bob")?.messageId;
      const groupId = p.rt.groups.messages(p.ctx, group).find((m) => m.text === "for Walkers")?.attachmentMessageId;
      if (chatId === undefined || groupId === undefined) throw new Error("the files did not arrive");
      return [[chatId, inChat], [groupId, inGroup]];
    };
    const open = async (p: Boot, id: string) => {
      const got = await p.rt.attachments.open(p.ctx, id as never, 0);
      return got.ok ? Array.from(got.bytes) : got.refusal.error;
    };

    // The phone opens both; the laptop never did.
    const onPhone = await filesOn(phone);
    for (const [id, bytes] of onPhone) expect(await open(phone, id)).toEqual(Array.from(bytes));
    store.expireBlobs();
    // The phone still opens them from its own sealed copy.
    for (const [id, bytes] of onPhone) expect(await open(phone, id)).toEqual(Array.from(bytes));
    for (const [id, bytes] of await filesOn(bob)) {
      expect(await open(bob, id)).toBe("asked_own_device");
      for (let i = 0; i < 3; i++) await settle(phone, bob);
      expect(await open(bob, id)).toEqual(Array.from(bytes));
    }
  });

  it("create, invite over the 1:1, join, Welcome, text both ways, an outage, a duplicate, a timeout, a restart and a removal", async () => {
    const { alice, bob, faults, relay: store } = await connect();
    expect(alice.rt.groups.available()).toBe(true);
    const seen: string[] = [];
    bob.rt.groups.onEvents?.((_p, e) => { seen.push(...e.map((x) => x.kind)); });

    const created = await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Book club", relationshipIds: [alice.rel] });
    expect(created.ok).toBe(true);
    await settle(alice, bob);
    const [inv] = bob.rt.groups.invites(bob.ctx);
    expect(inv).toMatchObject({ groupName: "Book club", dir: "incoming", state: "offered" });
    const conv = asGroupId(alice.rt.groups.list(alice.ctx)[0]?.conversationId ?? "");
    expect(alice.rt.groups.get(alice.ctx, conv)?.people.map((x) => x.status).sort()).toEqual(["invited", "member"]); // Bob has not said yes

    expect((await bob.rt.groups.do(bob.ctx, { kind: "accept", inviteId: inv?.id ?? "" })).ok).toBe(true);
    await settle(alice, bob);
    expect(bob.rt.groups.list(bob.ctx)[0]?.members).toBe(2); // the Welcome arrived over Bob's per-Room route and was joined
    expect(alice.rt.groups.get(alice.ctx, conv)?.canSend).toBe(true); // Core accepted its own Commit: no host report existed
    expect(seen).toContain("joined");

    await alice.rt.groups.do(alice.ctx, { kind: "send_text", conversationId: conv, text: "hello" });
    await settle(alice, bob);
    await bob.rt.groups.do(bob.ctx, { kind: "send_text", conversationId: conv, text: "hi A" });
    await settle(alice, bob);
    for (const p of [alice, bob]) expect(texts(p, conv)).toEqual(["hello", "hi A"]);
    // the relay only ever saw sealed wrappers
    expect(store.deposited().every((b) => !Buffer.from(b, "hex").includes(Buffer.from("hello")))).toBe(true);

    // an outage on the sender: the message stays owed (Core's outbox), and arrives once, in order, when the relay is back
    faults.setDown("alice", true);
    await alice.rt.groups.do(alice.ctx, { kind: "send_text", conversationId: conv, text: "while you were away" });
    await settle(alice, bob);
    expect(await (alice.rt.groups as unknown as { pending(c: ProfileExecutionContext): Promise<number> }).pending(alice.ctx)).toBe(1);
    expect(texts(bob, conv)).toEqual(["hello", "hi A"]);
    faults.setDown("alice", false);
    faults.duplicateNext("alice"); // delivered twice: shown once
    await settle(alice, bob);
    expect(texts(bob, conv)).toEqual(["hello", "hi A", "while you were away"]);

    // a timeout after the deposit took effect: the driver cannot tell, repeats, and the duplicate is dropped by MLS
    faults.timeoutNext("alice");
    await alice.rt.groups.do(alice.ctx, { kind: "send_text", conversationId: conv, text: "maybe twice" });
    await settle(alice, bob);
    expect(texts(bob, conv)).toEqual(["hello", "hi A", "while you were away", "maybe twice"]);

    // a restart of Alice's whole runtime loses nothing that was owed
    faults.setDown("alice", true);
    await alice.rt.groups.do(alice.ctx, { kind: "send_text", conversationId: conv, text: "after restart" });
    await settle(alice, bob);
    alice.rt.dispose();
    faults.setDown("alice", false);
    const again = await boot(faults.provider("alice"), alice.id, alice.kv);
    await settle(again, bob);
    expect(texts(bob, conv)).toEqual(["hello", "hi A", "while you were away", "maybe twice", "after restart"]);
    expect(texts(again, conv)).toEqual(["hello", "hi A", "while you were away", "maybe twice", "after restart"]);

    // Alice removes Bob: Core commits it, Bob is out, and Alice's own route for the Room is replaced
    const bobAccount = again.rt.groups.get(again.ctx, conv)?.people.find((x) => x.roles.includes("Member"))?.account ?? "";
    const removal = await again.rt.groups.do(again.ctx, { kind: "remove", conversationId: conv, account: bobAccount });
    expect(removal).toMatchObject({ ok: true });
    await settle(again, bob);
    expect(again.rt.groups.get(again.ctx, conv)?.summary.members).toBe(1);
    expect(await bob.rt.groups.do(bob.ctx, { kind: "send_text", conversationId: conv, text: "late" })).toMatchObject({ ok: false });
  });

  it("retries the exact mint after an ambiguous response and a runtime restart", async () => {
    const relay = createMemoryProvider();
    const mint = (plan: RoomRouteMint) => relay.mintRoomRoute?.(plan);
    if (!relay.mintRoomRoute) throw new Error("test provider has no mint");
    const plans: unknown[] = [];
    const provider = { ...relay, async mintRoomRoute(plan: RoomRouteMint) {
      plans.push(plan);
      const grant = await mint(plan);
      if (plans.length === 1) throw new Error("response lost after mint");
      return grant;
    } };
    const id = asProfileId("mint-retry");
    const before = await boot(provider, id);
    await before.rt.dispatch({ kind: "CreateIdentityProfile", ctx: before.ctx, operationId: op("mint-create"), label: "Mint test" });
    await before.rt.flush(id);
    expect(plans).toHaveLength(0);
    expect((await before.rt.groups.do(before.ctx, { kind: "create", name: "Mint test", relationshipIds: [] })).ok).toBe(true);
    await before.rt.idle();
    expect(plans).toHaveLength(1);
    before.rt.dispose();

    const after = await boot(provider, id, before.kv);
    await after.rt.flush(id);
    await after.rt.idle();
    expect(plans).toHaveLength(2);
    expect(plans[1]).toEqual(plans[0]);
    after.rt.dispose();
  });

  it("keeps grant ownership across an interrupted handoff and a Home change", async () => {
    const relay = createMemoryProvider();
    const kv = createMemoryKv();
    const id = asProfileId("mint-handoff");
    const plans: RoomRouteMint[] = [];
    const revoked: DepositRevocation[] = [];
    const provider: Provider = {
      ...relay,
      async mintRoomRoute(plan) { plans.push(plan); return relay.mintRoomRoute?.(plan); },
      revokeDeposit(grant) { revoked.push(grant); return Promise.resolve(); },
    };
    const core = await instantiateCore(readFileSync(WITH_GROUPS));
    const call = core.call.bind(core);
    let journalAtHandoff: Uint8Array | undefined;
    const interrupted = { ...core, call(command: Readonly<Record<string, unknown>>) {
      if (command["cmd"] === "supply_room_routes" && (command["routes"] as unknown[]).length > 0) {
        journalAtHandoff = kv.snapshot().get("gdrv/room-mint/v1");
        throw new Error("interrupted before Core received the grant");
      }
      return call(command);
    } };
    const rt = await createCoreRuntime({ core: interrupted, provider, storage: () => kv, home: HOME, autoDrain: false, retryMs: 0, groupDriver: { retryMs: 0 } });
    const ctx = await rt.openProfile(id);
    await rt.dispatch({ kind: "CreateIdentityProfile", ctx, operationId: op("handoff-create"), label: "Mint test" });
    expect((await rt.groups.do(ctx, { kind: "create", name: "Mint test", relationshipIds: [] })).ok).toBe(true);
    await rt.flush(id);
    await rt.idle();
    rt.dispose();
    expect(journalAtHandoff).toBeDefined();
    const old = plans[0];
    if (!old) throw new Error("no first mint");
    const prepare = provider.prepareRoomRoute?.bind(provider);
    if (prepare === undefined) throw new Error("test provider has no mint");
    const nextHome = "https://next.example/";
    const after = await boot({
      ...provider,
      prepareRoomRoute: () => ({ ...prepare(), relayUri: nextHome }),
    }, id, kv);
    try {
      await settle(after);
      expect(revoked).toContainEqual({ relayUri: old.relayUri, mailbox: old.mailbox, id: old.mailbox });
      expect(plans.filter((plan) => plan.relayUri === nextHome)).toHaveLength(1);
      expect(kv.snapshot().has("gdrv/room-mint/v1")).toBe(false);
    } finally { after.rt.dispose(); }
  });

  it.each(["remove", "leave"] as const)("revokes the old Room route after %s, overlap and restart", async (action) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { alice, bob, faults, relay } = await connect();
      expect((await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Room", relationshipIds: [alice.rel] })).ok).toBe(true);
      await settle(alice, bob);
      const [invite] = bob.rt.groups.invites(bob.ctx);
      expect((await bob.rt.groups.do(bob.ctx, { kind: "accept", inviteId: invite?.id ?? "" })).ok).toBe(true);
      await settle(alice, bob);
      const room = asGroupId(alice.rt.groups.list(alice.ctx)[0]?.conversationId ?? "");
      await bob.rt.groups.do(bob.ctx, { kind: "send_text", conversationId: room, text: "before removal" });
      await settle(alice, bob);
      const sent = faults.log.filter((x) => x.from === "bob").at(-1);
      if (!sent) throw new Error("no Room deposit");
      const old = { call: "deposit", mailbox: sent.mailbox, relayUri: TEST_RELAY_URI, bytes: sent.bytes } as const;

      const account = alice.rt.groups.get(alice.ctx, room)?.people.find((x) => x.roles.includes("Member"))?.account ?? "";
      const transition = action === "remove"
        ? await alice.rt.groups.do(alice.ctx, { kind: "remove", conversationId: room, account })
        : await bob.rt.groups.do(bob.ctx, { kind: "leave", conversationId: room });
      expect(transition.ok).toBe(true);
      await settle(alice, bob);
      expect(alice.rt.groups.get(alice.ctx, room)?.summary.members).toBe(1);
      expect((await relay.perform(old)).result).toBe("ok"); // overlap

      vi.setSystemTime(Date.now() + 3_601_000);
      const retires: QueueRetirement[] = [];
      let replyLost = true;
      const provider: Provider = {
        ...faults.provider("alice"),
        retireQueue: (r) => { retires.push(r); if (replyLost) { replyLost = false; return Promise.reject(new Error("reply lost")); } return Promise.resolve("retired"); },
      };
      const unavailable = { ...provider, revokeDeposit: () => Promise.reject(new Error("DELETE response missing")) };
      alice.rt.dispose();
      const during = await boot(unavailable, alice.id, alice.kv);
      await during.rt.flush(alice.id);
      expect((await relay.perform(old)).result).toBe("ok");
      expect(retires).toEqual([]); // the queue is not retired while a grant revocation on it is outstanding
      during.rt.dispose();

      const after = await boot(provider, alice.id, alice.kv);
      await after.rt.flush(alice.id);
      expect(retires).toHaveLength(1); // the first retire had its reply lost
      const first = retires[0];
      expect(first?.mailbox).toBe(old.mailbox.slice(-32));
      expect(first?.relayUri).toBe(TEST_RELAY_URI);
      after.rt.dispose();
      vi.setSystemTime(Date.now() + 61_000);
      const again = await boot(provider, alice.id, alice.kv); // restart: the debt and its request id survive
      await again.rt.flush(alice.id);
      expect(retires).toHaveLength(2);
      expect(retires[1]).toEqual(first);
      vi.setSystemTime(Date.now() + 3 * 3_600_000);
      await again.rt.flush(alice.id);
      expect(retires).toHaveLength(2); // acknowledged: nothing more is sent
      again.rt.dispose();
      const after2 = await boot(provider, alice.id, alice.kv);
      await after2.rt.flush(alice.id);
      expect(await relay.perform(old)).toEqual({ result: "err", error: { kind: "rejected", reason: "revoked" } });
      expect(await relay.perform(old)).toEqual({ result: "err", error: { kind: "rejected", reason: "revoked" } });
      expect(after2.rt.groups.get(after2.ctx, room)?.canSend).toBe(true);
      after2.rt.dispose();
      bob.rt.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  // ADR-0317 end to end over real Cores: with profile 3 a Room's later Welcomes no longer fit one sealed bucket, so each
  // travels as one BlobStore blob and a small pointer. 15 people join one Room in one go, so more than MAX_LARGE_OUT (8)
  // Welcomes go large: the sender's record of uploaded bodies must make room instead of refusing for a week. Every joiner
  // opens its blob, and text crosses both ways after.
  it("a Room of 16 devices: more than 8 Welcomes go through the BlobStore and everyone joins", { timeout: 600_000 }, async () => {
    const relay = createMemoryProvider();
    const calls: string[] = [];
    const counted = (name: string): Provider => ({ ...relay, perform(call, extra) { calls.push(`${name}:${call.call}`); return relay.perform(call, extra); } });
    const alice = await boot(counted("alice"), asProfileId("alice"));
    await alice.rt.dispatch({ kind: "CreateIdentityProfile", ctx: alice.ctx, operationId: op("a-create"), label: "Alice" });
    const friends: Party[] = [];
    const seenIntros = new Set<string>();
    for (let i = 0; i < 15; i++) {
      const f = await boot(counted(`f${String(i)}`), asProfileId(`f${String(i)}`));
      await f.rt.dispatch({ kind: "CreateIdentityProfile", ctx: f.ctx, operationId: op(`f${String(i)}-create`), label: `Friend ${String(i)}` });
      await settle(alice, f);
      await alice.rt.dispatch({ kind: "CreateInvite", ctx: alice.ctx, operationId: op(`a-invite-${String(i)}`) });
      await settle(alice, f);
      const invite = await alice.rt.query({ kind: "GetInvite", ctx: alice.ctx, operationId: op(`a-invite-${String(i)}`) });
      if (!invite) throw new Error("no invite");
      await f.rt.dispatch({ kind: "AcceptInvitation", ctx: f.ctx, operationId: op(`f${String(i)}-accept`), link: invite.link });
      await settle(alice, f);
      const intro = (await alice.rt.query({ kind: "GetIntroductions", ctx: alice.ctx })).find((x) => !seenIntros.has(x.id));
      if (!intro) throw new Error("no introduction");
      seenIntros.add(intro.id);
      await alice.rt.dispatch({ kind: "AcceptIntroduction", ctx: alice.ctx, operationId: op(`a-intro-${String(i)}`), requestId: intro.id });
      await settle(alice, f);
      const [fc] = await f.rt.query({ kind: "GetConversationList", ctx: f.ctx });
      if (!fc) throw new Error("no conversation");
      friends.push({ ...f, rel: asConversationId(fc.id) });
    }
    const rels = (await alice.rt.query({ kind: "GetConversationList", ctx: alice.ctx })).map((c) => asConversationId(c.id));
    expect(rels).toHaveLength(15);

    expect((await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Big room", relationshipIds: rels })).ok).toBe(true);
    const everyone = [alice, ...friends];
    await settle(...everyone);
    for (const f of friends) {
      const [inv] = f.rt.groups.invites(f.ctx);
      expect((await f.rt.groups.do(f.ctx, { kind: "accept", inviteId: inv?.id ?? "" })).ok).toBe(true);
    }
    for (let i = 0; i < 3; i++) await settle(...everyone);
    const conv = asGroupId(alice.rt.groups.list(alice.ctx)[0]?.conversationId ?? "");
    expect(alice.rt.groups.list(alice.ctx)[0]?.members).toBe(16);
    for (const f of friends) expect(f.rt.groups.list(f.ctx)[0]?.members).toBe(16);
    // more large bodies than the record holds were uploaded, and fetched by the devices they were for
    expect(calls.filter((c) => c === "alice:put_blob").length).toBeGreaterThan(8);
    expect(calls.filter((c) => c.endsWith(":get_blob")).length).toBeGreaterThan(8);

    const last = friends[14];
    if (!last) throw new Error("no last friend");
    await alice.rt.groups.do(alice.ctx, { kind: "send_text", conversationId: conv, text: "welcome all" });
    for (let i = 0; i < 2; i++) await settle(...everyone);
    await last.rt.groups.do(last.ctx, { kind: "send_text", conversationId: conv, text: "thanks" });
    for (let i = 0; i < 2; i++) await settle(...everyone);
    for (const p of everyone) expect(texts(p, conv)).toEqual(["welcome all", "thanks"]);
    for (const p of everyone) p.rt.dispose();
  });

  it("a host without the driver keeps the bare engine, and a shipped module reports unavailable", async () => {
    const relayStore = createMemoryProvider();
    const bare = await boot(relayStore, asProfileId("bare"), createMemoryKv(), false);
    expect(bare.rt.groups.available()).toBe(true);
    expect("onEvents" in bare.rt.groups).toBe(false);
  });
});

describe("group driver: large Welcomes and Commits (ADR-0317, scripted Core)", () => {
  const ref: LargeFrameRef = { locations: ["https://home.example/v1/blobs/" + "ab".repeat(16)], readCap: "cd".repeat(32), digest: "ef".repeat(32), length: 3 };
  /** A relay that also plays the BlobStore: it records puts, serves one object, and fails either on demand. */
  function store(): ReturnType<typeof relay> & { puts: { blobId: string; length: number; bytes: number }[]; gets: number; putDown: boolean; getAnswer: NetResult } {
    const base = relay();
    const found: NetResult = { result: "bytes", bytes: "010203" };
    const s = Object.assign(base, { puts: [] as { blobId: string; length: number; bytes: number }[], gets: 0, putDown: false, getAnswer: found });
    const inner = base.perform.bind(base);
    s.perform = (call: NetCall, extra?: { ciphertext?: Uint8Array }): Promise<NetResult> => {
      if (call.call === "put_blob") {
        if (s.putDown) return Promise.resolve({ result: "err", error: { kind: "unavailable" } });
        expect(call.ownerCap).toMatch(/^[0-9a-f]{64}$/);
        expect(call.requestId).toMatch(/^[0-9a-f]{32}$/);
        s.puts.push({ blobId: call.blobId, length: call.length, bytes: extra?.ciphertext?.length ?? -1 });
        return Promise.resolve({ result: "bytes", bytes: "a0" });
      }
      if (call.call === "get_blob") { s.gets++; expect(call).toMatchObject({ locations: ref.locations, readCap: ref.readCap, digest: ref.digest, length: ref.length }); return Promise.resolve(s.getAnswer); }
      return inner(call);
    };
    return s;
  }

  it("a body too large for one frame is uploaded once, receipted, and each device gets a pointer; an upload outage waits", async () => {
    const core = scripted({ seal: () => ({ ok: false, refused: "large_frame" }) });
    core.box = [item(1, dev(1), "commit"), item(2, dev(2), "commit")];
    let stored = false;
    core.largePrepare = (_c, to) => { core.calls.push(`prepare:${"device" in to ? to.device : ""}`); return Promise.resolve(stored ? { ok: true, blobId: "b1" } : { ok: true, blobId: "b1", upload: { ciphertext: "aabbcc", digest: "ef".repeat(32), length: 3 } }); };
    core.largeReceipt = (_c, blobId, receipt) => { core.calls.push(`receipt:${blobId}:${receipt}`); stored = true; return Promise.resolve({ ok: true as const }); };
    core.largeSend = (_c, to) => Promise.resolve({ ok: true, sealed: [{ device: "device" in to ? to.device : "", wrapper: `L${"device" in to ? to.device : ""}`, entry }] });
    const r = store();
    r.putDown = true;
    const d = mk(core, r, createMemoryKv());
    await d.flush(ctx);
    expect(r.deposits).toEqual([]); // the store was down: nothing points at an object that is not there
    expect(core.box.map((i) => i.id)).toEqual([1, 2]);
    r.putDown = false;
    await d.flush(ctx);
    expect(r.puts).toEqual([{ blobId: "b1", length: 3, bytes: 3 }]); // one upload for both devices of the Commit
    expect(core.calls.filter((c) => c.startsWith("receipt"))).toEqual(["receipt:b1:a0"]);
    expect(r.deposits).toEqual(["Ld1", "Ld2"]);
    expect(core.box).toEqual([]);
  });

  it("a received pointer is applied with the blob fetched for it; an outage keeps it, a wrong or missing blob is a drop", async () => {
    const core = scripted();
    core.mailboxes = [{ mailbox: "m1", relayUri: TEST_RELAY_URI }];
    core.frameAnswers.set("L", { ok: false, refused: "large_frame_fetch" });
    core.largeRef = (_c, w) => (w === "L" || w === "L2" ? ref : null);
    core.frameAnswers.set("L2", { ok: false, refused: "large_frame_fetch" });
    const opened: [string, string | readonly string[]][] = [];
    const joined: GroupEvent = { kind: "joined" } as never;
    core.frameReceiveLarge = (_c, w, blob) => { opened.push([w, blob]); return Promise.resolve({ ok: true, events: [joined], out: [] }); };
    const r = store();
    r.boxes.set("m1", [{ seq: 1, bytes: "L" }, { seq: 2, bytes: "x" }] as never);
    r.getAnswer = { result: "err", error: { kind: "unavailable" } };
    const d = mk(core, r, createMemoryKv());
    const seen: GroupEvent[] = [];
    d.onEvents?.((_p, ev) => { seen.push(...ev); });
    await d.flush(ctx);
    expect(r.acks).toEqual([]); // not fetched: the pointer and what follows it wait for the next poll
    expect(core.received).toEqual(["L"]);
    r.getAnswer = { result: "bytes", bytes: "010203" };
    await d.flush(ctx);
    expect(opened).toEqual([["L", "010203"]]);
    expect(seen).toContainEqual(joined);
    expect(r.acks).toEqual([1, 2]);
    // a blob the store no longer has, or not the committed bytes, is a drop: acknowledged and never opened
    r.boxes.set("m1", [{ seq: 3, bytes: "L2" }] as never);
    r.getAnswer = { result: "err", error: { kind: "rejected", reason: "integrity_failure" } };
    await d.flush(ctx);
    expect(opened).toEqual([["L", "010203"]]);
    expect(r.acks).toEqual([1, 2, 3]);
  });

  it("a held large frame fetches its blob again when held frames are retried", async () => {
    const core = scripted();
    core.pendingFrames = 1;
    core.pendingLarge = () => ["H"];
    core.largeRef = () => ref;
    const opened: string[] = [];
    core.frameReceiveLarge = (_c, w) => { opened.push(w); return Promise.resolve(empty); };
    const r = store();
    await mk(core, r, createMemoryKv()).flush(ctx);
    expect(r.gets).toBe(1);
    expect(opened).toEqual(["H"]);
  });

  it("a body in several pieces is put piece by piece and fetched piece by piece; a missing piece keeps the pointer (ADR-0336)", async () => {
    const core = scripted({ seal: () => ({ ok: false, refused: "large_frame" }) });
    core.box = [item(1, dev(1), "commit")];
    const pieces = [0, 1, 2].map((i) => ({ blobId: "b" + String(i), ciphertext: "aa".repeat(i + 1), digest: String(i).repeat(64), length: i + 1 }));
    core.largePrepare = () => Promise.resolve({ ok: true, blobId: "b0", upload: { ciphertext: "aa", digest: "0".repeat(64), length: 1 }, pieces });
    const receipts: string[] = [];
    core.largeReceipt = (_c, blobId) => { receipts.push(blobId); return Promise.resolve({ ok: true as const }); };
    core.largeSend = () => Promise.resolve({ ok: true, sealed: [{ device: "d1", wrapper: "Ld1", entry }] });
    const r = relay();
    const puts: string[] = [];
    const gets: string[] = [];
    let missing = "";
    const inner = r.perform.bind(r);
    r.perform = (call: NetCall, extra?: { ciphertext?: Uint8Array }): Promise<NetResult> => {
      if (call.call === "put_blob") { puts.push(call.blobId + ":" + String(extra?.ciphertext?.length ?? -1)); return Promise.resolve({ result: "bytes", bytes: "a0" }); }
      if (call.call === "get_blob") {
        gets.push(call.digest);
        return Promise.resolve(call.digest === missing ? { result: "err", error: { kind: "unavailable" } } : { result: "bytes", bytes: call.digest.slice(0, 2) });
      }
      return inner(call);
    };
    await mk(core, r, createMemoryKv()).flush(ctx);
    expect(puts).toEqual(["b0:1", "b1:2", "b2:3"]);
    expect(receipts).toEqual(["b0", "b1", "b2"]);
    expect(r.deposits).toEqual(["Ld1"]);

    const rx = scripted();
    rx.mailboxes = [{ mailbox: "m1", relayUri: TEST_RELAY_URI }];
    rx.frameAnswers.set("L", { ok: false, refused: "large_frame_fetch" });
    const piece = (d: string): LargePieceRef => ({ locations: ["https://home.example/v1/blobs/" + d], readCap: "cd".repeat(32), digest: d.repeat(64), length: 3 });
    rx.largeRef = () => ({ ...piece("a"), pieces: [piece("a"), piece("b"), piece("c")] });
    const opened: (string | readonly string[])[] = [];
    rx.frameReceiveLarge = (_c, _w, blob) => { opened.push(blob); return Promise.resolve(empty); };
    r.boxes.set("m1", [{ seq: 1, bytes: "L" }] as never);
    missing = "b".repeat(64);
    const d = mk(rx, r, createMemoryKv());
    gets.length = 0;
    await d.flush(ctx);
    expect(gets).toEqual(["a".repeat(64), "b".repeat(64)]); // stopped at the missing piece
    expect(opened).toEqual([]);
    expect(r.acks).toEqual([]);
    missing = "";
    await d.flush(ctx);
    expect(opened).toEqual([["aa", "bb", "cc"]]);
    expect(r.acks).toEqual([1]);
  });
});
