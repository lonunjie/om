import { describe, expect, it, vi } from "vitest";
import { createHostBridge, hostBridge, type HostPort } from "./bridge";

function fakePort() {
  const sent: { v: number; id: number; op: string; args: Record<string, unknown> }[] = [];
  let listener: (e: { data: unknown }) => void = () => undefined;
  const port: HostPort = { postMessage: (m) => { sent.push(JSON.parse(m) as (typeof sent)[number]); }, addEventListener: (_t, l) => { listener = l; } };
  return { port, sent, say: (m: unknown) => { listener({ data: typeof m === "string" ? m : JSON.stringify(m) }); } };
}

describe("Android host bridge (ADR-0364)", () => {
  it("is absent in a browser", () => {
    expect(hostBridge({})).toBeUndefined();
    expect(hostBridge({ omHost: {} })).toBeUndefined();
  });
  it("greets the host and matches each answer to its request", async () => {
    const h = fakePort();
    const b = createHostBridge(h.port);
    expect(h.sent[0]).toMatchObject({ v: 1, op: "hello" });
    const a = b.request("one", { x: 1 });
    const c = b.request("two");
    h.say({ v: 1, id: h.sent[2]?.id, ok: false, error: "busy" });
    h.say({ v: 1, id: h.sent[1]?.id, ok: true, result: { y: 2 } });
    await expect(a).resolves.toEqual({ y: 2 });
    await expect(c).rejects.toThrow("busy");
  });
  it("ignores other versions and junk, and delivers events until the listener leaves", () => {
    const h = fakePort();
    const b = createHostBridge(h.port);
    const seen = vi.fn();
    const stop = b.on("share", seen);
    h.say("not json");
    h.say({ v: 2, event: "share" });
    h.say({ v: 1, event: "share" });
    stop();
    h.say({ v: 1, event: "share" });
    expect(seen).toHaveBeenCalledTimes(1);
  });
});
