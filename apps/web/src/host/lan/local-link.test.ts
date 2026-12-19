// SPDX-License-Identifier: MPL-2.0
// Host policy for the LAN key fetch (ADR-0323), with fake engines: the Core side is covered by lan_async_key_session.rs and
// the wasm binding by lan-async-key-transfer.test.ts.
import { asProfileGeneration, asProfileId, available, captureProfileContext } from "@om/platform-api";
import { describe, expect, it, vi } from "vitest";
import type { LanAsyncKeyChannelOptions } from "../../../../../packages/om-core-wasm/src/lan-async-key-transfer";
import type { ScopeEngines } from "../../../../../packages/om-core-wasm/src/scope-engines";
import { createLocalLinkService, GRANT_DAYS, GRANT_EVERY_MS, needsSession, type LocalLinkBytes } from "./local-link";
import { createNearbyService } from "./nearby";

const ctx = captureProfileContext(asProfileId("one"), asProfileGeneration("generation-1"));
const DAY_S = 24 * 60 * 60;

function fixture(on: Record<string, boolean> = { alice: true }) {
  const choice = new Map(Object.entries(on));
  const grants: { id: string; expiresAt: number }[] = [];
  let sent = true;
  let sealedSession = "";
  const engines = {
    lanNearby: {
      state: (_c: unknown, id: string) => ({ enabled: choice.get(id) === true, available: true }),
      set: (_c: unknown, id: string, v: boolean) => { choice.set(id, v); return { enabled: v, available: true }; },
      advertise: () => ({ tags: [] }),
      observe: () => ({ conversationId: null }),
    },
    lanAsyncKey: {
      grant: (_c: unknown, id: string, expiresAt: number) => { grants.push({ id, expiresAt }); const ok = sent; sent = true; return { sent: ok, step: {} }; },
    },
    lanSignal: {
      seal: (_c: unknown, _id: string, a: { sessionId: string }) => { sealedSession = a.sessionId; return { envelope: "aa" }; },
      open: () => ({ kind: "answer", sessionId: sealedSession, sdp: "answer-sdp" }),
    },
  } as unknown as ScopeEngines;
  let t = 1_800_000_000_000;
  let steps = 0;
  const runStep = <T,>(call: () => T): Promise<T> => { steps += 1; return Promise.resolve(call()); };
  const attached: LanAsyncKeyChannelOptions[] = [];
  const start = vi.fn(() => Promise.resolve({ started: true }));
  const svc = createLocalLinkService({
    ctx, engines, core: { call: () => ({}) }, runStep, sha256: () => "", now: () => t,
    attach: (o) => { attached.push(o); return { startSessionFromHeldGrant: start }; },
  });
  return {
    svc, engines, grants, runStep, steps: () => steps, attached, start, choice,
    later: (ms: number) => { t += ms; },
    failNextSend: () => { sent = false; },
    nowS: () => Math.floor(t / 1000),
  };
}

function bytes(): LocalLinkBytes & { sent: Uint8Array[] } {
  const sent: Uint8Array[] = [];
  return {
    sent, send: (b) => { sent.push(b); }, canSend: () => true, onDrain: () => undefined, onMessage: () => undefined,
    onClose: () => undefined, close: () => undefined,
  };
}

describe("local link: grants inside the conversation (ADR-0323)", () => {
  it("sends one 7-day grant to a contact whose choice is on, through the runtime's durable step", async () => {
    const f = fixture();
    expect(await f.svc.offerGrant("alice")).toBe(true);
    expect(f.grants).toEqual([{ id: "alice", expiresAt: f.nowS() + GRANT_DAYS * DAY_S }]);
    expect(f.steps()).toBe(1);
  });

  it("sends nothing to a contact whose choice is off", async () => {
    const f = fixture({ alice: false });
    expect(await f.svc.offerGrant("alice")).toBe(false);
    expect(await f.svc.offerGrant("stranger")).toBe(false);
    expect(f.grants).toEqual([]);
  });

  it("sends at most one a day, even when asked twice at once", async () => {
    const f = fixture();
    expect(await Promise.all([f.svc.offerGrant("alice"), f.svc.offerGrant("alice")])).toEqual([true, false]);
    f.later(GRANT_EVERY_MS - 1);
    expect(await f.svc.offerGrant("alice")).toBe(false);
    f.later(1);
    expect(await f.svc.offerGrant("alice")).toBe(true);
    expect(f.grants).toHaveLength(2);
  });

  it("tries again later when the grant could not be encrypted to the contact", async () => {
    const f = fixture();
    f.failNextSend();
    expect(await f.svc.offerGrant("alice")).toBe(false);
    expect(await f.svc.offerGrant("alice")).toBe(true); // attempted again: nothing reached the contact before
    expect(f.grants).toHaveLength(2);
  });

  it("refresh covers only contacts whose choice is on", async () => {
    const f = fixture({ alice: true, bob: false, carol: true });
    await f.svc.refresh(["alice", "bob", "carol"]);
    expect(f.grants.map((g) => g.id)).toEqual(["alice", "carol"]);
  });

  it("turning the choice on sends a grant; turning it off stops them", async () => {
    const f = fixture({ alice: false });
    const nearby = createNearbyService({
      ctx, engines: f.engines,
      platform: { localDelivery: () => available({ probe: () => Promise.resolve("available") }) } as never,
      onChange: (id, on) => { if (on) void f.svc.offerGrant(id); else f.svc.forget(id); },
    });
    await nearby.set("alice", true);
    await Promise.resolve();
    expect(f.grants.map((g) => g.id)).toEqual(["alice"]);
    await nearby.set("alice", false);
    f.later(GRANT_EVERY_MS);
    expect(await f.svc.offerGrant("alice")).toBe(false);
    expect(f.grants).toHaveLength(1);
  });
});

