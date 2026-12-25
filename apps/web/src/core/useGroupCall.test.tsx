// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupCallKeyChange, GroupCallView, GroupId, ProfileExecutionContext } from "@om/platform-api";
import type { GroupCallDriver } from "@om/core-wasm";
import type { ConversationServices } from "@om/ui";
import type { GroupMeshFacts, MeshIcePolicy } from "@om/web-platform/mesh";
import { sessionBusy } from "../sw/busy";

const mesh = { start: vi.fn(() => Promise.resolve()), take: vi.fn(() => Promise.resolve()), sync: vi.fn(() => Promise.resolve()), close: vi.fn(), setEnabled: vi.fn(), forwarded: vi.fn(() => false) };
let facts: GroupMeshFacts | undefined;
let ice: MeshIcePolicy | undefined;
vi.mock("./groupCallTransport", () => ({
  createGroupCallMesh: (_me: string, f: GroupMeshFacts, i: MeshIcePolicy) => { facts = f; ice = i; return mesh; },
}));
const { useGroupCall } = await import("./useGroupCall");

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const ME = "aa".repeat(16);
const PEER = "bb".repeat(16);
const STRANGER = "cc".repeat(16);
const CALL = "11".repeat(16);
const room = "g1" as GroupId;

function setup(running: GroupCallView[] = [], over: { onJoin?: GroupCallKeyChange[]; refuse?: string } = {}) {
  let calls: GroupCallView[] = running;
  let keys: GroupCallKeyChange[] = [];
  const done: unknown[] = [];
  const order: number[] = [];
  const client = {
    subscribe: () => () => undefined,
    query: (q: { kind: string }) => Promise.resolve(
      q.kind === "GetPrivacyLevel" ? "recommended" : q.kind === "GetDevices" ? { devices: [{ id: ME.toUpperCase(), isCurrent: true }] } : null,
    ),
    groups: {
      available: () => true,
      do: vi.fn((_ctx: unknown, intent: { kind: string }) => {
        done.push(intent);
        order.push(mesh.start.mock.invocationCallOrder.length === 0 ? -1 : Number.MAX_SAFE_INTEGER);
        if (intent.kind === "join_call" && over.refuse !== undefined) return Promise.resolve({ ok: false, refused: over.refuse });
        if (intent.kind === "join_call") keys.push(...(over.onJoin ?? []));
        if (intent.kind === "join_call") calls = [{ callId: CALL, joined: true, others: [PEER, STRANGER], accounts: ["acct-peer", "acct-stranger"], contacts: [true, false] }];
        return Promise.resolve({ ok: true, out: [], events: [] });
      }),
      get: () => ({ people: [{ account: "acct-me", display: "Maya", you: true }, { account: "acct-peer", display: "Pat", you: false }, { account: "acct-stranger", display: "Sam", you: false }] }),
    },
  };
  const registry = { resolve: ({ actionId, params }: { actionId: string; params: Record<string, unknown> }) => ({
    status: "group", intent: actionId === "group-join-call" ? { kind: "join_call", ...params } : { kind: "leave_call", ...params },
  }) };
  const driver: GroupCallDriver = {
    view: () => calls,
    takeKeys: () => { const out = keys; keys = []; return Promise.resolve(out); },
    tick: () => Promise.resolve({ ok: true, out: [], events: [] } as never),
  };
  const services = { client, ctx: {} as ProfileExecutionContext, registry } as unknown as ConversationServices;
  return { services, driver, done, firstDo: () => order[0] ?? -1, push: (k: GroupCallKeyChange) => { keys.push(k); } };
}

