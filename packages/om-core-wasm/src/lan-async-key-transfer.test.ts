// SPDX-License-Identifier: MPL-2.0
// Two real devices on the engineering module fetch an AsyncKeyBundle over an in-memory ordered channel (ADR-0312):
// Alice issues, Bob fetches, Alice's sealed reply travels as one object_kind 1 transfer whose id is the request id,
// and only Bob's Core opens it. Skipped when the module is not built. Not a WebRTC or real-LAN test.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createLanAsyncKeyFetcher, createLanAsyncKeyReplySender, decodeLanFrame } from "./lan-async-key-transfer";
import type { LanChannel } from "./lan-driver";
import { SCOPE_WASM, connectPair } from "./test-support-lan-signal";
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