describe("local link: an open channel to the contact (ADR-0323)", () => {
  it("binds the key fetch, sends a fresh grant, and passes other frames on, early ones kept", async () => {
    const f = fixture();
    const ch = bytes();
    const link = f.svc.attach("alice", ch);
    expect(f.attached).toHaveLength(1);
    expect(f.attached[0]?.conversationId).toBe("alice");
    expect(f.attached[0]?.runStep).toBe(f.runStep);
    await Promise.resolve();
    expect(f.grants.map((g) => g.id)).toEqual(["alice"]);
    f.attached[0]?.onOtherFrame?.(new Uint8Array([1]));
    const got: number[] = [];
    link.rest.onMessage((b) => { got.push(b[0] ?? -1); });
    f.attached[0]?.onOtherFrame?.(new Uint8Array([2]));
    expect(got).toEqual([1, 2]);
    link.rest.send(new Uint8Array([9]));
    expect(ch.sent).toHaveLength(1);
    expect(f.start).not.toHaveBeenCalled();
  });

  it("uses the held grant once when this device has no session with the contact", async () => {
    const f = fixture();
    const link = f.svc.attach("alice", bytes(), { needSession: true });
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(await link.startSession()).toEqual({ started: true });
  });

  it("a failed fetch reads as no result", async () => {
    const f = fixture();
    f.start.mockImplementationOnce(() => Promise.reject(new Error("closed")));
    expect(await f.svc.attach("alice", bytes()).startSession()).toBeNull();
  });

  it("opens no channel for a contact whose choice is off", async () => {
    const f = fixture({ alice: false });
    const peer = { offer: vi.fn(), accept: vi.fn(), finish: vi.fn(), opened: vi.fn(), close: vi.fn() };
    const signaller = { send: vi.fn(), receive: vi.fn() };
    expect(await f.svc.open("alice", { role: "initiate", peer, signaller })).toBeNull();
    expect(peer.offer).not.toHaveBeenCalled();
    expect(signaller.send).not.toHaveBeenCalled();
  });

  it("opens the channel with the host's signal route under a fresh session id, then binds it", async () => {
    const f = fixture();
    const ch = bytes();
    const peer = {
      offer: vi.fn(() => Promise.resolve("offer-sdp")), accept: vi.fn(), finish: vi.fn(() => Promise.resolve()),
      opened: vi.fn(() => Promise.resolve(ch)), close: vi.fn(),
    };
    const signaller = { send: vi.fn(() => Promise.resolve()), receive: vi.fn(() => Promise.resolve("bb")) };
    const link = await f.svc.open("alice", { role: "initiate", peer, signaller, needSession: true });
    expect(link).not.toBeNull();
    expect(signaller.send).toHaveBeenCalledWith("aa");
    expect(peer.finish).toHaveBeenCalledWith("answer-sdp");
    expect(f.attached[0]?.channel).toBe(ch);
    expect(f.start).toHaveBeenCalledTimes(1);
  });
});

describe("local link: Core says whether a held grant is worth spending (ADR-0323 rule 3)", () => {
  const engines = (answer: () => unknown) => ({ lanAsyncKey: { needsSession: answer } }) as unknown as Pick<ScopeEngines, "lanAsyncKey">;

  it("follows Core's yes or no", () => {
    expect(needsSession(engines(() => ({ needsSession: true })), ctx, "alice")).toBe(true);
    expect(needsSession(engines(() => ({ needsSession: false })), ctx, "alice")).toBe(false);
  });

  it("is false when Core refuses or cannot be reached, so no grant is spent on a guess", () => {
    expect(needsSession(engines(() => ({ refused: "unavailable" })), ctx, "alice")).toBe(false);
    expect(needsSession(engines(() => { throw new Error("busy"); }), ctx, "alice")).toBe(false);
  });
});