describe("useGroupCall", () => {
  it("asks for media before joining, hands this call's keys to the mesh, wipes others, and follows the view", async () => {
    const s = setup();
    const h = renderHook(() => useGroupCall(s.services, s.driver, undefined));
    await waitFor(() => { expect(h.result.current).toBeDefined(); });
    await new Promise((r) => setTimeout(r, 20));
    act(() => { h.result.current?.join(room, false); });
    await waitFor(() => { expect(s.done).toContainEqual(expect.objectContaining({ kind: "join_call" })); });
    expect(mesh.start.mock.invocationCallOrder[0]).toBeLessThan(s.firstDo());
    expect(mesh.setEnabled).not.toHaveBeenCalled();
    expect(sessionBusy()).toBe(true);
    const mine = new Uint8Array(32).fill(1);
    const other = new Uint8Array(32).fill(2);
    s.push({ kind: "send", conversationId: room, callId: CALL, kid: 1n, base: mine });
    s.push({ kind: "send", conversationId: "g2" as GroupId, callId: CALL, kid: 1n, base: other });
    await waitFor(() => { expect(mesh.sync).toHaveBeenCalledWith([PEER, STRANGER]); }, { timeout: 3000 });
    await waitFor(() => { expect(mesh.take).toHaveBeenCalledWith(expect.objectContaining({ kind: "send", conversationId: room })); }, { timeout: 3000 });
    expect(other).toEqual(new Uint8Array(32));
    expect(h.result.current?.peers.map((p) => p.account)).toEqual(["acct-peer", "acct-stranger"]);

    // A contact gets the direct policy at the Recommended level; a stranger without a TURN lease is unreachable, even when this
    // device has a name for that account from a pending or blocked relationship (finding C-1): only Core's contact flag counts.
    expect(await ice?.(PEER)).toMatchObject({ iceTransportPolicy: "all" });
    expect(await ice?.(STRANGER)).toBeUndefined();

    await act(async () => { await facts?.describe(PEER, "offer", "sdp"); });
    expect(s.done).toContainEqual({ kind: "describe_call", conversationId: room, callId: CALL, to: PEER, descriptionKind: "offer", description: "sdp" });

    act(() => { h.result.current?.leave(); });
    await waitFor(() => { expect(s.done).toContainEqual(expect.objectContaining({ kind: "leave_call", callId: CALL })); });
    expect(mesh.close).toHaveBeenCalled();
    expect(sessionBusy()).toBe(false);
    h.unmount();
  });

  it("takes only the call it joined for its own when another call of the group changes at the same time", async () => {
    const OTHER = "22".repeat(16);
    const s = setup([], { onJoin: [
      { kind: "forget", conversationId: room, callId: OTHER, sender: PEER },
      { kind: "send", conversationId: room, callId: CALL, kid: 1n, base: new Uint8Array(32).fill(1) },
    ] });
    const h = renderHook(() => useGroupCall(s.services, s.driver, undefined));
    await waitFor(() => { expect(h.result.current).toBeDefined(); });
    await new Promise((r) => setTimeout(r, 20));
    act(() => { h.result.current?.join(room, false); });
    await waitFor(() => { expect(mesh.take).toHaveBeenCalledWith(expect.objectContaining({ kind: "send", callId: CALL })); }, { timeout: 3000 });
    expect(mesh.take).not.toHaveBeenCalledWith(expect.objectContaining({ callId: OTHER }));
    act(() => { h.result.current?.leave(); });
    await waitFor(() => { expect(s.done).toContainEqual(expect.objectContaining({ kind: "leave_call", callId: CALL })); });
    h.unmount();
  });

  it("says that the connection failed, not that the group refuses, when the join could not reach a server", async () => {
    for (const [refuse, error] of [["unavailable", "connection"], ["not_authorized", "refused"]] as const) {
      const s = setup([], { refuse });
      const h = renderHook(() => useGroupCall(s.services, s.driver, undefined));
      await waitFor(() => { expect(h.result.current).toBeDefined(); });
      await new Promise((r) => setTimeout(r, 20));
      act(() => { h.result.current?.join(room, false); });
      await waitFor(() => { expect(h.result.current?.error).toBe(error); });
      expect(h.result.current?.liveGroup).toBeNull();
      act(() => { h.result.current?.join(room, false); }); // the person can try again
      await waitFor(() => { expect(s.done.filter((i) => (i as { kind: string }).kind === "join_call")).toHaveLength(2); });
      h.unmount();
    }
  });

  it("joins muted when this account's other device is already in the call, and says why until the person chooses", async () => {
    const s = setup([{ callId: CALL, joined: false, others: [PEER], accounts: ["acct-me"], contacts: [true] }]);
    const h = renderHook(() => useGroupCall(s.services, s.driver, undefined));
    await waitFor(() => { expect(h.result.current).toBeDefined(); });
    await new Promise((r) => setTimeout(r, 20));
    act(() => { h.result.current?.view(room); });
    await waitFor(() => { expect(h.result.current?.view(room)).toBeDefined(); }, { timeout: 3000 });
    act(() => { h.result.current?.join(room, false); });
    await waitFor(() => { expect(s.done).toContainEqual(expect.objectContaining({ kind: "join_call" })); });
    expect(mesh.setEnabled).toHaveBeenCalledWith("audio", false);
    expect(mesh.setEnabled.mock.invocationCallOrder[0]).toBeLessThan(s.firstDo());
    expect(h.result.current).toMatchObject({ muted: true, mutedForOtherDevice: true });
    act(() => { h.result.current?.toggle("audio"); });
    expect(mesh.setEnabled).toHaveBeenLastCalledWith("audio", true);
    expect(h.result.current).toMatchObject({ muted: false, mutedForOtherDevice: false });
    h.unmount();
  });

  it("is absent without the group call driver", () => {
    const s = setup();
    const h = renderHook(() => useGroupCall(s.services, undefined, undefined));
    expect(h.result.current).toBeUndefined();
  });
});
