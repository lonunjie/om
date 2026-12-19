// SPDX-License-Identifier: MPL-2.0
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createCoreRuntime, instantiateCore, toHex } from "@om/core-wasm";
import { createScopeEngines } from "../../../../../packages/om-core-wasm/src/scope-engines";
import type { ScopeEngines } from "../../../../../packages/om-core-wasm/src/scope-engines";
import { createMemoryKv, createMemoryProvider } from "@om/core-wasm/test-support";
import {
  asConversationId, asOperationId, asProfileGeneration, asProfileId, available, captureProfileContext, partial, unavailable,
  type ConversationId, type LocalDeliveryApi, type ProfileId,
} from "@om/platform-api";
import { describe, expect, it, vi } from "vitest";
import { createPortabilityEngine, type PortabilityEngine } from "../../../../../packages/om-core-wasm/src/portability";
import type { BridgeListing, RoomControlEntry, RoomMutationResult } from "../../../../../packages/om-core-wasm/src/scope-engines";
import { connectPair } from "../../../../../packages/om-core-wasm/src/test-support-lan-signal";
import type { ExportChoices, ExportIntent } from "../../../../../packages/om-ui/src/portability/portability";
import { formatRecoveryKey } from "../../../../../packages/om-ui/src/portability/recoveryKey";
import { bridgeRoomHandle, createBridgeService, type PendingBridgeOperation, type PendingStore } from "./bridge";
import { createScopeServices, DurablePendingStore, RoomSnapshotStore } from "./index";
import { roomPersistence } from "./room-storage";
import { createNearbyService } from "../lan/nearby";
import { createTypingService } from "../lan/typing";
import { createPortabilityService, type ArchiveKeyDerivation, type FileHost } from "../portability/portability";

const ctx = captureProfileContext(asProfileId("one"), asProfileGeneration("generation-1"));
const other = captureProfileContext(asProfileId("two"), asProfileGeneration("generation-2"));
const room = asConversationId("room");
const bridge = "62".repeat(32);
const target = "aa".repeat(32);
const admit = { kind: "admit", target } as const;
const remove = { kind: "remove", target } as const;
const cap = ["room.add_bridge"];
const authority = { capabilities: vi.fn(() => cap) };

class MemoryPendingStore implements PendingStore {
  readonly records = new Map<string, PendingBridgeOperation>();
  readonly reservations: PendingBridgeOperation[] = [];
  load(profile: ProfileId, conversationId: ConversationId) {
    return Promise.resolve(this.records.get(bridgeRoomHandle(profile, conversationId)) ?? null);
  }
  reserve(profile: ProfileId, operation: PendingBridgeOperation) {
    const key = bridgeRoomHandle(profile, operation.conversationId);
    if (this.records.has(key)) return Promise.resolve(false);
    this.records.set(key, operation);
    this.reservations.push(operation);
    return Promise.resolve(true);
  }
  clear(profile: ProfileId, conversationId: ConversationId, id: string) {
    const key = bridgeRoomHandle(profile, conversationId);
    if (this.records.get(key)?.id === id) this.records.delete(key);
    return Promise.resolve();
  }
}

function bridgeFixture() {
  const pending = new MemoryPendingStore();
  let current: BridgeListing = {
    bridge, target, membership: "proposed", installed: false, name: "Example Bridge", externalClaim: "External claim",
    mapping: { active: true, direction: 3, namespace: "example.test", foreignScope: "Planning room", allowedClasses: [1, 4] },
  };
  let entries: readonly RoomControlEntry[] = [];
  let readable = true;
  const list = vi.fn(() => {
    if (!readable) throw new Error("view unavailable");
    return { bridges: [current] };
  });
  const receipts = new Map<string, RoomMutationResult>();
  const operation = vi.fn<ScopeEngines["bridgeRoom"]["operation"]>((_room, { operationId }) =>
    ({ result: receipts.get(operationId) ?? null }));
  function recorded<T extends RoomMutationResult>(id: string | undefined, result: T): T {
    if (id !== undefined) receipts.set(id, result);
    return result;
  }
  const admitOffer = vi.fn<ScopeEngines["bridgeRoom"]["admitOffer"]>((_room, _caps, input) => {
    if (current.target !== input.target) return recorded(input.operationId, { refused: "stale_target" });
    current = { ...current, membership: "member", installed: true, endpoints: ["running"], heldVersion: 1, headFresh: true };
    return recorded(input.operationId, { done: true });
  });
  const removeMember = vi.fn<ScopeEngines["bridgeRoom"]["removeMember"]>((_room, _caps, input) => {
    if (current.target !== input.target) return recorded(input.operationId, { refused: "stale_target" });
    current = { ...current, membership: "removed", installed: false };
    return recorded(input.operationId, { removedEndpoints: 1 });
  });
  const mockEngine = { call: () => { throw new Error("Unexpected Core command"); } };
  const engines = createScopeEngines(mockEngine);
  const control = vi.fn<ScopeEngines["roomControl"]["view"]>(() => ({ entries }));
  const opts = {
    ctx, authority, pending,
    engines: {
      bridgeRoom: { ...engines.bridgeRoom, list, operation, admitOffer, removeMember },
      roomControl: { ...engines.roomControl, view: control },
    },
  };
  return {
    opts, pending, list, admitOffer, removeMember, control, operation,
    update: (changes: Partial<BridgeListing>) => { current = { ...current, ...changes }; },
    heads: (heads: readonly RoomControlEntry[]) => { entries = heads; },
    viewAvailable: (value: boolean) => { readable = value; },
  };
}

