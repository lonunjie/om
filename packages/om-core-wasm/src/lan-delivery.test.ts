// SPDX-License-Identifier: MPL-2.0
// Two real devices on the engineering module (ADR-0336): a 1:1 message waiting in Alice's outbox crosses an in-memory
// ordered channel as one `object_kind` 1 transfer of its sealed envelope, Bob's Core opens it on the ordinary receive path
// before the Home has it, and the Home copy that follows is taken once. Frames of other transfers pass through untouched.
// Runs over the engineering module and over both release modules, which carry same-Wi-Fi delivery (ADR-0343); each is
// skipped when it is not built. Not a WebRTC, real-LAN or two-device test.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { asConversationId, asOperationId } from "@om/platform-api";
import type { ConversationTimelineItem } from "@om/platform-api";
import { describe, expect, it } from "vitest";
import { decodeLanFrame } from "./lan-async-key-transfer";
import { attachLanDelivery, type LanDeliveryBytes } from "./lan-delivery";
import { RELEASE_WASMS, SCOPE_WASM, connectPair, settle, type Party } from "./test-support-lan-signal";
import { fromHex, toHex } from "./types";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const op = asOperationId;

async function timeline(p: Party, conv: string): Promise<string[]> {
  const v = await p.rt.query({ kind: "GetConversationView", ctx: p.ctx, conversationId: asConversationId(conv) });
  return v.timeline.map((t: ConversationTimelineItem) => `${t.direction === "outgoing" ? "out" : "in"}:${t.text}`);
}

function bytePair() {
  const queues: [Uint8Array[], Uint8Array[]] = [[], []];
  const listeners: [((b: Uint8Array) => void) | undefined, ((b: Uint8Array) => void) | undefined] = [undefined, undefined];
  const end = (me: 0 | 1): LanDeliveryBytes => ({
    send: (b) => { queues[me === 0 ? 1 : 0].push(b); },
    onMessage: (cb) => { listeners[me] = cb; },
  });
  const wire: Uint8Array[] = [];
  const run = (): void => {
    for (let i = 0; i < 10_000 && (queues[0].length > 0 || queues[1].length > 0); i++) {
      for (const me of [0, 1] as const) {
        const b = queues[me].shift();
        if (b) { wire.push(b); listeners[me]?.(b); }
      }
    }
  };
  return { a: end(0), b: end(1), run, wire };
}

async function rig(wasm: URL) {
  const { alice, bob, aConv, bConv } = await connectPair(undefined, wasm);
  // A first message over the Home starts the session, as it would before two people meet on the same Wi-Fi.
  await alice.rt.dispatch({ kind: "SendMessage", ctx: alice.ctx, operationId: op("m0"), conversationId: asConversationId(aConv), draft: { text: "over the home" } });
  await settle(alice, bob);
  const pipe = bytePair();
  const othersA: Uint8Array[] = [];
  const othersB: Uint8Array[] = [];
  const runStep = (p: Party) => <T>(call: () => T): Promise<T> => p.rt.runEngineStep(p.ctx, call);
  const da = attachLanDelivery({ core: alice.core, engines: alice.engines, ctx: alice.ctx, conversationId: aConv, channel: pipe.a, sha256, runStep: runStep(alice), onOtherFrame: (b) => othersA.push(b) });
  const db = attachLanDelivery({ core: bob.core, engines: bob.engines, ctx: bob.ctx, conversationId: bConv, channel: pipe.b, sha256, runStep: runStep(bob), onOtherFrame: (b) => othersB.push(b) });
  const deliver = async (): Promise<void> => { pipe.run(); await alice.rt.idle(); await bob.rt.idle(); };
  return { alice, bob, aConv, bConv, pipe, da, db, othersA, othersB, deliver };
}

