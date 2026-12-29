// SPDX-License-Identifier: MPL-2.0
import type { NetCall, NetResult } from "@om/core-wasm";
import { describe, expect, it } from "vitest";
import { BotRunner, type BotDeps, type BotProvider, type Saved } from "./runner";

const frame = (n: "1" | "2") => ({ device: `d${n}`, wrapper: `0${n}`, entry: { relayUri: "https://home.example/", capability: `c${n}` } });

/** A Core that hears one message in every frame but "bad" (refused) and "big" (needs its blobs first). */
const core: BotDeps["core"] = {
  call(command) {
    const { op, state } = command as { op: { kind: string; wrapper?: string; blobs?: string[] }; state: string | null };
    const next = `${state ?? ""}+`;
    switch (op.kind) {
      case "about": return { state: next, serviceId: "s", endpointId: "e", endpointKey: "k", groups: [], mailboxes: [{ mailbox: "m", relayUri: "https://home.example/" }] };
      case "large_ref": return { state: next, pieces: [{ locations: ["l"], readCap: "r", digest: "d", length: 1 }] };
      case "receive":
        if (op.wrapper === "bad") return { refused: "frame_invalid" };
        if (op.wrapper === "big" && !op.blobs) return { refused: "large_frame_fetch" };
        return { state: next, heard: [{ kind: "message", conversationId: "g", id: op.wrapper, account: "a", text: "hi", atMs: 1 }], out: op.wrapper === "01" ? [frame("1")] : [] };
      case "send": return { state: next, id: "i", out: [frame("2")] };
      case "card": return { state: next, blobId: "bb", key: "kk", digest: "dd", size: 1, ciphertext: "00ff" };
      case "card_link": return { state: next, link: "om:bot/x" };
      default: return { state: next };
    }
  },
};

function harness(items: string[], answer: (call: NetCall) => NetResult) {
  const calls: string[] = [];
  const saves: Saved[] = [];
  const provider: BotProvider = {
    prepareRoomRoute: () => ({ mailbox: "m", relayUri: "https://home.example/", requestId: "q", ttlSeconds: 1 }),
    mintRoomRoute: () => Promise.resolve(undefined),
    drain: (_m, after) => Promise.resolve({ items: items.map((bytes, i) => ({ seq: i + 1, bytes })).filter((x) => x.seq > after), complete: true }),
    perform: (call) => {
      calls.push(call.call === "ack" ? `ack ${String(call.seq)}` : call.call);
      return Promise.resolve(answer(call));
    },
  };
  const bot = BotRunner.open({ core, provider, save: (s) => { saves.push(structuredClone(s)); calls.push("save"); return Promise.resolve(); } }, { bot: "", cursors: {}, queued: [], offers: [] });
  return { bot, calls, saves };
}

describe("om-bot runner", () => {
  it("saves what it heard before it acknowledges, and passes a refused frame by", async () => {
    const h = harness(["01", "bad"], () => ({ result: "ok" }));
    const heard = await h.bot.poll();
    expect(heard.map((x) => x.kind)).toEqual(["message"]);
    expect(h.calls.slice(0, 4)).toEqual(["save", "ack 1", "save", "ack 2"]);
    expect(h.bot.saved.cursors).toEqual({ m: 2 });
    expect(h.calls).toContain("deposit");
    expect(h.bot.saved.queued).toEqual([]);
  });

  it("keeps a large frame whose blob cannot be fetched, and what follows it", async () => {
    let up = false;
    const h = harness(["big", "01"], (call) => (call.call === "get_blob" ? (up ? { result: "bytes", bytes: "00" } : { result: "err", error: { kind: "unavailable" } }) : { result: "ok" }));
    expect(await h.bot.poll()).toEqual([]);
    expect(h.bot.saved.cursors).toEqual({});
    up = true;
    expect((await h.bot.poll()).length).toBe(2);
    expect(h.bot.saved.cursors).toEqual({ m: 2 });
  });

  it("puts the card in the file store before it gives out the link", async () => {
    let result: NetResult = { result: "bytes", bytes: "a0" };
    const h = harness([], () => result);
    h.bot.saved.offers.push({ mailbox: "m", relayUri: "https://home.example/", capability: "c", id: "i", expiresAt: 4_000_000_000 });
    expect(await h.bot.card("Weather bot")).toBe("om:bot/x");
    expect(h.calls).toContain("put_blob");
    result = { result: "err", error: { kind: "unavailable" } };
    await expect(h.bot.card("Weather bot")).rejects.toThrow("card_not_stored_unavailable");
  });

  it("keeps a frame the Home cannot take now and drops one it refuses", async () => {
    let result: NetResult = { result: "err", error: { kind: "unavailable" } };
    const h = harness([], () => result);
    await h.bot.send("g", "hello");
    expect(h.bot.saved.queued).toEqual([frame("2")]);
    result = { result: "err", error: { kind: "rejected", reason: "revoked" } };
    await h.bot.flush();
    expect(h.bot.saved.queued).toEqual([]);
  });
});