describe("bridge host", () => {
  it("shows the reviewed offer, joins head facts on membership, and removes with the same reviewed target", async () => {
    const f = bridgeFixture();
    const service = createBridgeService(f.opts);
    const head = {
      kind: "bridge", id: bridge, headVersion: 1, frozen: false, observedAgeMs: 100, reportedApprovers: [],
      endpoints: [{ id: "running", state: 1, usable: true }],
    } satisfies RoomControlEntry;
    const mapping = {
      network: "example.test", scope: "Planning room", direction: "both", externalClaim: "External claim",
      exportedClasses: ["message.create", "reaction.set"],
    };
    expect(await service.state(room)).toMatchObject({ bridges: [{
      principal: { id: bridge, name: "Example Bridge" }, membership: "proposed",
      action: { availability: "ready", intent: admit }, mappings: [mapping],
    }], outcome: null });
    f.heads([head]);
    expect(await service.change(room, admit)).toMatchObject({
      bridges: [{ membership: "member", action: { intent: remove }, mappings: [{ ...mapping, state: "active" }] }],
      outcome: { kind: "Committed" },
    });
    expect(f.admitOffer).toHaveBeenCalledWith(bridgeRoomHandle(ctx.profileId, room), cap, { bridge, target, operationId: expect.any(String) as string }, ctx);
    for (const [change, state] of [
      [{ observedAgeMs: 101 }, "stale"],
      [{ frozen: true }, "endpoint_stopped"],
      [{ endpoints: [] }, "endpoint_stopped"],
    ] as const) {
      f.heads([{ ...head, ...change }]);
      f.update({ headFresh: state !== "stale" });
      expect(await service.state(room)).toMatchObject({ bridges: [{ mappings: [{ state, exportedClasses: mapping.exportedClasses }] }] });
    }
    const current = (await service.state(room)).bridges[0]?.mappings[0];
    f.update({ mapping: { active: false, direction: 3, namespace: "example.test", foreignScope: "Planning room", allowedClasses: [1] } });
    expect(await service.state(room)).toMatchObject({ bridges: [{ mappings: [{ ...current, state: "revoked", exportedClasses: ["message.create"] }] }] });
    expect(await service.change(room, remove)).toMatchObject({
      bridges: [{ membership: "removed", action: null }], outcome: { kind: "Committed" },
    });
    expect(f.removeMember).toHaveBeenCalledWith(bridgeRoomHandle(ctx.profileId, room), cap, { bridge, target, operationId: expect.any(String) as string }, ctx);
    expect(f.pending.records.size).toBe(0);
  });

  it("fails closed with the default authority and does not reserve a blocked or stale intent", async () => {
    const f = bridgeFixture();
    const { engines, pending } = f.opts;
    const denied = createBridgeService({ ctx, engines, pending });
    expect(await denied.state(room)).toMatchObject({
      bridges: [{ action: { availability: "blocked", kind: "admit", reason: "unauthorized" } }],
    });
    expect(await denied.change(room, admit)).toMatchObject({ outcome: { kind: "Rejected", reason: "unauthorized" } });
    f.update({ membership: "member" });
    expect(await denied.state(room)).toMatchObject({
      bridges: [{ action: { availability: "blocked", kind: "remove", reason: "unauthorized" } }],
    });
    expect(await denied.change(room, remove)).toMatchObject({ outcome: { kind: "Rejected", reason: "unauthorized" } });
    const allowed = createBridgeService(f.opts);
    expect(await allowed.change(room, { ...remove, target: "stale" })).toMatchObject({
      outcome: { kind: "Rejected", reason: "stale_state" },
    });
    expect(f.admitOffer).not.toHaveBeenCalled();
    expect(f.removeMember).not.toHaveBeenCalled();
    expect(f.pending.reservations).toHaveLength(0);
  });

  it("blocks offers with classes the review cannot display", async () => {
    const f = bridgeFixture();
    f.update({ mapping: { active: true, direction: 3, namespace: "example.test", foreignScope: "Planning room", allowedClasses: [1, 255] } });
    const service = createBridgeService(f.opts);
    expect(await service.state(room)).toMatchObject({
      bridges: [{ action: { availability: "blocked", kind: "admit", reason: "unsupported" } }],
    });
    expect(await service.change(room, admit)).toMatchObject({ outcome: { kind: "Rejected", reason: "unsupported" } });
    expect(f.admitOffer).not.toHaveBeenCalled();
    expect(f.pending.reservations).toHaveLength(0);
  });

  it("writes a stable pending identity before Core and retries that record if the effect is absent", async () => {
    const f = bridgeFixture();
    const attemptId = (nonce: string) =>
      createHash("sha256").update(JSON.stringify([ctx.profileId, room, "admit", target, nonce])).digest("hex");
    const reservedId = () => {
      const reserved = f.pending.records.get(bridgeRoomHandle(ctx.profileId, room));
      expect(reserved?.nonce).toMatch(/^[0-9a-f]{32}$/);
      return { id: reserved?.id, expected: attemptId(reserved?.nonce ?? "") };
    };
    let first: string | undefined;
    const original = f.admitOffer.getMockImplementation();
    if (original === undefined) throw new Error("Missing bridge fixture");
    f.admitOffer.mockImplementationOnce(() => {
      const { id, expected } = reservedId();
      expect(id).toBe(expected);
      first = id;
      throw new Error("operation result unknown");
    }).mockImplementationOnce((...args) => {
      expect(reservedId().id).toBe(first);
      return original(...args);
    });
    expect(await createBridgeService(f.opts).change(room, admit)).toMatchObject({
      bridges: [{ action: null }], outcome: { kind: "PendingReconciliation" },
    });
    expect(await createBridgeService(f.opts).state(room)).toMatchObject({ outcome: { kind: "Committed" } });
    expect(f.admitOffer).toHaveBeenCalledTimes(2);
    const [reserved] = f.pending.reservations;
    expect(f.pending.reservations).toEqual([{ id: first, conversationId: room, bridge, intent: admit, nonce: reserved?.nonce }]);
    expect(f.pending.records.size).toBe(0);
  });

  it("answers a later attempt from Core, not from an earlier attempt's refusal", async () => {
    const f = bridgeFixture();
    const original = f.admitOffer.getMockImplementation();
    if (original === undefined) throw new Error("Missing bridge fixture");
    f.admitOffer.mockImplementationOnce((handle, caps, input) =>
      original(handle, caps, { ...input, target: "00".repeat(32) }));
    const service = createBridgeService(f.opts);
    expect(await service.change(room, admit)).toMatchObject({ outcome: { kind: "Rejected", reason: "stale_state" } });
    expect(f.pending.records.size).toBe(0);
    // The refusal is terminal for that attempt only: a fresh attempt reaches Core again.
    expect(await service.change(room, admit)).toMatchObject({ outcome: { kind: "Committed" } });
    expect(f.admitOffer).toHaveBeenCalledTimes(2);
  });

  it("does not retry an applied operation after the acknowledgement and immediate reread are lost", async () => {
    const f = bridgeFixture();
    const original = f.admitOffer.getMockImplementation();
    if (original === undefined) throw new Error("Missing bridge fixture");
    f.admitOffer.mockImplementationOnce((...args) => {
      original(...args);
      f.viewAvailable(false);
      throw new Error("lost acknowledgement");
    });
    expect(await createBridgeService(f.opts).change(room, admit)).toMatchObject({ outcome: { kind: "PendingReconciliation" } });
    expect(f.pending.records.size).toBe(1);
    expect(await createBridgeService(f.opts).state(room)).toMatchObject({ outcome: { kind: "Committed" } });
    expect(f.admitOffer).toHaveBeenCalledTimes(1);
    expect(f.pending.records.size).toBe(0);
  });

  it("settles failures and never reconciles a different intent as the requested operation", async () => {
    const f = bridgeFixture();
    const service = createBridgeService(f.opts);
    vi.spyOn(f.pending, "load").mockRejectedValueOnce(new Error("storage unavailable"));
    expect((await service.change(room, admit)).outcome).toEqual({ kind: "Rejected", reason: "unavailable" });
    f.admitOffer.mockImplementationOnce(() => { throw new Error("lost acknowledgement"); });
    expect((await service.change(room, admit)).outcome).toEqual({ kind: "PendingReconciliation" });
    f.operation.mockImplementationOnce(() => { throw new Error("receipt unavailable"); });
    expect((await service.change(room, admit)).outcome).toEqual({ kind: "PendingReconciliation" });
    f.viewAvailable(true);
    expect((await service.change(room, remove)).outcome).toEqual({ kind: "Rejected", reason: "conflict" });
    expect(f.admitOffer).toHaveBeenCalledTimes(1);
    expect(f.pending.records.size).toBe(1);
  });

  it("settles a stale review if the offer changes during reservation", async () => {
    const f = bridgeFixture();
    const reserve = f.pending.reserve.bind(f.pending);
    vi.spyOn(f.pending, "reserve").mockImplementationOnce((...args) => {
      f.update({ target: "new-target" });
      return reserve(...args);
    });
    expect((await createBridgeService(f.opts).change(room, admit)).outcome).toEqual({ kind: "Rejected", reason: "stale_state" });
    expect(f.pending.records.size).toBe(0);
  });

  it("serializes concurrent changes and passes the captured context to the bridge API with the captured context", async () => {
    const f = bridgeFixture();
    const inputCtx = { ...ctx };
    const service = createBridgeService({ ...f.opts, ctx: inputCtx });
    const second = createBridgeService(f.opts);
    const firstAction = service.change(room, admit);
    Object.assign(inputCtx, other);
    const secondAction = second.change(room, admit);
    expect((await firstAction).outcome?.kind).toBe("Committed");
    await secondAction;
    expect(f.admitOffer).toHaveBeenCalledTimes(1);
    expect(f.control.mock.calls.every(([context, id]) => context.profileId === ctx.profileId && id === room)).toBe(true);
    expect(f.list.mock.calls.flat()).toEqual(expect.arrayContaining([bridgeRoomHandle(ctx.profileId, room)]));
    f.list.mockClear();
    f.control.mockImplementationOnce(() => { throw new Error("stale context"); });
    await expect(service.state(room)).resolves.toMatchObject({ outcome: { kind: "PendingReconciliation" } });
    expect(f.list).not.toHaveBeenCalled();
  });
});

