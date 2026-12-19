// SPDX-License-Identifier: MPL-2.0
// Two real devices on the engineering module fetch an AsyncKeyBundle over an in-memory ordered channel (ADR-0312):
// Alice issues, Bob fetches, Alice's sealed reply travels as one object_kind 1 transfer whose id is the request id,
// and only Bob's Core opens it. Skipped when the module is not built. Not a WebRTC or real-LAN test.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { asConversationId, asOperationId } from "@om/platform-api";
import { describe, expect, it } from "vitest";
import { attachLanAsyncKey, createLanAsyncKeyFetcher, createLanAsyncKeyReplySender, decodeLanFrame } from "./lan-async-key-transfer";
import type { LanAsyncKeyBytes } from "./lan-async-key-transfer";
import type { LanChannel } from "./lan-driver";
import { RELEASE_WASMS, SCOPE_WASM, connectPair, settle } from "./test-support-lan-signal";
import { fromHex } from "./types";

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function rig() {
  const { alice, bob, aConv, bConv } = await connectPair();
  const toAlice: Uint8Array[] = [];
  const toBob: Uint8Array[] = [];
  const chan = (q: Uint8Array[]): LanChannel => ({ send: (m) => { q.push(m); } });
  const aliceChannel = chan(toBob);
  const replies = createLanAsyncKeyReplySender({ core: alice.core, engines: alice.engines, sha256 });
  const fetcher = createLanAsyncKeyFetcher({
    core: bob.core, engines: bob.engines, ctx: bob.ctx, conversationId: bConv, channel: chan(toAlice), sha256,
  });
  const seenByBob: string[] = [];
  const aliceOnFrame = (bytes: Uint8Array): void => {
    const f = decodeLanFrame(alice.core, bytes);
    if (replies.route(f)) return;
    if (f.kind !== "fetch_async_key") return;
    const reply = alice.engines.lanAsyncKey.handleFrame(alice.ctx, aConv, bytes);
    if ("refused" in reply || reply.kind === "ignored") return;
    if (reply.kind === "error") aliceChannel.send(fromHex(reply.frame));
    else replies.sendBundle(aliceChannel, reply);
  };
  const run = (mutate?: (bytes: Uint8Array, kind: string) => Uint8Array | null): void => {
    for (let i = 0; i < 10_000 && (toAlice.length > 0 || toBob.length > 0); i++) {
      const a = toAlice.shift();
      if (a) aliceOnFrame(a);
      let b = toBob.shift();
      if (b) {
        const kind = decodeLanFrame(bob.core, b).kind ?? "";
        seenByBob.push(kind);
        b = mutate ? mutate(b, kind) ?? undefined : b;
        if (b) fetcher.route(decodeLanFrame(bob.core, b));
      }
    }
  };
  const issue = () => {
    const issued = alice.engines.lanAsyncKey.issue(alice.ctx, aConv, Math.floor(Date.now() / 1000) + 600);
    if ("refused" in issued) throw new Error(issued.refused);
    return issued.capability;
  };
  return { fetcher, run, issue, seenByBob, alice, aConv };
}

describe.skipIf(!existsSync(SCOPE_WASM))("LAN async-key fetch over a live channel", () => {
  it("carries the sealed reply as one transfer that only the requester opens, once", async () => {
    const t = await rig();
    const capability = t.issue();
    const results: (string | null)[] = [];
    t.fetcher.fetch(capability, (b) => results.push(b));
    t.run();
    expect(results).toHaveLength(1);
    expect(results[0]).toMatch(/^[0-9a-f]+$/);
    expect(t.seenByBob[0]).toBe("begin");
    expect(t.seenByBob.at(-1)).toBe("end");
    expect(t.seenByBob).not.toContain("receipt");

    // The same capability again is the uniform denial, delivered as an error frame for that request.
    t.fetcher.fetch(capability, (b) => results.push(b));
    t.run();
    expect(results).toEqual([results[0], null]);
  });

  it("refuses a reply whose bytes do not match the declared digest, and an unknown capability", async () => {
    const t = await rig();
    const results: (string | null)[] = [];
    t.fetcher.fetch(t.issue(), (b) => results.push(b));
    let flipped = false;
    t.run((bytes, kind) => {
      if (kind !== "chunk" || flipped) return bytes;
      flipped = true;
      const f = decodeLanFrame(t.alice.core, bytes);
      const data = f.bytes ?? "";
      const last = (parseInt(data.slice(-2), 16) ^ 1).toString(16).padStart(2, "0");
      const encoded = t.alice.core.call({ cmd: "lan_frame_encode", frame: { ...f, bytes: data.slice(0, -2) + last } }) as { frame: string };
      return fromHex(encoded.frame);
    });
    expect(flipped).toBe(true);
    expect(results).toEqual([null]);

    t.fetcher.fetch("11".repeat(32), (b) => results.push(b));
    t.run();
    expect(results).toEqual([null, null]);
  });
});

