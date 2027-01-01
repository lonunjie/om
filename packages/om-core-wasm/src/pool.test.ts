// The storage pool through the real Core: two copies, a lost object put back, a removed file deleted from the stores, and
// the files found again from one store with the recovery key. Needs the built wasm, like the other suites here.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asProfileId } from "@om/platform-api";
import type { HomeSummary, MessageId, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { createCoreRuntime, createMemoryBlobStore, instantiateCore, joinPool, syncPool } from "./index";
import type { PoolCore, PoolStoreView, WasmCoreClient } from "./index";
import { createMemoryKv, createMemoryProvider, type MemoryProvider } from "./test-support";

const WASM = join(import.meta.dirname, "../dist/om_wasm.wasm");
const present = existsSync(WASM);
if (!present) console.warn("om_wasm.wasm not built: run `make core-wasm`; skipping the real-Core suite");

const HOME: HomeSummary = { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] };
const op = asOperationId;

interface Party { rt: WasmCoreClient; ctx: ProfileExecutionContext; id: ProfileId; core: PoolCore }

async function boot(provider: MemoryProvider, id: ProfileId): Promise<Party> {
  const wasm = await instantiateCore(readFileSync(WASM));
  const kv = createMemoryKv();
  const rt = await createCoreRuntime({ core: wasm, provider, storage: () => kv, home: HOME, autoDrain: false, retryMs: 0 });
  const ctx = await rt.openProfile(id);
  await rt.dispatch({ kind: "CreateIdentityProfile", ctx, operationId: op(`${id}-create`), label: id });
  await rt.flush(id);
  const core: PoolCore = {
    do: (o) => rt.pool.do(ctx, o),
    open: async (messageId, index) => {
      const r = await rt.attachments.open(ctx, messageId as MessageId, index);
      return r.ok ? r.bytes : null;
    },
  };
  return { rt, ctx, id, core };
}

async function settle(...ps: Party[]): Promise<void> {
  for (let i = 0; i < 20; i++) for (const p of ps) await p.rt.flush(p.id);
  for (const p of ps) await p.rt.idle();
}

/** Alice, connected to Bob, with one file sent; answers its message id. */
async function aliceWithAFile(provider: MemoryProvider, file: Uint8Array): Promise<{ alice: Party; messageId: string }> {
  const alice = await boot(provider, asProfileId("alice"));
  const bob = await boot(provider, asProfileId("bob"));
  await alice.rt.dispatch({ kind: "CreateInvite", ctx: alice.ctx, operationId: op("inv") });
  await settle(alice, bob);
  const invite = await alice.rt.query({ kind: "GetInvite", ctx: alice.ctx, operationId: op("inv") });
  if (!invite) throw new Error("no invite");
  await bob.rt.dispatch({ kind: "AcceptInvitation", ctx: bob.ctx, operationId: op("acc"), link: invite.link });
  await settle(alice, bob);
  const [intro] = await alice.rt.query({ kind: "GetIntroductions", ctx: alice.ctx });
  if (!intro) throw new Error("no introduction");
  await alice.rt.dispatch({ kind: "AcceptIntroduction", ctx: alice.ctx, operationId: op("intro"), requestId: intro.id });
  await settle(alice, bob);
  const [conv] = await alice.rt.query({ kind: "GetConversationList", ctx: alice.ctx });
  if (!conv) throw new Error("no conversation");
  const prep = await alice.rt.attachments.prepare(alice.ctx, file, { mediaType: "video/mp4", filename: "trip.mp4" });
  if (!prep.ok) throw new Error(JSON.stringify(prep));
  await alice.rt.dispatch({ kind: "SendAttachments", ctx: alice.ctx, operationId: op("send"), conversationId: asConversationId(conv.id), draft: { text: "" }, attachments: [{ blobId: prep.blobId }] });
  await settle(alice, bob);
  const view = await alice.rt.query({ kind: "GetConversationView", ctx: alice.ctx, conversationId: asConversationId(conv.id) });
  const sent = view.timeline.at(-1);
  if (!sent) throw new Error("nothing sent");
  return { alice, messageId: sent.messageId };
}

const newKey = async (p: Party): Promise<string> => {
  await p.rt.dispatch({ kind: "ReplaceRecoveryKey", ctx: p.ctx, operationId: op("key") });
  const shown = await p.rt.query({ kind: "GetRecoveryKey", ctx: p.ctx, keyOperationId: op("key") });
  await p.rt.dispatch({ kind: "ConfirmRecoveryKeyStored", ctx: p.ctx, operationId: op("key-saved"), keyOperationId: op("key") });
  if (!shown) throw new Error("no recovery key");
  return shown.groups.join(" ");
};