describe("durable Room stores", () => {
  it("separates profile, Room and reducer keys and clears only the reserved ID", async () => {
    const kv = createMemoryKv();
    const pending = new DurablePendingStore<PendingBridgeOperation>(kv, "bridge");
    const snapshots = new RoomSnapshotStore(kv);
    const operation = { id: "op", conversationId: room, bridge, intent: admit };
    expect(await Promise.all([pending.reserve(ctx.profileId, operation), pending.reserve(ctx.profileId, operation)]))
      .toEqual([true, false]);
    expect(await pending.load(other.profileId, room)).toBeNull();
    expect(await pending.load(ctx.profileId, asConversationId("other-room"))).toBeNull();
    expect(await new DurablePendingStore(kv, "service").load(ctx.profileId, room)).toBeNull();
    expect(await pending.reserve(other.profileId, operation)).toBe(true);
    await snapshots.save(ctx.profileId, room, "bridge", "first");
    await snapshots.save(other.profileId, room, "bridge", "second");
    await snapshots.save(ctx.profileId, room, "service", "third");
    await pending.clear(ctx.profileId, room, "other-op");
    expect(await pending.load(ctx.profileId, room)).toEqual(operation);
    await pending.clear(ctx.profileId, room, operation.id);
    expect(await pending.load(ctx.profileId, room)).toBeNull();
    expect(await pending.load(other.profileId, room)).toEqual(operation);
    expect(await snapshots.load(ctx.profileId, room, "bridge")).toBe("first");
    expect(await snapshots.load(other.profileId, room, "bridge")).toBe("second");
    expect(await snapshots.load(ctx.profileId, room, "service")).toBe("third");
    expect([...kv.snapshot().keys()]).toEqual(expect.arrayContaining([
      "scope/v1/one/bridge/snapshot/room", "scope/v1/two/bridge/pending/room",
    ]));
  });

  it.each(["before apply", "before clear"] as const)("settles once after a crash %s", async (crashAt) => {
    const kv = createMemoryKv();
    if (crashAt === "before clear") {
      vi.spyOn(kv, "delete").mockResolvedValueOnce({ ok: false, reason: "storage_failed" });
    }
    const offered: BridgeListing = {
      bridge, target, membership: "proposed", installed: false,
      mapping: { active: true, direction: 3, namespace: "network", foreignScope: "scope", allowedClasses: [1] },
    };
    let mutations = 0;
    const dispatch = vi.fn(() => {
      if (dispatch.mock.calls.length === 1 && crashAt === "before apply") throw new Error("interrupted before apply");
      mutations++;
    });
    function boot(context = ctx) {
      let current = offered;
      let receipt: string | undefined;
      const f = bridgeFixture();
      const engines: ScopeEngines = {
        ...createScopeEngines({ call: () => { throw new Error("Unexpected Core command"); } }),
        roomControl: f.opts.engines.roomControl,
        bridgeRoom: {
          ...f.opts.engines.bridgeRoom,
          list: () => ({ bridges: [current] }),
          operation: (_handle, { operationId }) => ({ result: receipt === operationId ? { done: true } : null }),
          admitOffer: (_handle, _caps, { operationId }) => {
            dispatch();
            receipt = operationId;
            current = { ...current, membership: "member", installed: true };
            return { done: true };
          },
        },
        roomSnapshot: {
          export: () => ({ snapshot: JSON.stringify({ current, receipt }) }),
          import: (_handle, _kind, snapshot) => {
            ({ current, receipt } = JSON.parse(snapshot) as { current: BridgeListing; receipt: string | undefined });
            return { done: true };
          },
        },
      };
      const pending = new DurablePendingStore<PendingBridgeOperation>(kv, "bridge");
      const persistence = roomPersistence(context, engines, new RoomSnapshotStore(kv), "bridge",
        async () => {}, () => ({ done: true }));
      return createBridgeService({ ctx: context, engines, pending, persistence, authority });
    }
    expect((await boot().change(room, admit)).outcome).toEqual({ kind: "PendingReconciliation" });
    expect(await new DurablePendingStore(kv, "bridge").load(ctx.profileId, room)).not.toBeNull();
    const restarted = boot({ ...ctx, generation: other.generation });
    expect(await restarted.state(room)).toMatchObject({ bridges: [{ membership: "member" }], outcome: { kind: "Committed" } });
    expect(mutations).toBe(1);
    expect(dispatch).toHaveBeenCalledTimes(crashAt === "before apply" ? 2 : 1);
    expect(await new DurablePendingStore(kv, "bridge").load(ctx.profileId, room)).toBeNull();
    expect((await restarted.state(room)).outcome).toBeNull();
  });
});

