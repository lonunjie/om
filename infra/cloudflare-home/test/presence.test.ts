// SPDX-License-Identifier: AGPL-3.0-or-later
// Feature om.relay.presence.v1 (ADR-0403): what a holder of a deposit capability may learn, and what is kept.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FEATURES, WAKE_SUBPROTOCOL, decodePresenceResponse, decodeWakeEvent, encodePresenceRequest, encodeWakeAuth, wakeLabel, type PresenceState,
} from "@om/home-wire";
import { startHome, type Home } from "./harness";
import { newCaps, rand, relay, type Caps } from "./kit";

let home: Home;
let off: Home;
beforeAll(async () => {
  home = await startHome();
  off = await startHome({ vars: { OM_WAKE: "0" } });
}, 120_000);
afterAll(async () => { await home.dispose(); await off.dispose(); });

async function queue(): Promise<Caps> {
  const c = newCaps();
  expect((await relay.create(home, c)).ok).toBe(true);
  return c;
}

async function ask(cap: Uint8Array, h: Home = home): Promise<{ status: number; presence?: PresenceState }> {
  const r = await h.fetch("/v1/relay/presence", { method: "POST", body: encodePresenceRequest({ cap }) });
  return r.ok ? { status: r.status, presence: decodePresenceResponse(new Uint8Array(await r.arrayBuffer())) } : { status: r.status };
}

/** An authenticated wake socket, as a device with the app on screen holds one. */
async function connect(c: Caps, share: boolean): Promise<{ close(): Promise<void> }> {
  const url = home.url.replace(/^http/, "ws") + "/v1/relay/wake";
  const protocols = [WAKE_SUBPROTOCOL, wakeLabel(c.prefix)];
  const ws = home.transport?.socket(url, protocols) ?? new WebSocket(url, protocols);
  ws.binaryType = "arraybuffer";
  const ready = new Promise<void>((resolve, reject) => {
    ws.addEventListener("message", (e) => { if (typeof e.data !== "string" && decodeWakeEvent(new Uint8Array(e.data as ArrayBuffer)).kind === "ready") resolve(); });
    ws.addEventListener("error", () => { reject(new Error("socket error")); });
  });
  await new Promise<void>((resolve) => { ws.addEventListener("open", () => { resolve(); }); });
  ws.send(encodeWakeAuth({ cap: c.receive, share }));
  await ready;
  return {
    close: async () => {
      const closed = new Promise<void>((resolve) => { ws.addEventListener("close", () => { resolve(); }); });
      ws.close(1000, "bye");
      await closed;
      await new Promise((r) => setTimeout(r, 200));
    },
  };
}

describe("presence (ADR-0403)", () => {
  it("is advertised only with the wake channel", async () => {
    const features = async (h: Home) => (await (await h.fetch("/.well-known/om-provider-capabilities")).json() as { features: string[] }).features;
    expect(await features(home)).toContain(FEATURES.relayPresence);
    expect(await features(off)).not.toContain(FEATURES.relayPresence);
    expect((await ask(rand(48), off)).status).toBe(404);
  });

  it("says nothing unless the owner shares, then online, then when", async () => {
    const c = await queue();
    const quiet = await connect(c, false);
    expect((await ask(c.deposit)).presence).toEqual({ state: "none" });
    await quiet.close();
    expect((await ask(c.deposit)).presence).toEqual({ state: "none" });

    const open = await connect(c, true);
    expect((await ask(c.deposit)).presence).toEqual({ state: "online" });
    await open.close();
    const after = (await ask(c.deposit)).presence;
    expect(after?.state).toBe("seen");
    const at = after?.state === "seen" ? after.at : 0;
    expect(at % 300).toBe(0);
    expect(Math.abs(Date.now() / 1000 - at)).toBeLessThan(600);
  });

  it("forgets the time as soon as the owner connects without sharing", async () => {
    const c = await queue();
    await (await connect(c, true)).close();
    expect((await ask(c.deposit)).presence?.state).toBe("seen");
    await (await connect(c, false)).close();
    expect((await ask(c.deposit)).presence).toEqual({ state: "none" });
  });

  it("answers a capability that is not a deposit capability of the queue like an owner who does not share", async () => {
    const c = await queue();
    const open = await connect(c, true);
    for (const cap of [c.receive, newCaps().deposit, rand(48)]) expect((await ask(cap)).presence).toEqual({ state: "none" });
    await open.close();
  });
});