/** Two in-memory ends of one ordered channel; `pump` delivers until both queues are empty and the awaited work is done. */
function bytePair() {
  const queues: [Uint8Array[], Uint8Array[]] = [[], []];
  const listeners: [((b: Uint8Array) => void) | undefined, ((b: Uint8Array) => void) | undefined] = [undefined, undefined];
  const end = (me: 0 | 1): LanAsyncKeyBytes => ({
    send: (b) => { queues[me === 0 ? 1 : 0].push(b); },
    onMessage: (cb) => { listeners[me] = cb; },
  });
  const pump = async (until: Promise<unknown>): Promise<void> => {
    const state = { settled: false };
    void until.finally(() => { state.settled = true; });
    for (let i = 0; i < 10_000 && !state.settled; i++) {
      for (const me of [0, 1] as const) {
        const b = queues[me].shift();
        if (b) listeners[me]?.(b);
      }
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  return { a: end(0), b: end(1), pump };
}

// Also over both release modules, which carry same-Wi-Fi delivery (ADR-0343).
for (const wasm of [SCOPE_WASM, ...RELEASE_WASMS]) describe.skipIf(!existsSync(wasm))(`LAN key fetch with a grant sent inside the relationship (ADR-0321, ${wasm.pathname.split("/").pop() ?? ""})`, () => {
  it("delivers the grant over the session, uses it once on the LAN channel and keeps the existing session", async () => {
    const { alice, bob, carol, aConv, bConv } = await connectPair(undefined, wasm);
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const granted = await alice.rt.runEngineStep(alice.ctx, () => alice.engines.lanAsyncKey.grant(alice.ctx, aConv, expiresAt));
    expect(granted).toMatchObject({ sent: true });
    await settle(alice, bob);

    // A grant more than 7 days ahead is refused before anything is issued.
    const far = alice.engines.lanAsyncKey.grant(alice.ctx, aConv, expiresAt + 8 * 24 * 3600);
    expect(far).toHaveProperty("refused");

    const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    const pair = bytePair();
    const other: Uint8Array[] = [];
    attachLanAsyncKey({
      core: alice.core, engines: alice.engines, ctx: alice.ctx, conversationId: aConv, channel: pair.a, sha256: sha,
      runStep: (call) => alice.rt.runEngineStep(alice.ctx, call),
    });
    const bobSide = attachLanAsyncKey({
      core: bob.core, engines: bob.engines, ctx: bob.ctx, conversationId: bConv, channel: pair.b, sha256: sha,
      runStep: (call) => bob.rt.runEngineStep(bob.ctx, call), onOtherFrame: (b) => other.push(b),
    });

    // The bundle verifies and opens; Bob already has a session with Alice, so it is kept, not replaced.
    const first = bobSide.startSessionFromHeldGrant();
    await pair.pump(first);
    expect(await first).toEqual({ started: false });

    // The grant was used up: a second fetch has nothing to send.
    const second = bobSide.startSessionFromHeldGrant();
    await pair.pump(second);
    expect(await second).toBeNull();
    expect(other).toEqual([]);

    // The kept session still carries messages both ways.
    await bob.rt.dispatch({ kind: "SendMessage", ctx: bob.ctx, operationId: asOperationId("after-lan"), conversationId: asConversationId(bConv), draft: { text: "still here" } });
    await settle(alice, bob);
    const view = await alice.rt.query({ kind: "GetConversationView", ctx: alice.ctx, conversationId: asConversationId(aConv) });
    expect(JSON.stringify(view)).toContain("still here");

    // A stranger holds no grant for anyone.
    const none = carol.engines.lanAsyncKey.requestHeld(carol.ctx, aConv);
    expect(none).toHaveProperty("refused");
  });

  it("says a fetch is not needed while a session exists or the relationship is unknown", async () => {
    const { alice, bob, carol, aConv, bConv } = await connectPair(undefined, wasm);
    // Both sides of an established chat already have a session, so the grant is not needed to start one.
    expect(bob.engines.lanAsyncKey.needsSession(bob.ctx, bConv)).toEqual({ needsSession: false });
    expect(alice.engines.lanAsyncKey.needsSession(alice.ctx, aConv)).toEqual({ needsSession: false });
    // A conversation id this profile does not know never asks for a fetch.
    expect(carol.engines.lanAsyncKey.needsSession(carol.ctx, aConv)).toEqual({ needsSession: false });
  });

  it("drops a held-grant fetch whose request life ends with no answer", async () => {
    const { alice, bob, aConv, bConv } = await connectPair(undefined, wasm);
    await alice.rt.runEngineStep(alice.ctx, () => alice.engines.lanAsyncKey.grant(alice.ctx, aConv, Math.floor(Date.now() / 1000) + 600));
    await settle(alice, bob);
    const silent: LanAsyncKeyBytes = { send: () => undefined, onMessage: () => undefined };
    const side = attachLanAsyncKey({
      core: bob.core, engines: bob.engines, ctx: bob.ctx, conversationId: bConv, channel: silent,
      sha256: (b) => createHash("sha256").update(b).digest("hex"), runStep: (call) => bob.rt.runEngineStep(bob.ctx, call), requestMs: 5,
    });
    expect(await side.startSessionFromHeldGrant()).toBeNull();
  });
});