describe("nearby host", () => {
  it("probes only on a permitted setting read, preserves a partial capability, and returns Core's state", async () => {
    const initial = { enabled: false, available: true };
    const unavailableView = { enabled: false, available: false };
    const probe = vi.fn(() => Promise.resolve("available" as const));
    const platform = { localDelivery: vi.fn(() => partial({ probe })) };
    const state = vi.fn<ScopeEngines["lanNearby"]["state"]>(() => initial);
    const set = vi.fn<ScopeEngines["lanNearby"]["set"]>(() => unavailableView);
    const engines = createScopeEngines({ call: () => { throw new Error("Unexpected Core command"); } });
    const inputCtx = { ...ctx };
    const service = createNearbyService({ ctx: inputCtx, engines: { lanNearby: { ...engines.lanNearby, state, set } }, platform });
    expect(service.platform).toBe("partial");
    expect(probe).not.toHaveBeenCalled();
    const reading = service.state(room);
    Object.assign(inputCtx, other);
    expect(await reading).toEqual(initial);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(state).toHaveBeenNthCalledWith(2, ctx, room);
    expect(await service.set(room, true)).toEqual(unavailableView);
    expect(set).toHaveBeenCalledWith(ctx, room, true);

    state.mockReturnValue(unavailableView);
    await service.state(room);
    expect(probe).toHaveBeenCalledTimes(1);

    const unsupported = createNearbyService({ ctx, engines, platform: { localDelivery: () => unavailable("off_by_policy") } });
    expect(unsupported.platform).toBe("unavailable");
    const failedProbe = createNearbyService({
      ctx, engines: { lanNearby: { ...engines.lanNearby, state: () => initial, set } },
      platform: { localDelivery: () => available({ probe: () => Promise.reject(new Error("unavailable")) }) },
    });
    await failedProbe.state(room);
    expect(failedProbe.platform).toBe("unavailable");
    set.mockClear();
    expect(await failedProbe.set(room, true)).toEqual(initial);
    expect(set).not.toHaveBeenCalled();
  });
});

it("composes optional services against one loaded Core and captures the originating profile", async () => {
  const core = { call: vi.fn((request: Readonly<Record<string, unknown>>) => {
    switch (request["cmd"]) {
      case "room_control_view": return { entries: [] };
      case "bridge_room_do": return { bridges: [] };
      case "lan_nearby_state": return { enabled: false, available: false };
      default: throw new Error("Unexpected Core command");
    }
  }) };
  const loaded = {
    core,
    bridge: { pending: new MemoryPendingStore() },
    portability: { files: files() },
    nearby: { platform: { localDelivery: () => unavailable<LocalDeliveryApi>() } },
  };
  expect(createScopeServices({ ctx, enabled: false, loaded })).toEqual({});
  expect(createScopeServices({ ctx, enabled: true })).toEqual({});
  const inputCtx = { ...ctx };
  const services = createScopeServices({ ctx: inputCtx, enabled: true, loaded });
  Object.assign(inputCtx, other);
  expect(await services.bridge?.state(room)).toEqual({ bridges: [], outcome: null });
  expect(await services.portability?.exportHistory(archive)).toMatchObject({ reason: "device_unavailable" });
  expect(await services.nearby?.state(room)).toEqual({ enabled: false, available: false });
  expect(core.call).toHaveBeenCalledWith({ cmd: "room_control_view", ctx, room });
  expect(core.call).toHaveBeenCalledWith({ cmd: "lan_nearby_state", ctx, conversationId: room });
});

const choices: ExportChoices = {
  history: [{ kind: "chat", id: "wanted", name: "Chat" }],
  contents: { media: "available", contacts: "unsupported", aliases: "unsupported", provenance: "unsupported", local_preferences: "unsupported" },
};
const archive: ExportIntent = { format: "archive", passphrase: null, scope: { history: "all", from: null, to: null, contents: [] } };
const files = () => ({
  pick: vi.fn(() => Promise.resolve({ name: "archive.zip", bytes: Uint8Array.of(1, 2) })),
  save: vi.fn(() => Promise.resolve("saved" as const)),
} satisfies FileHost);
const testEngine = (): PortabilityEngine => createPortabilityEngine({ call: () => { throw new Error("Unexpected Core command"); } });

