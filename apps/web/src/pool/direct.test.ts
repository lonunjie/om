// Pool pieces straight between two linked devices of one person (ADR-0466), through the real Core: the codes are sealed and
// opened by Core, the frames are the frozen LAN frames, and only a fake WebRTC channel stands in for the network. Needs the
// built wasm.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCoreRuntime, createMemoryBlobStore, instantiateCore, type WasmCoreClient } from "@om/core-wasm";
import { asConversationId, asOperationId, asProfileId, type ConfirmationToken, type HomeSummary, type MessageId, type ProfileExecutionContext, type ProfileId } from "@om/platform-api";
import { createMemoryKv, createMemoryProvider, type MemoryProvider } from "../../../../packages/om-core-wasm/src/test-support";
import type { SessionPeer } from "../../../../packages/om-core-wasm/src/lan-session";
import type { NearbyLinkAttempt, NearbyLinkStep } from "../../../../packages/om-ui/src/conversations/nearby";
import type { LocalLinkBytes } from "../host/lan/local-link";
import { createPoolDirect } from "./direct";
import { createPoolService, type PoolService } from "./service";

const WASM = join(import.meta.dirname, "../../../../packages/om-core-wasm/dist/om_wasm.wasm");
const present = existsSync(WASM);
if (!present) console.warn("om_wasm.wasm not built: run `make core-wasm`; skipping the real-Core suite");

const HOME: HomeSummary = { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] };
const op = asOperationId;

interface Party { rt: WasmCoreClient; wasm: Awaited<ReturnType<typeof instantiateCore>>; ctx: ProfileExecutionContext; id: ProfileId }

async function boot(provider: MemoryProvider, id: ProfileId, create: boolean): Promise<Party> {
  const wasm = await instantiateCore(readFileSync(WASM));
  const kv = createMemoryKv();
  const rt = await createCoreRuntime({ core: wasm, provider, storage: () => kv, home: HOME, autoDrain: false, retryMs: 0 });
  const ctx = await rt.openProfile(id);
  if (create) {
    await rt.dispatch({ kind: "CreateIdentityProfile", ctx, operationId: op(`${id}-create`), label: id });
    await rt.flush(id);
  }
  return { rt, wasm, ctx, id };
}

async function settle(...ps: Party[]): Promise<void> {
  for (let i = 0; i < 20; i++) for (const p of ps) await p.rt.flush(p.id);
  for (const p of ps) await p.rt.idle();
}

/** Two ends of one channel in memory, behind the peer shape of `createLanPeer`. */
function network(): () => SessionPeer<LocalLinkBytes> {
  const waiting = new Map<string, (far: LocalLinkBytes) => void>();
  let n = 0;
  const pair = (): [LocalLinkBytes, LocalLinkBytes] => {
    const heard: [((b: Uint8Array) => void) | undefined, ((b: Uint8Array) => void) | undefined] = [undefined, undefined];
    const early: [Uint8Array[], Uint8Array[]] = [[], []];
    const closers: (() => void)[] = [];
    let open = true;
    const end = (me: 0 | 1): LocalLinkBytes => ({
      send: (b) => { const to = me === 0 ? 1 : 0; const copy = b.slice(); queueMicrotask(() => { if (!open) return; const h = heard[to]; if (h) h(copy); else early[to].push(copy); }); },
      canSend: () => true,
      onDrain: () => undefined,
      onMessage: (cb) => { heard[me] = cb; for (const b of early[me].splice(0)) cb(b); },
      onClose: (cb) => { closers.push(cb); },
      close: () => { if (!open) return; open = false; queueMicrotask(() => { for (const c of closers) c(); }); },
    });
    return [end(0), end(1)];
  };
  return () => {
    let opened: Promise<LocalLinkBytes> | undefined;
    const name = `sdp-${String(++n)}`;
    return {
      offer: () => { opened = new Promise((resolve) => { waiting.set(name, resolve); }); return Promise.resolve(name); },
      accept: (offer) => { const [a, b] = pair(); waiting.get(offer)?.(a); opened = Promise.resolve(b); return Promise.resolve(`answer to ${offer}`); },
      finish: () => Promise.resolve(),
      opened: () => opened ?? Promise.reject(new Error("no offer")),
      close: () => undefined,
    };
  };
}

