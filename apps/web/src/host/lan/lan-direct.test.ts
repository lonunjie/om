// SPDX-License-Identifier: MPL-2.0
// Files over an open same-Wi-Fi channel (ADR-0339) on two real Cores of the engineering module and of each release module (ADR-0343): each person offers a file
// straight from their device, both fetch at the same time over the one ordered channel, each receiver commits the ciphertext
// before its receipt goes, and each sender's Core confirms only from that receipt. The channel stays open for everything else,
// including typing hints (ADR-0339 amendment), which cross it only with both typing switches and both same-Wi-Fi choices on.
// Skipped when the module is not built. Not a WebRTC, real-Wi-Fi or two-device test.
import { existsSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { asConversationId, asOperationId } from "@om/platform-api";
import type { ConversationTimelineItem, MessageId, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { describe, expect, it } from "vitest";
import type { DirectCiphertextCache } from "../../../../../packages/om-core-wasm/src/direct-driver";
import { RELEASE_WASMS, SCOPE_WASM, connectPair, settle, type Party } from "../../../../../packages/om-core-wasm/src/test-support-lan-signal";
import { createIndexedDbCiphertextCache, createLanDirectTransport, type LanDirectTransport } from "./lan-direct";
import type { LocalLinkBytes } from "./local-link";
import { bindLanTyping, createTypingService } from "./typing";

const op = asOperationId;
const bytesOf = (n: number, seed: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);

/** Two ends of an ordered channel; frames cross on later turns, never sharing memory. */
function linkPair() {
  type End = LocalLinkBytes & { closed: boolean };
  const msg: [((b: Uint8Array) => void) | undefined, ((b: Uint8Array) => void) | undefined] = [undefined, undefined];
  const closers: [(() => void)[], (() => void)[]] = [[], []];
  let open = true;
  let frames = 0;
  const end = (me: 0 | 1): End => ({
    closed: false,
    send: (b) => { if (!open) return; frames++; const copy = b.slice(); setTimeout(() => { if (open) msg[me === 0 ? 1 : 0]?.(copy); }, 0); },
    canSend: () => open,
    onDrain: () => {},
    onMessage: (cb) => { msg[me] = cb; },
    onClose: (cb) => { closers[me].push(cb); },
    close: () => { if (!open) return; open = false; for (const c of [...closers[0], ...closers[1]]) c(); },
  });
  return { a: end(0), b: end(1), isOpen: () => open, frames: () => frames };
}

interface Cache extends DirectCiphertextCache { readonly stored: Uint8Array[] }
function memCache(): Cache {
  const stored: Uint8Array[] = [];
  const byKey = new Map<string, Uint8Array>();
  return {
    stored,
    put: (p, m, i, ct) => { stored.push(ct.slice()); byKey.set(`${p}/${m}/${String(i)}`, ct.slice()); return Promise.resolve(); },
    get: (p, m, i) => Promise.resolve(byKey.get(`${p}/${m}/${String(i)}`)?.slice() ?? null),
  };
}

async function rig(wasm: URL) {
  const transports = new Map<ProfileId, LanDirectTransport>();
  const caches = new Map<ProfileId, Cache>();
  const t = await connectPair((id) => {
    const transport = createLanDirectTransport();
    const cache = memCache();
    transports.set(id, transport);
    caches.set(id, cache);
    return { directDriver: { transport, cache, retryMs: 0, tickMs: 5, idleMs: 500, maxAttempts: 2 } };
  }, wasm);
  t.provider.setBlobLimits({ maxBlobBytes: 1024 }); // larger files are offered straight from the device, not stored
  await Promise.all([t.alice.rt.attachments.refreshLimits(), t.bob.rt.attachments.refreshLimits()]);
  await t.alice.rt.dispatch({ kind: "SendMessage", ctx: t.alice.ctx, operationId: op("m0"), conversationId: asConversationId(t.aConv), draft: { text: "over the home" } });
  await settle(t.alice, t.bob);
  const pipe = linkPair();
  const holds = (p: Party, conv: string) => async (messageId: string): Promise<boolean> =>
    (await p.rt.query({ kind: "GetConversationView", ctx: p.ctx, conversationId: asConversationId(conv) })).timeline.some((x) => x.messageId === messageId);
  const on = (p: Party, conv: string) => (): boolean => { const s = p.engines.lanNearby.state(p.ctx, conv); return !("refused" in s) && s.enabled; };
  const tA = transports.get(t.alice.id);
  const tB = transports.get(t.bob.id);
  if (tA === undefined || tB === undefined) throw new Error("no transport");
  tA.attach(t.alice.ctx, t.aConv, pipe.a, { core: t.alice.core, enabled: on(t.alice, t.aConv), holds: holds(t.alice, t.aConv) });
  tB.attach(t.bob.ctx, t.bConv, pipe.b, { core: t.bob.core, enabled: on(t.bob, t.bConv), holds: holds(t.bob, t.bConv) });
  return { ...t, pipe, tA, tB, cacheOf: (p: Party) => caches.get(p.id) as Cache };
}

async function offer(p: Party, conv: string, file: Uint8Array, name: string, other: Party): Promise<{ mine: MessageId; theirs: MessageId }> {
  const prep = await p.rt.attachments.prepareDirect?.(p.ctx, file, { mediaType: "application/octet-stream", filename: name });
  if (prep?.ok !== true) throw new Error(JSON.stringify(prep));
  await p.rt.dispatch({ kind: "SendAttachmentsDirect", ctx: p.ctx, operationId: op(`d-${name}`), conversationId: asConversationId(conv), draft: { text: name }, attachments: [{ blobId: prep.blobId }] });
  await settle(p, other);
  const last = async (q: Party): Promise<ConversationTimelineItem> => {
    const c = q === p ? conv : (await q.rt.query({ kind: "GetConversationList", ctx: q.ctx }))[0]?.id ?? "";
    const item = (await q.rt.query({ kind: "GetConversationView", ctx: q.ctx, conversationId: asConversationId(c) })).timeline.at(-1);
    if (item === undefined) throw new Error("no message");
    return item;
  };
  return { mine: (await last(p)).messageId, theirs: (await last(other)).messageId };
}

async function offerState(p: Party, messageId: string): Promise<string | undefined> {
  return (await p.rt.query({ kind: "GetDirectOffers", ctx: p.ctx })).find((o) => o.messageId === messageId)?.state;
}

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 400; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error("timed out");
}

const ctxOf = (p: Party): ProfileExecutionContext => p.ctx;

// Also over both release modules, which carry same-Wi-Fi delivery (ADR-0343).
for (const wasm of [SCOPE_WASM, ...RELEASE_WASMS]) describe.skipIf(!existsSync(wasm))(`files over a live same-Wi-Fi channel (${wasm.pathname.split("/").pop() ?? ""})`, () => {
  it("moves a file each way at once over one channel, commits before the receipt and confirms only from it", async () => {
    const t = await rig(wasm);
    t.alice.engines.lanNearby.set(t.alice.ctx, t.aConv, true);
    t.bob.engines.lanNearby.set(t.bob.ctx, t.bConv, true);
    const fromAlice = bytesOf(40_000, 3); // three 16 KiB chunks
    const fromBob = bytesOf(20_000, 9);
    const a = await offer(t.alice, t.aConv, fromAlice, "alice.bin", t.bob);
    const b = await offer(t.bob, t.bConv, fromBob, "bob.bin", t.alice);
    expect(await offerState(t.alice, a.mine)).toBe("waiting_for_recipient");

    // The person taps the file: with no stored location, the runtime fetches it over the open channel.
    const [gotB, gotA] = await Promise.all([
      t.bob.rt.attachments.open(ctxOf(t.bob), a.theirs, 0),
      t.alice.rt.attachments.open(ctxOf(t.alice), b.theirs, 0),
    ]);
    if (!gotB.ok || !gotA.ok) throw new Error(JSON.stringify([gotB, gotA]));
    expect(gotB.bytes).toEqual(fromAlice);
    expect(gotB.filename).toBe("alice.bin");
    expect(gotA.bytes).toEqual(fromBob);
    // Each receiver wrote the sealed object, never the file, before its receipt went.
    expect(t.cacheOf(t.bob).stored).toHaveLength(1);
    expect(t.cacheOf(t.bob).stored[0]).not.toEqual(fromAlice);
    expect(t.cacheOf(t.bob).stored[0]?.length).toBeGreaterThan(fromAlice.length);
    // Each sender's Core confirms from the receipt alone.
    await until(async () => (await offerState(t.alice, a.mine)) === "delivered_locally" && (await offerState(t.bob, b.mine)) === "delivered_locally");
    // Ending each side never closed the channel, which also carries messages and the key fetch.
    expect(t.pipe.isOpen()).toBe(true);
    expect(t.tA.linked(t.alice.id)).toEqual([t.aConv]);

    // Opening it again reads Bob's committed copy: nothing crosses the channel, and a copy changed on disk is refused.
    const sent = t.pipe.frames();
    const again = await t.bob.rt.attachments.open(ctxOf(t.bob), a.theirs, 0);
    expect(again.ok && again.bytes).toEqual(fromAlice);
    expect(t.pipe.frames()).toBe(sent);
    const held = t.cacheOf(t.bob).stored[0];
    if (held === undefined) throw new Error("nothing held");
    held[0] = (held[0] ?? 0) ^ 1;
    await t.cacheOf(t.bob).put(t.bob.id, a.theirs, 0, held);
    expect((await t.bob.rt.attachments.open(ctxOf(t.bob), a.theirs, 0)).ok).toBe(false);
  });

  it("moves nothing while the choice is off or after the channel closes", async () => {
    const t = await rig(wasm);
    t.alice.engines.lanNearby.set(t.alice.ctx, t.aConv, true);
    const a = await offer(t.alice, t.aConv, bytesOf(20_000, 4), "off.bin", t.bob);
    // Bob's choice is off: his side finds no channel, and nothing crosses.
    const before = t.pipe.frames();
    const off = await t.bob.rt.attachments.open(ctxOf(t.bob), a.theirs, 0);
    expect(off).toEqual({ ok: false, refusal: { error: "unavailable" } });
    expect(t.pipe.frames()).toBe(before);
    expect(t.cacheOf(t.bob).stored).toHaveLength(0);

    // Bob turns it on but Alice turns hers off: a request reaches her and her side answers nothing.
    t.bob.engines.lanNearby.set(t.bob.ctx, t.bConv, true);
    t.alice.engines.lanNearby.set(t.alice.ctx, t.aConv, false);
    const silent = await t.bob.rt.attachments.open(ctxOf(t.bob), a.theirs, 0);
    expect(silent.ok).toBe(false);
    expect(await offerState(t.alice, a.mine)).toBe("waiting_for_recipient");

    // A closed channel is forgotten: no fetch side is handed out for it.
    t.pipe.a.close();
    expect(t.tB.linked(t.bob.id)).toEqual([]);
    expect(await t.tB.connect(t.bob.ctx, { messageId: a.theirs, index: 0 })).toBeNull();
  }, 60_000);

  it("carries typing hints on the same channel only with the switches and the same-Wi-Fi choice on", async () => {
    const t = await rig(wasm);
    // The host as the engineering entry builds it: the switch change is made durable through the runtime's commit path.
    const typingOf = (p: Party) => createTypingService({ ctx: p.ctx, engines: p.engines, persist: (commit) => p.rt.runEngineStep(p.ctx, () => ({ step: { commit } })).then(() => undefined) });
    const a = typingOf(t.alice);
    const b = typingOf(t.bob);
    const on = (p: Party, conv: string) => (): boolean => { const s = p.engines.lanNearby.state(p.ctx, conv); return !("refused" in s) && s.enabled; };
    // A second channel pair stands in for the same open channel's typing frames; the transport decodes and routes them.
    const pipe = linkPair();
    const tA = createLanDirectTransport();
    const tB = createLanDirectTransport();
    const holds = (): Promise<boolean> => Promise.resolve(false);
    tA.attach(t.alice.ctx, t.aConv, pipe.a, { core: t.alice.core, enabled: on(t.alice, t.aConv), holds, onTyping: bindLanTyping(a, t.aConv, pipe.a, on(t.alice, t.aConv)) });
    tB.attach(t.bob.ctx, t.bConv, pipe.b, { core: t.bob.core, enabled: on(t.bob, t.bConv), holds, onTyping: bindLanTyping(b, t.bConv, pipe.b, on(t.bob, t.bConv)) });
    const seen: boolean[] = [];
    b.watch(t.bConv, (v) => seen.push(v));
    const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 10));

    // Typing switches on (Alice lets Bob see, Bob shows), kept through the runtime's commit; nothing typed yet.
    expect(await a.set({ send: true, show: false })).toEqual({ prefs: { send: true, show: false } });
    expect(await b.set({ send: false, show: true })).toEqual({ prefs: { send: false, show: true } });
    expect(await a.prefs()).toEqual({ send: true, show: false });
    expect(seen).toEqual([false]);

    // Both same-Wi-Fi choices on: a start shows for Bob and the stop clears it.
    t.alice.engines.lanNearby.set(t.alice.ctx, t.aConv, true);
    t.bob.engines.lanNearby.set(t.bob.ctx, t.bConv, true);
    a.input(t.aConv);
    await tick();
    expect(pipe.frames()).toBe(1);
    expect(seen.at(-1)).toBe(true);
    a.done(t.aConv);
    await tick();
    expect(pipe.frames()).toBe(2);
    expect(seen.at(-1)).toBe(false);

    // Bob turns his choice off on a channel that stays open: Alice's next start arrives and is not shown.
    t.bob.engines.lanNearby.set(t.bob.ctx, t.bConv, false);
    await new Promise((r) => setTimeout(r, 4_100)); // past Core's four-second start gap
    a.input(t.aConv);
    await tick();
    expect(pipe.frames()).toBe(3);
    expect(seen.at(-1)).toBe(false);

    // Alice turns hers off: neither the stop nor more typing leaves her device, though the channel is open.
    t.alice.engines.lanNearby.set(t.alice.ctx, t.aConv, false);
    a.done(t.aConv);
    a.input(t.aConv);
    await tick();
    expect(pipe.frames()).toBe(3);
    expect(pipe.isOpen()).toBe(true);

    // After the channel closes nothing is sent, even with the choice back on.
    t.alice.engines.lanNearby.set(t.alice.ctx, t.aConv, true);
    pipe.a.close();
    a.input(t.aConv);
    await tick();
    expect(pipe.frames()).toBe(3);
  }, 30_000);

  it("the IndexedDB cache resolves after its write and rejects when it cannot write", async () => {
    const cache = createIndexedDbCiphertextCache(new IDBFactory(), "test-cache");
    expect(await cache.get?.("p" as ProfileId, "m", 0)).toBeNull();
    await cache.put("p" as ProfileId, "m", 0, Uint8Array.of(1, 2, 3));
    expect(await cache.get?.("p" as ProfileId, "m", 0)).toEqual(Uint8Array.of(1, 2, 3));
    const failing = createIndexedDbCiphertextCache({ open: () => { throw new Error("no disk"); } } as unknown as IDBFactory);
    await expect(failing.put("p" as ProfileId, "m", 0, Uint8Array.of(1))).rejects.toThrow();
  });
});