describe("portability host", () => {
  it("reports empty history as device unavailable and never opens a save dialog", async () => {
    const host = files();
    const service = createPortabilityService({ ctx, engine: testEngine(), files: host });
    expect((await service.state()).formats).toEqual({ archive: "device_unavailable", readable: "device_unavailable" });
    expect(await service.exportHistory(archive)).toEqual({ status: "rejected", reason: "device_unavailable" });
    expect(host.save).not.toHaveBeenCalled();
  });

  it("validates the scope and passes selected dates and contents into the archive engine before saving", async () => {
    const host = files();
    const engine = testEngine();
    const meta = { archiveId: "ab".repeat(16), exportScopeHex: "a0", generatedAtHint: 0, provenanceProfiles: [] };
    const exportArchive = vi.fn<PortabilityEngine["export"]>(() => ({
      archiveHex: "0102", report: { objects: 1, blobs: 0, records: 0, omittedBlobs: [], excluded: { view_once: 2 } },
    }));
    const service = createPortabilityService({
      ctx, engine: { ...engine, export: exportArchive }, files: host,
      history: {
        choices: () => Promise.resolve({ archive: choices, readable: "unsupported" }),
        archive: () => Promise.resolve({ meta, candidates: [] }),
      },
    });
    expect(await service.exportHistory({ ...archive, scope: { ...archive.scope, to: "2026-02-30" } })).toMatchObject({ reason: "invalid_scope" });
    expect(await service.exportHistory({ ...archive, scope: { ...archive.scope, history: [{ kind: "space", id: "wanted" }] } }))
      .toMatchObject({ reason: "invalid_scope" });
    expect(exportArchive).not.toHaveBeenCalled();
    const result = await service.exportHistory({
      ...archive, scope: { ...archive.scope, from: "2026-01-03", to: "2026-01-03", contents: ["media"] },
    });
    expect(exportArchive).toHaveBeenCalledWith({ candidates: [], meta, selection: {
      includeBlobs: true, conversations: ["wanted"], from: new Date(2026, 0, 3).getTime(), to: new Date(2026, 0, 4).getTime() - 1,
    } });
    expect(host.save).toHaveBeenCalledWith(ctx, "archive", [{ name: "om-history.zip", bytes: Uint8Array.of(1, 2) }]);
    expect(result).toMatchObject({ status: "saved", report: { details: { lossy: [{ code: "view_once", count: 2 }] } } });
  });

  it("passes an explicit disappearing choice and excludes unselected readable history", async () => {
    const readableExport = vi.fn<PortabilityEngine["readableExport"]>(() => ({
      files: [{ path: "Chat-1.txt", bytesHex: "01" }],
      disappearingChoice: "included_explicitly", excludedDisappearing: 0, excludedViewOnce: 1,
      isMigrationFormat: false, warning: "Plaintext",
    }));
    const message = { text: "Selected", time: "1", author: "Author", disappearing: true, viewOnce: false };
    const service = createPortabilityService({
      ctx, engine: { ...testEngine(), readableExport }, files: files(),
      history: {
        choices: () => Promise.resolve({ archive: "unsupported", readable: choices }),
        readable: () => Promise.resolve([
          { target: { kind: "chat", id: "wanted" }, title: "Chat", messages: [{ timestamp: 1, message }] },
          { target: { kind: "chat", id: "other" }, title: "Another chat", messages: [{ timestamp: 1, message }] },
        ]),
      },
    });
    expect(await service.exportHistory({ format: "readable", scope: archive.scope, includeDisappearing: true })).toMatchObject({ status: "saved" });
    expect(readableExport).toHaveBeenCalledWith([{ title: "Chat", messages: [message] }], true);
  });

  it("pins picker handles and host-held import facts to the original profile", async () => {
    const inputCtx = { ...ctx };
    const liveControl = [{ stream: "room", version: 2 }];
    const verdicts = [{ objectType: "test.room.control", sha256: "aa".repeat(32), verified: null }];
    const imported = { objects: [], records: [], quarantined: [], missingBlobs: [] };
    const facts = vi.fn(() => Promise.resolve({ liveControl, verdicts }));
    const stage = vi.fn(() => Promise.resolve());
    const host = files();
    const engine = {
      ...testEngine(),
      inspect: vi.fn<PortabilityEngine["inspect"]>(() => ({
        manifest: {
          formatVersion: "om-archive-v1", archiveId: "aa".repeat(16), encryptionProfile: null,
          objects: 0, blobs: 0, records: 0, missingBlobs: [],
        },
        modes: { read_only: "available", same_account: "requires_live_validation" },
      })),
      importReadonly: vi.fn<PortabilityEngine["importReadonly"]>(() => imported),
    };
    const options = {
      engine, files: host,
      history: { choices: () => Promise.resolve({ archive: "unsupported", readable: "unsupported" } as const), readOnly: { facts, stage } },
    };
    const service = createPortabilityService({ ...options, ctx: inputCtx });
    const selection = service.chooseImportSource();
    Object.assign(inputCtx, other);
    const result = await selection;
    expect(host.pick).toHaveBeenCalledWith(ctx);
    expect(result).toMatchObject({ status: "selected", source: { modes: { read_only: "available", same_account: "unsupported" } } });
    if (result.status !== "selected") throw new Error("expected selected archive");
    const { handle } = result.source;
    const wrongProfile = createPortabilityService({ ...options, ctx: other });
    expect(await wrongProfile.importHistory({ handle, mode: "read_only" })).toMatchObject({ reason: "read_failed" });
    expect(await service.importHistory({ handle, mode: "same_account" })).toMatchObject({ reason: "unsupported" });
    expect(facts).not.toHaveBeenCalled();
    expect(await service.importHistory({ handle, mode: "read_only" })).toMatchObject({ status: "imported" });
    expect(facts).toHaveBeenCalledWith(ctx);
    expect(engine.importReadonly).toHaveBeenCalledWith("0102", liveControl, verdicts);
    expect(stage).toHaveBeenCalledWith(ctx, { handle, archiveHex: "0102", view: imported });
    expect(await service.importHistory({ handle, mode: "read_only" })).toMatchObject({ reason: "read_failed" });
  });

  const kdf = { mKib: 65_536, t: 3, p: 1 };
  const kekFrom = (passphrase: string, salt: Uint8Array) => Uint8Array.from({ length: 32 }, (_, i) =>
    (passphrase.length * 7 + (salt[0] ?? 0) + i) & 0xff);
  const deriveFake = () => {
    const made: Uint8Array[] = [];
    const derive = vi.fn<ArchiveKeyDerivation>((passphrase, _kdf, salt) => {
      if (passphrase === "") return Promise.resolve(undefined);
      const kek = kekFrom(passphrase, salt);
      made.push(kek);
      return Promise.resolve(kek);
    });
    return { derive, made };
  };

  it("derives the export key from the passphrase with Core's plan, hands Core only the key and wipes it", async () => {
    const meta = { archiveId: "ab".repeat(16), exportScopeHex: "a0", generatedAtHint: 0, provenanceProfiles: [] };
    const exportArchive = vi.fn<PortabilityEngine["export"]>(() => ({
      archiveHex: "0102", report: { objects: 0, blobs: 0, records: 0, omittedBlobs: [], excluded: {} },
    }));
    const plan = { saltHex: "11".repeat(16), kdf };
    const { derive, made } = deriveFake();
    const service = createPortabilityService({
      ctx, files: files(), derive,
      engine: { ...testEngine(), export: exportArchive, protectPlan: () => plan },
      history: {
        choices: () => Promise.resolve({ archive: choices, readable: "unsupported" }),
        archive: () => Promise.resolve({ meta, candidates: [] }),
      },
    });
    expect(await service.exportHistory({ ...archive, passphrase: "too short" })).toMatchObject({ reason: "invalid_scope" });
    expect(derive).not.toHaveBeenCalled();
    const passphrase = "four quiet harbour lamps";
    expect(await service.exportHistory({ ...archive, passphrase })).toMatchObject({ status: "saved" });
    expect(derive).toHaveBeenCalledWith(passphrase, kdf, Uint8Array.of(...Array<number>(16).fill(0x11)));
    expect(exportArchive.mock.calls[0]?.[1]).toEqual({ ...plan, kekHex: toHex(kekFrom(passphrase, Uint8Array.of(0x11))) });
    expect(JSON.stringify(exportArchive.mock.calls)).not.toContain(passphrase);
    expect(made.every((kek) => kek.every((byte) => byte === 0))).toBe(true);
    expect(await service.exportHistory(archive)).toMatchObject({ status: "saved" });
    expect(exportArchive.mock.calls[1]?.[1]).toBeUndefined();
  });

  it("asks for the passphrase of a protected archive, tries each passphrase recipient and keeps the key for import", async () => {
    const right = "four quiet harbour lamps";
    const salts = ["22".repeat(16), "33".repeat(16)];
    const goodKek = toHex(kekFrom(right, Uint8Array.of(0x33)));
    const inspection = {
      manifest: {
        formatVersion: "om-archive-v1", archiveId: "aa".repeat(16), encryptionProfile: "OMA-ENC-1",
        objects: 0, blobs: 0, records: 0, missingBlobs: [],
      },
      modes: { read_only: "available", same_account: "requires_live_validation" },
    } as const;
    const imported = { objects: [], records: [], quarantined: [], missingBlobs: [] };
    const engine = {
      ...testEngine(),
      protection: () => ({
        protected: true, archiveId: "aa".repeat(16),
        recipients: [
          { type: "raw_key", keyIdHex: "44".repeat(8) },
          ...salts.map((saltHex) => ({ type: "passphrase" as const, saltHex, kdf })),
        ],
      } as const),
      inspect: vi.fn<PortabilityEngine["inspect"]>((_hex, keys) =>
        keys === undefined || keys.length === 0 ? { refused: "key_required", code: 3 }
          : keys.some((key) => "passphraseKek" in key && key.passphraseKek.kekHex === goodKek) ? inspection
            : { refused: "wrong_key", code: 10 }),
      importReadonly: vi.fn<PortabilityEngine["importReadonly"]>(() => imported),
    };
    const { derive, made } = deriveFake();
    const service = createPortabilityService({
      ctx, engine, files: files(), derive,
      history: {
        choices: () => Promise.resolve({ archive: "unsupported", readable: "unsupported" } as const),
        readOnly: { facts: () => Promise.resolve({ liveControl: [], verdicts: [] }), stage: () => Promise.resolve() },
      },
    });
    const chosen = await service.chooseImportSource();
    if (chosen.status !== "selected") throw new Error("expected a locked archive");
    expect(chosen.source).toMatchObject({ locked: true });
    const { handle } = chosen.source;
    expect(derive).not.toHaveBeenCalled();
    expect(await service.importHistory({ handle, mode: "read_only" })).toMatchObject({ reason: "key_required" });
    const unlock = service.unlockImportSource?.bind(service);
    if (unlock === undefined) throw new Error("expected unlock support");
    expect(await unlock({ handle, passphrase: "wrong words entirely" })).toEqual({ status: "rejected", reason: "wrong_passphrase" });
    expect(derive).toHaveBeenCalledTimes(2);
    expect(await unlock({ handle: "another", passphrase: right })).toMatchObject({ reason: "read_failed" });
    const opened = await unlock({ handle, passphrase: right });
    expect(opened).toMatchObject({ status: "selected", source: { handle, modes: { read_only: "available", same_account: "unsupported" } } });
    expect(opened.status === "selected" && opened.source.locked).toBeFalsy();
    expect(made.every((kek) => kek.every((byte) => byte === 0))).toBe(true);
    expect(await service.importHistory({ handle, mode: "read_only" })).toMatchObject({ status: "imported" });
    expect(engine.importReadonly).toHaveBeenCalledWith("0102", [], [], [
      { passphraseKek: { saltHex: salts[1], kdf, kekHex: goodKek } },
    ]);
  });

  it("saves an updated copy of an opened archive with a new passphrase, never without one, and never touches the original", async () => {
    const right = "four quiet harbour lamps";
    const salt = "33".repeat(16);
    const goodKek = toHex(kekFrom(right, Uint8Array.of(0x33)));
    const plan = { saltHex: "55".repeat(16), kdf };
    const inspection = {
      manifest: {
        formatVersion: "om-archive-v1", archiveId: "aa".repeat(16), encryptionProfile: "OMA-ENC-1",
        objects: 0, blobs: 0, records: 0, missingBlobs: [],
      },
      modes: { read_only: "available", same_account: "requires_live_validation" },
    } as const;
    const keyHex = "00".repeat(31) + "ff";
    const repack = vi.fn<PortabilityEngine["repack"]>(() => ({
      archiveHex: "0a0b",
      from: { encryptionProfile: "OMA-ENC-1", protection: { protected: false } },
      to: { formatVersion: "om-archive-v1", encryptionProfile: "OMA-ENC-1", archiveId: "bb".repeat(16) },
      recoveryKeyHex: keyHex,
    }));
    const engine = {
      ...testEngine(),
      protection: () => ({
        protected: true, archiveId: "aa".repeat(16), recipients: [{ type: "passphrase" as const, saltHex: salt, kdf }],
      } as const),
      protectPlan: vi.fn(() => plan),
      inspect: vi.fn<PortabilityEngine["inspect"]>((_hex, keys) =>
        keys === undefined || keys.length === 0 ? { refused: "key_required", code: 3 } : inspection),
      repack,
    };
    const host = files();
    const { derive, made } = deriveFake();
    const service = createPortabilityService({ ctx, engine, files: host, derive });
    const chosen = await service.chooseImportSource();
    if (chosen.status !== "selected") throw new Error("expected a locked archive");
    const { handle } = chosen.source;
    const update = service.repackImportSource?.bind(service);
    if (update === undefined) throw new Error("expected repack support");
    expect(await update({ handle, passphrase: "a long new passphrase" })).toEqual({ status: "rejected", reason: "key_required" });
    const opened = await service.unlockImportSource?.({ handle, passphrase: right });
    expect(opened).toMatchObject({ status: "selected", source: { protected: true } });
    // A protected archive is never saved again without protection, and a weak passphrase is refused before anything runs.
    expect(await update({ handle, passphrase: null })).toEqual({ status: "rejected", reason: "invalid_scope" });
    expect(await update({ handle, passphrase: "short" })).toEqual({ status: "rejected", reason: "invalid_scope" });
    expect(repack).not.toHaveBeenCalled();
    const saved = await update({ handle, passphrase: "a long new passphrase", recoveryKey: true });
    expect(saved).toMatchObject({ status: "saved" });
    expect(saved.status === "saved" && saved.recoveryKey).toMatch(/^[0-9A-Z ]+$/);
    const newKek = toHex(kekFrom("a long new passphrase", Uint8Array.of(0x55)));
    expect(repack.mock.calls).toEqual([[
      "0102", [{ passphraseKek: { saltHex: salt, kdf, kekHex: goodKek } }],
      { saltHex: plan.saltHex, kdf, kekHex: newKek, recoveryKey: true },
    ]]);
    expect(host.save).toHaveBeenCalledWith(ctx, "archive", [{ name: "archive-updated.zip", bytes: Uint8Array.of(10, 11) }]);
    expect(made.every((kek) => kek.every((byte) => byte === 0))).toBe(true);
  });

  it("refuses a protected archive whose passphrase cost is beyond the reader's ceiling before deriving anything", async () => {
    const { derive } = deriveFake();
    const engine = {
      ...testEngine(),
      inspect: () => ({ refused: "key_required", code: 3 } as const),
      protection: () => ({
        protected: true, archiveId: "aa".repeat(16),
        recipients: [{ type: "passphrase", saltHex: "22".repeat(16), kdf: { mKib: 1 << 20, t: 3, p: 1 } }],
      } as const),
    };
    const service = createPortabilityService({ ctx, engine, files: files(), derive });
    expect(await service.chooseImportSource()).toEqual({ status: "rejected", reason: "key_required" });
    expect(derive).not.toHaveBeenCalled();
  });

  it("asks Core for a recovery key only with a passphrase, shows it once in its text form and saves nothing without it", async () => {
    const meta = { archiveId: "ab".repeat(16), exportScopeHex: "a0", generatedAtHint: 0, provenanceProfiles: [] };
    const report = { objects: 0, blobs: 0, records: 0, omittedBlobs: [], excluded: {} };
    const keyHex = "00".repeat(31) + "ff";
    const exportArchive = vi.fn<PortabilityEngine["export"]>((_input, protect) => ({
      archiveHex: "0102", report, ...(protect?.recoveryKey === true ? { recoveryKeyHex: keyHex } : {}),
    }));
    const host = files();
    const service = createPortabilityService({
      ctx, files: host, derive: deriveFake().derive,
      engine: { ...testEngine(), export: exportArchive, protectPlan: () => ({ saltHex: "11".repeat(16), kdf }) },
      history: {
        choices: () => Promise.resolve({ archive: choices, readable: "unsupported" }),
        archive: () => Promise.resolve({ meta, candidates: [] }),
      },
    });
    const passphrase = "four quiet harbour lamps";
    expect(await service.exportHistory({ ...archive, passphrase: null, recoveryKey: true }))
      .toMatchObject({ reason: "invalid_scope" });
    expect(exportArchive).not.toHaveBeenCalled();
    const saved = await service.exportHistory({ ...archive, passphrase, recoveryKey: true });
    expect(saved).toMatchObject({
      status: "saved", recoveryKey: "AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AD7Q",
    });
    expect(exportArchive.mock.calls[0]?.[1]).toMatchObject({ recoveryKey: true });
    const plain = await service.exportHistory({ ...archive, passphrase });
    expect(plain).toMatchObject({ status: "saved" });
    expect(plain.status === "saved" && "recoveryKey" in plain).toBe(false);
    expect(exportArchive.mock.calls[1]?.[1]).not.toHaveProperty("recoveryKey");
    const saves = host.save.mock.calls.length;
    exportArchive.mockReturnValueOnce({ archiveHex: "0102", report });
    expect(await service.exportHistory({ ...archive, passphrase, recoveryKey: true })).toMatchObject({ reason: "write_failed" });
    expect(host.save.mock.calls.length).toBe(saves);
  });

  it("opens a protected archive with its recovery key without deriving anything, and tells a malformed key from a wrong one", async () => {
    const keyHex = "5a".repeat(32);
    const typed = formatRecoveryKey(keyHex)?.toLowerCase().replaceAll(" ", "-");
    if (typed === undefined) throw new Error("expected a key");
    const inspection = {
      manifest: {
        formatVersion: "om-archive-v1", archiveId: "aa".repeat(16), encryptionProfile: "OMA-ENC-1",
        objects: 0, blobs: 0, records: 0, missingBlobs: [],
      },
      modes: { read_only: "available", same_account: "requires_live_validation" },
    } as const;
    const imported = { objects: [], records: [], quarantined: [], missingBlobs: [] };
    const engine = {
      ...testEngine(),
      // The passphrase recipient is beyond the reader's ceiling, so only the recovery key is offered.
      protection: () => ({
        protected: true, archiveId: "aa".repeat(16),
        recipients: [
          { type: "passphrase", saltHex: "22".repeat(16), kdf: { mKib: 1 << 20, t: 3, p: 1 } },
          { type: "raw_key", keyIdHex: "44".repeat(8) },
        ],
      } as const),
      inspect: vi.fn<PortabilityEngine["inspect"]>((_hex, keys) =>
        keys === undefined || keys.length === 0 ? { refused: "key_required", code: 3 }
          : keys.some((key) => "rawKey" in key && key.rawKey.keyHex === keyHex) ? inspection
            : { refused: "wrong_key", code: 10 }),
      importReadonly: vi.fn<PortabilityEngine["importReadonly"]>(() => imported),
    };
    const { derive } = deriveFake();
    const service = createPortabilityService({
      ctx, engine, files: files(), derive,
      history: {
        choices: () => Promise.resolve({ archive: "unsupported", readable: "unsupported" } as const),
        readOnly: { facts: () => Promise.resolve({ liveControl: [], verdicts: [] }), stage: () => Promise.resolve() },
      },
    });
    const chosen = await service.chooseImportSource();
    if (chosen.status !== "selected") throw new Error("expected a locked archive");
    expect(chosen.source).toMatchObject({ locked: true, unlockWith: ["recovery_key"] });
    const { handle } = chosen.source;
    const unlock = service.unlockImportSource?.bind(service);
    if (unlock === undefined) throw new Error("expected unlock support");
    expect(await unlock({ handle, passphrase: "four quiet harbour lamps" })).toMatchObject({ reason: "key_required" });
    expect(await unlock({ handle, recoveryKey: typed.slice(0, -2) })).toEqual({ status: "rejected", reason: "recovery_key_format" });
    expect(await unlock({ handle, recoveryKey: formatRecoveryKey("5b".repeat(32)) ?? "" }))
      .toEqual({ status: "rejected", reason: "wrong_recovery_key" });
    const opened = await unlock({ handle, recoveryKey: typed });
    expect(opened).toMatchObject({ status: "selected", source: { handle, modes: { read_only: "available" } } });
    expect(derive).not.toHaveBeenCalled();
    expect(await service.importHistory({ handle, mode: "read_only" })).toMatchObject({ status: "imported" });
    expect(engine.importReadonly).toHaveBeenCalledWith("0102", [], [], [{ rawKey: { keyHex } }]);
  });
});