for (const wasm of [SCOPE_WASM, ...RELEASE_WASMS]) describe.skipIf(!existsSync(wasm))(`1:1 messages over a live same-Wi-Fi channel (${wasm.pathname.split("/").pop() ?? ""})`, () => {
  it("delivers a waiting message's sealed envelope before the Home has it, and takes the Home copy once", async () => {
    const t = await rig(wasm);
    expect(await timeline(t.bob, t.bConv)).toEqual(["in:over the home"]);
    // Alice writes while her Home is out of reach: the deposit waits in her outbox (nothing is flushed).
    await t.alice.rt.dispatch({ kind: "SendMessage", ctx: t.alice.ctx, operationId: op("m1"), conversationId: asConversationId(t.aConv), draft: { text: "same wifi" } });

    // With the choice off on either side nothing crosses.
    t.da.push();
    await t.deliver();
    expect(t.pipe.wire).toHaveLength(0);
    expect(t.alice.engines.lanDelivery.outbound(t.alice.ctx, t.aConv)).toEqual({ envelopes: [] });

    t.alice.engines.lanNearby.set(t.alice.ctx, t.aConv, true);
    const waiting = t.alice.engines.lanDelivery.outbound(t.alice.ctx, t.aConv);
    if ("refused" in waiting) throw new Error(waiting.refused);
    expect(waiting.envelopes).toHaveLength(1);
    // Bob's choice is still off: his Core declines it, and nothing reaches his timeline.
    t.da.push();
    await t.deliver();
    expect(t.db.received).toBe(1);
    expect(await timeline(t.bob, t.bConv)).toEqual(["in:over the home"]);

    // Bob turns it on; Alice's next channel offers the message again and Bob reads it before any Home poll.
    t.bob.engines.lanNearby.set(t.bob.ctx, t.bConv, true);
    const fresh = bytePair();
    const da2 = attachLanDelivery({ core: t.alice.core, engines: t.alice.engines, ctx: t.alice.ctx, conversationId: t.aConv, channel: fresh.a, sha256, runStep: (c) => t.alice.rt.runEngineStep(t.alice.ctx, c) });
    attachLanDelivery({ core: t.bob.core, engines: t.bob.engines, ctx: t.bob.ctx, conversationId: t.bConv, channel: fresh.b, sha256, runStep: (c) => t.bob.rt.runEngineStep(t.bob.ctx, c) });
    da2.push();
    da2.push(); // a second push on the same channel offers nothing new
    fresh.run();
    await t.alice.rt.idle();
    await t.bob.rt.idle();
    expect(await timeline(t.bob, t.bConv)).toEqual(["in:over the home", "in:same wifi"]);
    const kinds = fresh.wire.map((b) => decodeLanFrame(t.bob.core, b));
    expect(kinds.filter((f) => f.kind === "begin")).toHaveLength(1);
    expect(kinds.find((f) => f.kind === "begin")?.objectKind).toBe(1);
    // The channel carried the sealed envelope only, never the text.
    const needle = Buffer.from("same wifi").toString("hex");
    for (const b of fresh.wire) expect(toHex(b)).not.toContain(needle);
    // The Home deposit still goes; the copy it carries is the same wrapper and shows once.
    await settle(t.alice, t.bob);
    expect(await timeline(t.bob, t.bConv)).toEqual(["in:over the home", "in:same wifi"]);
    expect(t.alice.engines.lanDelivery.outbound(t.alice.ctx, t.aConv)).toEqual({ envelopes: [] });
  });

  it("passes frames of other transfers on and refuses a tampered envelope", async () => {
    const t = await rig(wasm);
    t.alice.engines.lanNearby.set(t.alice.ctx, t.aConv, true);
    t.bob.engines.lanNearby.set(t.bob.ctx, t.bConv, true);
    // A blob transfer frame and a typing frame are not message transfers: they go on to the host's other drivers.
    const enc = (frame: object): Uint8Array => fromHex((t.alice.core.call({ cmd: "lan_frame_encode", frame }) as { frame: string }).frame);
    t.pipe.a.send(enc({ kind: "begin", transferId: "07".repeat(16), objectKind: 8, totalBytes: 10, sha256: "00".repeat(32) }));
    t.pipe.a.send(fromHex("a3000101091001"));
    t.pipe.run();
    expect(t.othersB).toHaveLength(2);

    // A message whose bytes no longer match the declared digest is dropped before Core sees it.
    await t.alice.rt.dispatch({ kind: "SendMessage", ctx: t.alice.ctx, operationId: op("m2"), conversationId: asConversationId(t.aConv), draft: { text: "tampered" } });
    const bad = bytePair();
    const tamper: LanDeliveryBytes = {
      send: (b) => {
        const f = decodeLanFrame(t.alice.core, b);
        if (f.kind !== "chunk" || f.bytes === undefined) { bad.a.send(b); return; }
        const last = (parseInt(f.bytes.slice(-2), 16) ^ 1).toString(16).padStart(2, "0");
        bad.a.send(enc({ ...f, bytes: f.bytes.slice(0, -2) + last }));
      },
      onMessage: (cb) => { bad.a.onMessage(cb); },
    };
    const da = attachLanDelivery({ core: t.alice.core, engines: t.alice.engines, ctx: t.alice.ctx, conversationId: t.aConv, channel: tamper, sha256, runStep: (c) => t.alice.rt.runEngineStep(t.alice.ctx, c) });
    const db = attachLanDelivery({ core: t.bob.core, engines: t.bob.engines, ctx: t.bob.ctx, conversationId: t.bConv, channel: bad.b, sha256, runStep: (c) => t.bob.rt.runEngineStep(t.bob.ctx, c) });
    da.push();
    bad.run();
    await t.bob.rt.idle();
    expect(db.received).toBe(0);
    expect(await timeline(t.bob, t.bConv)).toEqual(["in:over the home"]);
    // Junk handed straight to Core is not taken.
    expect(t.bob.engines.lanDelivery.inbound(t.bob.ctx, t.bConv, Uint8Array.of(1, 2, 3))).toMatchObject({ taken: false });
  });
});