const step = (a: NearbyLinkAttempt, kind: NearbyLinkStep["kind"]): Promise<NearbyLinkStep> =>
  new Promise((resolve) => { a.onStep((s) => { if (s.kind === kind || s.kind === "failed") resolve(s); }); });

function poolOf(p: Party, shared: ReturnType<typeof createMemoryBlobStore>, peers: () => SessionPeer<LocalLinkBytes>): PoolService {
  return createPoolService({
    core: (o) => p.rt.pool.do(p.ctx, o),
    open: async (messageId, index) => {
      const r = await p.rt.attachments.open(p.ctx, messageId as MessageId, index);
      return r.ok ? r.bytes : null;
    },
    kv: createMemoryKv(),
    ownBeacon: () => Promise.resolve(undefined),
    beaconStore: () => Promise.resolve(null),
    s3Store: () => shared,
    device: { label: p.id, durable: () => Promise.resolve(true), free: () => Promise.resolve(1e10), unmetered: () => true },
    direct: createPoolDirect({ core: p.wasm, ctx: p.ctx, newPeer: peers, sha256: (b) => createHash("sha256").update(b).digest("hex") }),
  });
}

describe.skipIf(!present)("pool files straight between a person's own devices (ADR-0466)", () => {
  it("passes a piece that only the other device has, and to nobody else", async () => {
    const provider = createMemoryProvider();
    const alice = await boot(provider, asProfileId("alice"), true);
    const bob = await boot(provider, asProfileId("bob"), true);
    await alice.rt.dispatch({ kind: "CreateInvite", ctx: alice.ctx, operationId: op("inv") });
    await settle(alice, bob);
    const invite = await alice.rt.query({ kind: "GetInvite", ctx: alice.ctx, operationId: op("inv") });
    await bob.rt.dispatch({ kind: "AcceptInvitation", ctx: bob.ctx, operationId: op("acc"), link: invite?.link ?? "" });
    await settle(alice, bob);
    const [intro] = await alice.rt.query({ kind: "GetIntroductions", ctx: alice.ctx });
    await alice.rt.dispatch({ kind: "AcceptIntroduction", ctx: alice.ctx, operationId: op("intro"), requestId: intro?.id ?? "" });
    await settle(alice, bob);

    await bob.rt.dispatch({ kind: "ReplaceRecoveryKey", ctx: bob.ctx, operationId: op("key") });
    const words = (await bob.rt.query({ kind: "GetRecoveryKey", ctx: bob.ctx, keyOperationId: op("key") }))?.groups.join(" ") ?? "";
    await bob.rt.dispatch({ kind: "ConfirmRecoveryKeyStored", ctx: bob.ctx, operationId: op("key-saved"), keyOperationId: op("key") });
    await settle(alice, bob);

    const phone = await boot(provider, asProfileId("phone"), false);
    await bob.rt.dispatch({ kind: "OfferDeviceLink", ctx: bob.ctx, operationId: op("offer") });
    await settle(bob);
    const offer = await bob.rt.query({ kind: "GetLinkOffer", ctx: bob.ctx, operationId: op("offer") });
    await phone.rt.dispatch({ kind: "RequestDeviceLink", ctx: phone.ctx, operationId: op("ask"), link: offer?.link ?? "" });
    await settle(phone, bob);
    const requestId = (await bob.rt.query({ kind: "GetDevices", ctx: bob.ctx })).linkRequests[0]?.requestId ?? "";
    await bob.rt.dispatch({ kind: "IssueConfirmation", ctx: bob.ctx, operationId: op("sure"), intentKind: "ApproveDeviceLink", target: requestId });
    const nonce = await bob.rt.query({ kind: "GetConfirmation", ctx: bob.ctx, operationId: op("sure") });
    await bob.rt.dispatch({ kind: "ApproveDeviceLink", ctx: bob.ctx, operationId: op("ok"), requestId, confirmation: { nonce: nonce?.nonce ?? "" } as unknown as ConfirmationToken });
    for (let i = 0; i < 4; i++) await settle(alice, bob, phone);

    const [chat] = await bob.rt.query({ kind: "GetConversationList", ctx: bob.ctx });
    const conversationId = asConversationId(chat?.id ?? "");
    const file = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31 + 7) & 255);
    const prep = await bob.rt.attachments.prepare(bob.ctx, file, { mediaType: "video/mp4", filename: "trip.mp4" });
    if (!prep.ok) throw new Error(JSON.stringify(prep));
    await bob.rt.dispatch({ kind: "SendAttachments", ctx: bob.ctx, operationId: op("send"), conversationId, draft: { text: "" }, attachments: [{ blobId: prep.blobId }] });
    await settle(alice, bob, phone);
    const sent = (await bob.rt.query({ kind: "GetConversationView", ctx: bob.ctx, conversationId })).timeline.at(-1);

    const shared = createMemoryBlobStore();
    const peers = network();
    const laptop = poolOf(bob, shared, peers);
    expect(await laptop.turnOn(words)).toBeNull();
    const place = { kind: "s3", address: "https://nas.example/om", accessKeyId: "id", secretAccessKey: "test" } as const;
    expect(await laptop.addStore(place)).toBeNull();
    expect(await laptop.keep(sent?.messageId ?? "", 1)).toBe(true);
    const name = laptop.getSnapshot().view?.files[0]?.pieces[0]?.name ?? "";
    expect(shared.objects.has(name)).toBe(true);
    // The store loses the piece, and the phone joins: only the laptop itself still has it.
    shared.objects.delete(name);
    const lost: typeof shared = { ...shared, put: (n, b) => (n === name ? Promise.reject(new Error("no")) : shared.put(n, b)) };
    const late = poolOf(phone, lost, peers);
    expect(await late.join(words, place)).toBeNull();
    const fileId = late.getSnapshot().view?.files[0]?.fileId ?? "";
    expect(await late.read(fileId)).toBeNull();

    const shown = laptop.direct?.start("", "show");
    const scanned = late.direct?.start("", "scan");
    if (!shown || !scanned) throw new Error("no direct link");
    const mine = await step(shown, "show");
    if (mine.kind !== "show") throw new Error("no code");
    // The contact cannot open a code made for the person's own devices.
    const envelope = Buffer.from(mine.code.slice("OMWIFI1:".length), "base64url").subarray(2).toString("hex");
    expect(alice.wasm.call({ cmd: "own_device_lan", ctx: alice.ctx, op: { kind: "open", envelopes: [envelope] } })).toMatchObject({ refused: "no_seed" });
    expect(scanned.give(mine.code)).toBe(true);
    const back = await step(scanned, "show");
    if (back.kind !== "show") throw new Error("no answer code");
    const connected = Promise.all([step(shown, "connected"), step(scanned, "connected")]);
    expect(shown.give(back.code)).toBe(true);
    expect((await connected).map((s) => s.kind)).toEqual(["connected", "connected"]);

    await late.resume();
    await late.resume();
    const got = await late.read(fileId);
    expect(got && Buffer.concat(got.parts).equals(Buffer.from(file))).toBe(true);
    const view = late.getSnapshot().view;
    const here = view?.stores.find((s) => s.mine === true);
    expect(view?.files[0]?.pieces[0]?.stores).toContain(here?.storeId);
    expect(late.getSnapshot().linked).toBe(true);
    laptop.close();
    late.close();
  }, 120_000);
});