const wasm = new URL("../../../../../packages/om-core-wasm/dist/om_wasm_scope.wasm", import.meta.url);

const groupWasm = new URL("../../../../../packages/om-core-wasm/dist/om_wasm_groups.wasm", import.meta.url);

it.skipIf(!existsSync(wasm) || !existsSync(groupWasm))("restores exact Room receipts with the engineering Wasm module", async () => {
  const kv = createMemoryKv();
  const profileId = ctx.profileId;
  const boot = async (module: URL) => {
    const core = await instantiateCore(readFileSync(module));
    const rt = await createCoreRuntime({
      core, provider: createMemoryProvider(), storage: () => kv, autoDrain: false,
      home: { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] },
      ...(module === groupWasm ? { groupDriver: { retryMs: 0 } } : {}),
    });
    const context = await rt.openProfile(profileId);
    return { rt, core, context, engines: createScopeEngines(core, context) };
  };
  const groups = await boot(groupWasm);
  let conversation: ConversationId;
  try {
    await groups.rt.dispatch({ kind: "CreateIdentityProfile", ctx: groups.context, operationId: asOperationId("identity"), label: "Member" });
    await groups.rt.flush(profileId);
    const created = await groups.rt.groups.do(groups.context, { kind: "create", name: "Room", relationshipIds: [] });
    expect(created.ok).toBe(true);
    await groups.rt.idle();
    const row = groups.rt.groups.list(groups.context)[0];
    if (row === undefined) throw new Error("Room missing");
    conversation = asConversationId(row.conversationId);
  } finally {
    groups.rt.dispose();
  }

  const handle = bridgeRoomHandle(profileId, conversation);
  const roomKv = createMemoryKv();
  const store = new RoomSnapshotStore(roomKv);
  const operationId = "22".repeat(32);
  const operation = { operationId, mutation: "remove", principal: bridge } as const;
  const initial = await boot(wasm);
  try {
    expect(initial.engines.roomServices.open(handle, { quorum: null, sequencingTimeout: 10 })).toEqual({ done: true });
    const removal = () => initial.engines.roomServices.remove(handle, ["room.install_service"], bridge, operationId);
    expect(removal()).toEqual({ refused: "not_authorized" });
    expect(removal()).toEqual({ refused: "not_authorized" });
    expect(initial.engines.roomServices.remove(handle, [], "63".repeat(32), operationId)).toEqual({ refused: "operation_conflict" });
    for (let n = 0; n < 64; n++) {
      const id = n.toString(16).padStart(64, "0");
      expect(initial.engines.roomServices.remove(handle, [], bridge, id)).toEqual({ refused: "not_authorized" });
    }
    expect(initial.engines.roomServices.operation(handle, operation)).toEqual({ result: null });
    expect(removal()).toEqual({ refused: "not_authorized" });
    const snapshot = initial.engines.roomSnapshot.export(handle, "service", initial.context);
    if ("refused" in snapshot) throw new Error(snapshot.refused);
    await store.save(profileId, conversation, "service", snapshot.snapshot);
  } finally {
    initial.rt.dispose();
  }

  const restarted = await boot(wasm);
  try {
    const snapshot = await store.load(profileId, conversation, "service");
    if (snapshot === null) throw new Error("Snapshot missing");
    const tampered = snapshot.slice(0, -1) + (snapshot.endsWith("0") ? "1" : "0");
    expect(restarted.engines.roomSnapshot.import(handle, "service", tampered, restarted.context)).toEqual({ refused: "invalid_snapshot" });
    const host = createScopeServices({
      enabled: true, ctx: restarted.context, loaded: {
        core: restarted.core, connectedServices: {},
        roomStorage: { kv: roomKv, observeCurrentHeads: async () => {} },
      },
    });
    expect(await host.connectedServices?.state(conversation)).toEqual({ entries: [], invocation: null, outcome: null });
    expect(restarted.engines.roomServices.operation(handle, operation)).toEqual({
      result: { refused: "not_authorized" },
    });
  } finally {
    restarted.rt.dispose();
  }
});

