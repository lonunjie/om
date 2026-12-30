import { describe, expect, it } from "vitest";
import type { HostBridge } from "./bridge";
import { SAVE_CHUNK_BYTES, hostSaver } from "./save";

function fakeHost(failOn?: { op: string; code: string }) {
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const bridge: HostBridge = {
    request: (op, args = {}) => {
      calls.push({ op, args: { ...args } });
      return op === failOn?.op ? Promise.reject(new Error(failOn.code)) : Promise.resolve({});
    },
    on: () => () => undefined,
  };
  return { bridge, calls };
}
const ops = (calls: readonly { op: string }[]) => calls.map((c) => c.op);

describe("saving through the Android host (ADR-0364)", () => {
  it("sends the bytes in pieces that decode to the file", async () => {
    const h = fakeHost();
    const bytes = new Uint8Array(SAVE_CHUNK_BYTES + 5).map((_, i) => i % 251);
    await expect(hostSaver(h.bridge)({ name: "a.bin", bytes })).resolves.toBe("saved");
    expect(ops(h.calls)).toEqual(["save.begin", "save.chunk", "save.chunk", "save.end"]);
    const back = h.calls.slice(1, 3).map((c) => atob(c.args.data as string)).join("");
    expect(Uint8Array.from(back, (ch) => ch.charCodeAt(0))).toEqual(bytes);
  });
  it("writes a file held in pieces one after the other", async () => {
    const h = fakeHost();
    await expect(hostSaver(h.bridge)({ name: "a.bin", bytes: [new Uint8Array(3), new Uint8Array(2)] })).resolves.toBe("saved");
    expect(ops(h.calls)).toEqual(["save.begin", "save.chunk", "save.chunk", "save.end"]);
  });

  it("reports cancel without writing, and drops a save that fails", async () => {
    const cancelled = fakeHost({ op: "save.begin", code: "cancelled" });
    await expect(hostSaver(cancelled.bridge)({ name: "a", bytes: new Uint8Array(1) })).resolves.toBe("cancelled");
    expect(ops(cancelled.calls)).toEqual(["save.begin"]);
    const broken = fakeHost({ op: "save.chunk", code: "failed" });
    await expect(hostSaver(broken.bridge)({ name: "a", bytes: new Uint8Array(1) })).resolves.toBe("failed");
    expect(ops(broken.calls)).toEqual(["save.begin", "save.chunk", "save.abort"]);
  });
});