describe.skipIf(!present)("the storage pool through the real Core", () => {
  it("keeps two copies, repairs a lost one, is found again with the recovery key, and forgets a removed file", async () => {
    const provider = createMemoryProvider();
    const file = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31 + 7) & 255);
    const { alice, messageId } = await aliceWithAFile(provider, file);
    const key = await newKey(alice);

    await alice.core.do({ op: "turn_on", secret: key });
    await alice.core.do({ op: "add_store", store: 1, label: "Beacon", location: "home.example" });
    await alice.core.do({ op: "add_store", store: 2, label: "NAS", location: "nas.example/om" });
    const stores = new Map([["home.example", createMemoryBlobStore()], ["nas.example/om", createMemoryBlobStore()]]);
    const open = (s: PoolStoreView) => stores.get(s.location) ?? null;
    const kept = await alice.core.do({ op: "keep", messageId, index: 0 });
    expect(kept.view?.files[0]).toMatchObject({ name: "trip.mp4", size: 70_000, copies: 0 });

    let pass = await syncPool(alice.core, open);
    expect(pass.view.files[0]?.copies).toBe(2);
    const file0 = pass.view.files[0];
    const piece = file0?.pieces[0];
    const listName = pass.view.listName;
    if (!file0 || !piece || listName === null) throw new Error("nothing kept");
    for (const store of stores.values()) {
      expect(store.objects.has(piece.name)).toBe(true);
      expect(store.objects.has(listName)).toBe(true);
    }

    // A store loses the object: the next pass puts it back from the other one.
    const nas = stores.get("nas.example/om");
    if (!nas) throw new Error("no store");
    nas.objects.delete(piece.name);
    pass = await syncPool(alice.core, open);
    expect(pass.view.files[0]?.copies).toBe(2);
    expect(nas.objects.has(piece.name)).toBe(true);

    // A device with only the recovery key and one store.
    const carol = await boot(createMemoryProvider(), asProfileId("carol"));
    expect((await joinPool(carol.core, nas, "A".repeat(56))).refused).toBe("wrong_key");
    const joined = await joinPool(carol.core, nas, key);
    expect(joined.view?.files.map((f) => [f.name, f.copies])).toEqual([["trip.mp4", 2]]);
    const opened = await carol.core.do({ op: "open_piece", blobId: piece.blobId, ciphertext: Buffer.from(nas.objects.get(piece.name) ?? []).toString("hex") });
    expect(Buffer.from(opened.bytes ?? "", "hex").equals(Buffer.from(file))).toBe(true);

    // A store that is down is left alone.
    const down = { ...createMemoryBlobStore(), list: () => Promise.reject(new Error("down")) };
    const partial = await syncPool(alice.core, (s) => (s.location === "nas.example/om" ? down : open(s)));
    expect(partial.failed.size).toBe(1);
    expect(partial.view.files[0]?.copies).toBe(2);

    await alice.core.do({ op: "forget_file", fileId: file0.fileId });
    const done = await syncPool(alice.core, open);
    expect(done.view.files).toEqual([]);
    expect(done.view.removedPieces).toEqual([]);
    for (const store of stores.values()) expect(store.objects.has(piece.name)).toBe(false);
  }, 60_000);

  it("writes no piece past a store's cap", async () => {
    const { alice, messageId } = await aliceWithAFile(createMemoryProvider(), Uint8Array.from({ length: 70_000 }, (_, i) => i & 255));
    await alice.core.do({ op: "turn_on", secret: await newKey(alice) });
    await alice.core.do({ op: "add_store", store: 4, label: "Google Drive", location: "gdrive:1", cap: 1000 });
    await alice.core.do({ op: "keep", messageId, index: 0 });
    const small = createMemoryBlobStore();
    const pass = await syncPool(alice.core, () => small);
    expect([...pass.full]).toEqual(pass.view.stores.map((s) => s.storeId));
    expect(pass.view.files[0]?.copies).toBe(0);
    expect([...small.objects.keys()].filter((n) => n.includes("/piece/"))).toEqual([]);
  }, 60_000);

  it("fills the stores first, then this device, and another device believes only what this one says (ADR-0464)", async () => {
    const { alice, messageId } = await aliceWithAFile(createMemoryProvider(), Uint8Array.from({ length: 70_000 }, (_, i) => i & 255));
    const key = await newKey(alice);
    await alice.core.do({ op: "turn_on", secret: key });
    await alice.core.do({ op: "add_store", store: 2, label: "NAS", location: "nas.example/om" });
    const made = await alice.core.do({ op: "set_device", label: "Android", cap: 1_000_000, durable: false });
    const mine = made.view?.stores.find((s) => s.mine === true);
    if (!mine) throw new Error("no device place");
    expect(mine.store).toBe(5);
    await alice.core.do({ op: "keep", messageId, index: 0 });
    const nas = createMemoryBlobStore();
    const here = createMemoryBlobStore();
    const open = (s: PoolStoreView) => (s.mine === true ? here : nas);

    // Mobile data: the store is filled, the device waits.
    await syncPool(alice.core, open, { wants: () => true, fetch: false });
    expect([...here.objects.keys()]).toEqual([]);
    let pass = await syncPool(alice.core, open);
    const piece = pass.view.files[0]?.pieces[0];
    if (!piece) throw new Error("nothing kept");
    expect(here.objects.has(piece.name)).toBe(true);
    // Storage that may be cleared is no copy; no list is written there.
    expect(pass.view.files[0]?.copies).toBe(1);
    expect([...here.objects.keys()]).toEqual([piece.name]);
    await alice.core.do({ op: "set_device", label: "Android", cap: 1_000_000, durable: true });
    pass = await syncPool(alice.core, open);
    expect(pass.view.files[0]?.copies).toBe(2);

    const carol = await boot(createMemoryProvider(), asProfileId("carol"));
    expect((await joinPool(carol.core, nas, key)).view?.files[0]?.copies).toBe(2);
    expect((await carol.core.do({ op: "missing", blobId: piece.blobId, storeId: mine.storeId })).refused).toBe("invalid");

    // Unticked: dropped here because the NAS has it, and the other device learns that.
    pass = await syncPool(alice.core, open, { wants: () => false, fetch: true });
    expect(here.objects.size).toBe(0);
    expect(pass.view.files[0]?.copies).toBe(1);
    const after = await syncPool(carol.core, (s) => (s.mine === true ? null : nas));
    expect(after.view.files[0]?.copies).toBe(1);
  }, 60_000);
});