describe.skipIf(!existsSync(wasm))("engineering Wasm scope host", () => {
  it("uses the real portability engine to inspect and stage archive-only history", async () => {
    const core = await instantiateCore(readFileSync(wasm));
    const engine = createPortabilityEngine(core);
    const bytesHex = "0102";
    const exported = engine.export({
      candidates: [{ item: { kind: "object", objectType: "test.room.control", bytesHex }, disappearing: false, viewOnce: false }],
      selection: { includeBlobs: false },
      meta: { archiveId: "ab".repeat(16), exportScopeHex: "a0", generatedAtHint: 0, provenanceProfiles: [] },
    });
    if ("refused" in exported) throw new Error(exported.refused);
    const stage = vi.fn(() => Promise.resolve());
    const hash = createHash("sha256").update(Buffer.from(bytesHex, "hex")).digest("hex");
    const verdicts = [{
      objectType: "test.room.control",
      sha256: hash,
      verified: { control: { stream: "room", version: 1 } },
    }];
    const scope = createScopeServices({
      ctx, enabled: true, loaded: {
        core,
        portability: {
          files: { ...files(), pick: () => Promise.resolve({ name: "archive.zip", bytes: Buffer.from(exported.archiveHex, "hex") }) },
          history: {
            choices: () => Promise.resolve({ archive: "device_unavailable", readable: "device_unavailable" }),
            readOnly: { facts: () => Promise.resolve({ liveControl: [{ stream: "room", version: 2 }], verdicts }), stage },
          },
        },
      },
    });
    const service = scope.portability;
    if (service === undefined) throw new Error("Expected portability service");
    const selected = await service.chooseImportSource();
    if (selected.status !== "selected") throw new Error("Expected a valid archive");
    expect(await service.importHistory({ mode: "read_only", handle: selected.source.handle })).toMatchObject({
      status: "imported", report: { details: { lossy: [{ code: "stale_control", count: 1 }] } },
    });
    expect(stage.mock.calls).toMatchObject([[ctx, {
      handle: selected.source.handle, archiveHex: exported.archiveHex,
      view: {
        objects: [{ path: `canonical/objects/${hash}`, status: { kind: "stale_control", archived: "1", live: "2" } }],
      },
    }]]);
  });

  it("refuses a Room handle in another profile and settles the unavailable change", async () => {
    const core = await instantiateCore(readFileSync(wasm));
    const rt = await createCoreRuntime({
      core, provider: createMemoryProvider(), storage: () => createMemoryKv(), autoDrain: false,
      home: { tier: "none", observers: ["no_third_party"], migrationAvailable: false, clientOriginChoice: ["default_origin"] },
    });
    try {
      const profile = await rt.openProfile(ctx.profileId);
      const another = await rt.openProfile(other.profileId);
      const handle = bridgeRoomHandle(profile.profileId, room);
      const engines = createScopeEngines(core, another);
      expect(engines.bridgeRoom.list(handle)).toEqual({ refused: "not_authorized" });
      const service = createBridgeService({ ctx: another, engines, pending: new MemoryPendingStore() });
      await expect(service.change(room, admit)).resolves.toEqual({
        bridges: [], outcome: { kind: "Rejected", reason: "unavailable" },
      });
      const portability = createPortabilityService({ ctx: profile, engine: createPortabilityEngine(core), files: files() });
      expect(await portability.exportHistory(archive)).toEqual({ status: "rejected", reason: "device_unavailable" });
    } finally {
      rt.dispose();
    }
  });

  it("carries a typing hint end to end on an already open channel only after both switches are on (ADR-0288)", async () => {
    const { alice, bob, carol, aConv, bConv } = await connectPair();
    const persistOn = (core: typeof alice.core) => (c: { id: number }) => {
      core.call({ cmd: "finish_commit", commitId: c.id, ok: true });
      return Promise.resolve();
    };
    try {
      const a = createTypingService({ ctx: alice.ctx, engines: alice.engines, persist: persistOn(alice.core) });
      const b = createTypingService({ ctx: bob.ctx, engines: bob.engines, persist: persistOn(bob.core) });
      const wire: string[] = [];
      const route: { toBob?: (start: boolean) => void } = {};
      const decode = (bytes: Uint8Array) => bob.core.call({ cmd: "lan_frame_decode", bytes: Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("") }) as { kind: string; state?: string };
      const aSide = a.attach(aConv, { canSend: () => true, send: (bytes) => {
        const w = decode(bytes);
        wire.push(Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join(""));
        if (w.kind === "typing") route.toBob?.(w.state === "start");
      } });
      const bSide = b.attach(bConv, { canSend: () => true, send: () => undefined });
      route.toBob = (start) => { bSide.received(start); };
      const seen: boolean[] = [];
      b.watch(bConv, (v) => seen.push(v));
      // Off by default in both directions: typing sends nothing and nothing shows.
      expect(await a.prefs()).toEqual({ send: false, show: false });
      a.input(aConv);
      expect(wire).toEqual([]);
      // Alice lets Bob see; Bob still shows nothing until he turns showing on.
      expect(await a.set({ send: true, show: false })).toEqual({ prefs: { send: true, show: false } });
      a.input(aConv);
      expect(wire).toEqual(["a3000101091001"]);
      expect(seen).toEqual([false]);
      expect(await b.set({ send: false, show: true })).toEqual({ prefs: { send: false, show: true } });
      a.input(aConv); // inside the four-second refresh gap: nothing more goes out
      expect(wire).toEqual(["a3000101091001"]);
      // A conversation with no open channel gets nothing at all.
      a.input("no-channel");
      // The stop clears Bob's hint at once.
      bSide.received(true);
      expect(seen.at(-1)).toBe(true);
      a.done(aConv);
      expect(wire).toEqual(["a3000101091001", "a3000101091002"]);
      expect(seen.at(-1)).toBe(false);
      aSide.closed();
      a.input(aConv);
      expect(wire).toHaveLength(2);
    } finally {
      for (const { rt } of [alice, bob, carol]) rt.dispose();
    }
  });

  it("uses the real nearby choice only in the captured profile", async () => {
    const { alice, bob, carol, aConv } = await connectPair();
    const platform = { localDelivery: () => available({ probe: () => Promise.resolve("available" as const) }) };
    try {
      const service = createNearbyService({ ctx: alice.ctx, engines: alice.engines, platform });
      expect(await service.state(aConv)).toEqual({ enabled: false, available: true });
      expect(await service.set(aConv, true)).toEqual({ enabled: true, available: true });
      // A context for a stale generation is refused by Core; the adapter never retries it under another profile.
      const stale = createNearbyService({ ctx: { ...alice.ctx, generation: "gen-stale" as typeof alice.ctx.generation }, engines: alice.engines, platform });
      await expect(stale.state(aConv)).rejects.toThrow();
    } finally {
      for (const { rt } of [alice, bob, carol]) rt.dispose();
    }
  });
});
