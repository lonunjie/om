// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from "vitest";
import { parseGroupCallKeys } from "./group-call-keys";

const conv = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);
const call = Uint8Array.from({ length: 16 }, (_, i) => i);
const dev = Uint8Array.from({ length: 16 }, () => 0x5c);
const kid = Uint8Array.of(0, 0, 0, 1, 2, 3, 4, 5);
const base = (b: number) => new Uint8Array(32).fill(b);
const cat = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

describe("parseGroupCallKeys", () => {
  it("reads send, receive and forget records in order, copying each key", () => {
    const bytes = cat([1, 16], conv, call, kid, base(7), [2, 16], conv, call, dev, kid, base(9), [3, 16], conv, call, dev);
    const keys = parseGroupCallKeys(bytes);
    expect(keys.map((k) => k.kind)).toEqual(["send", "receive", "forget"]);
    const [send, receive, forget] = keys;
    expect(send).toMatchObject({ conversationId: "a0a1a2a3a4a5a6a7a8a9aaabacadaeaf", callId: "000102030405060708090a0b0c0d0e0f", kid: 0x0102030405n });
    expect(receive).toMatchObject({ sender: "5c".repeat(16), kid: 0x0102030405n });
    expect(forget).toMatchObject({ sender: "5c".repeat(16) });
    bytes.fill(0); // the caller wipes the shared copy; the parsed keys are their own
    expect(send?.kind === "send" && send.base.every((b) => b === 7)).toBe(true);
    expect(receive?.kind === "receive" && receive.base.every((b) => b === 9)).toBe(true);
  });

  it("reads an opened session description (ADR-0300)", () => {
    const sdp = new TextEncoder().encode("v=0\r\n");
    const [d] = parseGroupCallKeys(cat([4, 16], conv, call, dev, [2, 0, sdp.length], sdp));
    expect(d).toMatchObject({ kind: "description", sender: "5c".repeat(16), descriptionKind: "answer", description: "v=0\r\n" });
  });

  it("reads a forwarding grant (ADR-0305) with its own copy of the capability", () => {
    const home = new TextEncoder().encode("https://home.example");
    const room = new Uint8Array(16).fill(7);
    const seat0 = Uint8Array.from({ length: 16 }, () => 0x11);
    const bytes = cat([5, 16], conv, call, dev, [0, home.length], home, room, base(3), [1, 2], [0], seat0, [1], [1], dev, [2]);
    const [f] = parseGroupCallKeys(bytes);
    expect(f).toMatchObject({
      kind: "forward",
      sender: "5c".repeat(16),
      home: "https://home.example",
      roomId: "07".repeat(16),
      index: 1,
      roster: [
        { index: 0, device: "11".repeat(16), join: 1 },
        { index: 1, device: "5c".repeat(16), join: 2 },
      ],
    });
    bytes.fill(0);
    expect(f?.kind === "forward" && f.capability.every((b) => b === 3)).toBe(true);
  });

  it("refuses a truncated or unknown record", () => {
    expect(() => parseGroupCallKeys(cat([1, 16], conv, call, kid))).toThrow();
    expect(() => parseGroupCallKeys(cat([6, 16], conv, call))).toThrow();
    expect(() => parseGroupCallKeys(cat([5, 16], conv, call, dev, [0, 20]))).toThrow();
    expect(() => parseGroupCallKeys(cat([4, 16], conv, call, dev, [9, 0, 1], [0x61]))).toThrow();
    expect(parseGroupCallKeys(new Uint8Array(0))).toEqual([]);
  });
});
