// SPDX-License-Identifier: MPL-2.0
// The typing controller carries only what Core returns, on a channel that is already open, and never anything else
// (ADR-0288; TYPE-02 and TYPE-03 at the host edge). Core's own rules are tested in Rust; here Core is a fake that records calls.
import { describe, expect, it } from "vitest";
import { asProfileGeneration, asProfileId, captureProfileContext } from "@om/platform-api";
import { lanTyping, type TypingChannel } from "./lan-typing";
import type { ScopeEngines, TypingOp, TypingStep } from "./scope-engines";

const ctx = captureProfileContext(asProfileId("p"), asProfileGeneration("g"));

function fakeEngines(answer: (op: TypingOp) => TypingStep | { refused: string }) {
  const calls: { conversationId: string; op: TypingOp }[] = [];
  const engines: Pick<ScopeEngines, "typing"> = {
    typing: {
      prefs: () => ({ send: false, show: false }),
      setPrefs: () => ({ refused: "unused", commit: null }),
      step: (c, conversationId, op) => { expect(c).toEqual(ctx); calls.push({ conversationId, op }); return answer(op); },
    },
  };
  return { engines, calls };
}

function fakeChannel(canSend = true) {
  const sent: Uint8Array[] = [];
  let ok = canSend;
  const channel: TypingChannel = { send: (b) => { sent.push(b); }, canSend: () => ok };
  return { channel, sent, setCanSend: (v: boolean) => { ok = v; } };
}

function fakeTimers() {
  const pending: { cb: () => void; ms: number; live: boolean }[] = [];
  return {
    pending,
    setTimer: (cb: () => void, ms: number) => { const t = { cb, ms, live: true }; pending.push(t); return t; },
    clearTimer: (t: unknown) => { (t as { live: boolean }).live = false; },
    fire: () => { for (const t of pending.splice(0)) if (t.live) t.cb(); },
  };
}

const idle: TypingStep = { frame: null, visible: false, hideInMs: 0 };

describe("typing hints on an already open channel", () => {
  it("sends exactly the frame Core returns and nothing when Core returns none", () => {
    const { engines, calls } = fakeEngines((op) => op.kind === "input" ? { ...idle, frame: "a3000101091001" } : op.kind === "done" ? { ...idle, frame: "a3000101091002" } : idle);
    const { channel, sent } = fakeChannel();
    const t = lanTyping({ engines, ctx, conversationId: "c1", channel, onVisible: () => undefined });
    t.input();
    t.done();
    expect(sent.map((b) => [...b])).toEqual([[0xa3, 0, 1, 1, 9, 0x10, 1], [0xa3, 0, 1, 1, 9, 0x10, 2]]);
    expect(calls.map((c) => [c.conversationId, c.op.kind])).toEqual([["c1", "input"], ["c1", "done"]]);
  });

  it("drops a hint when the channel cannot take it now, and never retries it", () => {
    const { engines } = fakeEngines(() => ({ ...idle, frame: "a3000101091001" }));
    const fc = fakeChannel(false);
    const t = lanTyping({ engines, ctx, conversationId: "c1", channel: fc.channel, onVisible: () => undefined });
    t.input();
    fc.setCanSend(true);
    expect(fc.sent).toEqual([]);
  });

  it("shows the other person's hint and hides it when Core says it has expired", () => {
    let visible = true;
    const { engines } = fakeEngines((op) => op.kind === "received" ? { frame: null, visible: true, hideInMs: 8_000 } : { ...idle, visible });
    const timers = fakeTimers();
    const seen: boolean[] = [];
    const t = lanTyping({ engines, ctx, conversationId: "c1", channel: fakeChannel().channel, onVisible: (v) => seen.push(v), ...timers });
    t.received(true);
    expect(seen).toEqual([true]);
    expect(timers.pending.map((p) => p.ms)).toEqual([8_000]);
    visible = false;
    timers.fire();
    expect(seen).toEqual([true, false]);
  });

  it("on close forgets the conversation, hides the hint and does nothing afterwards", () => {
    const { engines, calls } = fakeEngines((op) => op.kind === "received" ? { frame: null, visible: true, hideInMs: 8_000 } : { ...idle, frame: "a3000101091001" });
    const { channel, sent } = fakeChannel();
    const seen: boolean[] = [];
    const timers = fakeTimers();
    const t = lanTyping({ engines, ctx, conversationId: "c1", channel, onVisible: (v) => seen.push(v), ...timers });
    t.received(true);
    t.closed();
    t.input();
    t.closed();
    expect(seen).toEqual([true, false]);
    expect(sent).toEqual([]);
    expect(calls.map((c) => c.op.kind)).toEqual(["received", "closed"]);
    timers.fire(); // the cancelled timer does nothing
    expect(calls).toHaveLength(2);
  });

  it("a refusal from Core changes nothing", () => {
    const { engines } = fakeEngines(() => ({ refused: "too_many" }));
    const { channel, sent } = fakeChannel();
    const seen: boolean[] = [];
    const t = lanTyping({ engines, ctx, conversationId: "c1", channel, onVisible: (v) => seen.push(v) });
    t.input();
    t.received(true);
    expect([sent, seen]).toEqual([[], []]);
  });
});
