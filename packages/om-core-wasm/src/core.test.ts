// Runs the real Core (om-wasm) through the platform-api CoreClient: onboarding, invite and introduction, two-party
// messaging with ratcheting across restarts, commit-before-release and unknown network outcomes. Needs
// `pnpm --filter @om/core-wasm build:wasm` (make core-wasm); the suite is skipped, loudly, only if the artifact is absent.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asProfileId } from "@om/platform-api";
import type { ConfirmationToken, ConversationSummary, ConversationTimelineItem, HomeSummary, OutcomeClass, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { deriveBackupKey } from "@om/web-platform";
import { backupRefusal, createCoreRuntime, CoreStorageError, fromHex, instantiateCore } from "./index";
import type { WasmCoreClient } from "./index";
import { createMemoryKv, createMemoryProvider, type MemoryKv, type MemoryProvider } from "./test-support";

const WASM = join(import.meta.dirname, "../dist/om_wasm.wasm");
const present = existsSync(WASM);
if (!present) console.warn("om_wasm.wasm not built: run `make core-wasm`; skipping the real-Core suite");

const HOME: HomeSummary = { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] };
const op = asOperationId;

interface Party { rt: WasmCoreClient; kv: MemoryKv; ctx: ProfileExecutionContext; id: ProfileId }

async function boot(kv: MemoryKv, provider: MemoryProvider, id: ProfileId, retryMs = 0): Promise<Party> {
  const core = await instantiateCore(readFileSync(WASM));
  const rt = await createCoreRuntime({ core, provider, storage: () => kv, home: HOME, autoDrain: false, retryMs });
  const ctx = await rt.openProfile(id);
  return { rt, kv, ctx, id };
}

async function settle(...ps: Party[]): Promise<void> {
  for (let i = 0; i < 20; i++) {
    for (const p of ps) await p.rt.flush(p.id);
  }
  for (const p of ps) await p.rt.idle();
}

async function outcome(p: Party, id: string): Promise<OutcomeClass | undefined> {
  return (await p.rt.pendingOperations(p.ctx)).find((o) => o.operationId === id)?.outcome;
}

async function timeline(p: Party, conv: string): Promise<string[]> {
  const v = await p.rt.query({ kind: "GetConversationView", ctx: p.ctx, conversationId: asConversationId(conv) });
  return v.timeline.map((t: ConversationTimelineItem) => `${t.direction === "outgoing" ? "out" : "in"}:${t.text}`);
}

async function connect(provider: MemoryProvider): Promise<{ alice: Party; bob: Party; aConv: string; bConv: string }> {
  const alice = await boot(createMemoryKv(), provider, asProfileId("alice"));
  const bob = await boot(createMemoryKv(), provider, asProfileId("bob"));
  await alice.rt.dispatch({ kind: "CreateIdentityProfile", ctx: alice.ctx, operationId: op("a-create"), label: "Alice" });
  await bob.rt.dispatch({ kind: "CreateIdentityProfile", ctx: bob.ctx, operationId: op("b-create"), label: "Bartholomew" });
  await settle(alice, bob);
  await alice.rt.dispatch({ kind: "CreateInvite", ctx: alice.ctx, operationId: op("a-invite") });
  await settle(alice, bob);
  const invite = await alice.rt.query({ kind: "GetInvite", ctx: alice.ctx, operationId: op("a-invite") });
  if (!invite) throw new Error("no invite");
  await bob.rt.dispatch({ kind: "AcceptInvitation", ctx: bob.ctx, operationId: op("b-accept"), link: invite.link });
  await settle(alice, bob);
  const [intro] = await alice.rt.query({ kind: "GetIntroductions", ctx: alice.ctx });
  if (!intro) throw new Error("no introduction");
  await alice.rt.dispatch({ kind: "AcceptIntroduction", ctx: alice.ctx, operationId: op("a-intro"), requestId: intro.id });
  await settle(alice, bob);
  const [ac] = await alice.rt.query({ kind: "GetConversationList", ctx: alice.ctx });
  const [bc] = await bob.rt.query({ kind: "GetConversationList", ctx: bob.ctx });
  if (!ac || !bc) throw new Error("no conversation");
  return { alice, bob, aConv: ac.id, bConv: bc.id };
}

describe.skipIf(!present)("real Core through the CoreClient interface", () => {
  it("onboarding: identity, display-once recovery key, profile list, subscriptions", async () => {
    const provider = createMemoryProvider();
    const p = await boot(createMemoryKv(), provider, asProfileId("me"));
    const seen: string[] = [];
    const un = p.rt.subscribe({ kind: "GetProfileList" }, (l) => { seen.push(l.map((x) => x.label).join(",")); });
    const outcomes: OutcomeClass[] = [];
    await p.rt.dispatch({ kind: "CreateIdentityProfile", ctx: p.ctx, operationId: op("c1"), label: "Me" });
    p.rt.observe(p.ctx, op("c1"), (o) => outcomes.push(o));
    expect(outcomes).toEqual([{ kind: "Committed" }]);
    expect(seen).toEqual(["Me"]);
    const key = await p.rt.query({ kind: "GetRecoveryKey", ctx: p.ctx, keyOperationId: op("c1") });
    expect(key?.groups).toHaveLength(14);
    await p.rt.dispatch({ kind: "ConfirmRecoveryKeyStored", ctx: p.ctx, operationId: op("c2"), keyOperationId: op("c1") });
    expect(await p.rt.query({ kind: "GetRecoveryKey", ctx: p.ctx, keyOperationId: op("c1") })).toBeNull();
    const devices = await p.rt.query({ kind: "GetDevices", ctx: p.ctx });
    expect(devices.devices).toHaveLength(1);
    expect(devices.devices[0]?.isCurrent).toBe(true);
    un();
  });

  it("without a provider that allocates routes, an invite still works and a first contact is refused as unavailable (no stand-in route)", async () => {
    const full = createMemoryProvider();
    const alice = await boot(createMemoryKv(), full, asProfileId("alice"));
    await alice.rt.dispatch({ kind: "CreateIdentityProfile", ctx: alice.ctx, operationId: op("a-create"), label: "Alice" });
    await alice.rt.dispatch({ kind: "CreateInvite", ctx: alice.ctx, operationId: op("a-invite") });
    await settle(alice);
    const invite = await alice.rt.query({ kind: "GetInvite", ctx: alice.ctx, operationId: op("a-invite") });
    if (!invite) throw new Error("no invite");
    // Bob's host has a provider that can carry calls but allocates no routes (the shape of "no Home configured").
    const bare: MemoryProvider = { ...createMemoryProvider(), perform: full.perform.bind(full), poll: full.poll.bind(full) };
    delete (bare as { allocateRoutes?: unknown }).allocateRoutes;
    const bob = await boot(createMemoryKv(), bare, asProfileId("bob"));
    await bob.rt.dispatch({ kind: "CreateIdentityProfile", ctx: bob.ctx, operationId: op("b-create"), label: "Bartholomew" });
    await bob.rt.dispatch({ kind: "AcceptInvitation", ctx: bob.ctx, operationId: op("b-accept"), link: invite.link });
    await settle(alice, bob);
    expect(await outcome(bob, "b-accept")).toEqual({ kind: "Rejected", reason: "unavailable" });
    expect(await alice.rt.query({ kind: "GetIntroductions", ctx: alice.ctx })).toEqual([]);
  });

  it("two parties message through invite, introduction and a ratcheting session, across restarts", async () => {
    const provider = createMemoryProvider();
    const { alice, bob, aConv, bConv } = await connect(provider);
    expect((await alice.rt.query({ kind: "GetConversationList", ctx: alice.ctx })).map((c: ConversationSummary) => c.displayName)).toEqual(["Bartholomew"]);
    await alice.rt.dispatch({ kind: "SendMessage", ctx: alice.ctx, operationId: op("m1"), conversationId: asConversationId(aConv), draft: { text: "hello bob" } });
    await settle(alice, bob);
    expect(await outcome(alice, "m1")).toEqual({ kind: "Committed" });
    expect(await timeline(bob, bConv)).toEqual(["in:hello bob"]);
    // Both sides restart: new wasm instances over the same durable stores.
    const alice2 = await boot(alice.kv, provider, alice.id);
    const bob2 = await boot(bob.kv, provider, bob.id);
    expect(alice2.ctx.generation).not.toBe(alice.ctx.generation);
    await bob2.rt.dispatch({ kind: "SendMessage", ctx: bob2.ctx, operationId: op("m2"), conversationId: asConversationId(bConv), draft: { text: "hi alice" } });
    await alice2.rt.dispatch({ kind: "SendMessage", ctx: alice2.ctx, operationId: op("m3"), conversationId: asConversationId(aConv), draft: { text: "second" } });
    await settle(alice2, bob2);
    // m2 and m3 were sent concurrently, so their relative order is arrival order; the first message is causally first.
    const at = await timeline(alice2, aConv);
    const bt = await timeline(bob2, bConv);
    expect(at[0]).toBe("out:hello bob");
    expect(bt[0]).toBe("in:hello bob");
    expect([...at].sort()).toEqual(["in:hi alice", "out:hello bob", "out:second"]);
    expect([...bt].sort()).toEqual(["in:hello bob", "in:second", "out:hi alice"]);
    // The relay saw only ciphertext.
    const needles = ["hello bob", "hi alice", "second", "Alice", "Bartholomew"].map((s) => Buffer.from(s).toString("hex"));
    for (const bytes of provider.deposited()) for (const n of needles) expect(bytes).not.toContain(n);
  });

  it("reconnects an owner through the original contact thread after restart", async () => {
    const provider = createMemoryProvider();
    provider.setRecoveryPlace({ host: "home.example", scope: "ab".repeat(32) });
    const { alice, bob, aConv, bConv } = await connect(provider);
    const key = await alice.rt.query({ kind: "GetRecoveryKey", ctx: alice.ctx, keyOperationId: op("a-create") });
    if (!key?.sheet) throw new Error("missing recovery sheet");
    await bob.rt.dispatch({ kind: "SendMessage", ctx: bob.ctx, operationId: op("before"), conversationId: asConversationId(bConv), draft: { text: "Before recovery" } });
    await settle(alice, bob);
    await alice.rt.dispatch({ kind: "ConfirmRecoveryKeyStored", ctx: alice.ctx, operationId: op("a-saved"), keyOperationId: op("a-create") });
    await settle(alice, bob);
    const backupPlan = alice.rt.backupPlan();
    const backupKey = new Uint8Array(32);
    const file = alice.rt.exportBackup(alice.ctx, backupPlan, backupKey);
    expect(await timeline(alice, aConv)).toEqual(["in:Before recovery"]);
    alice.rt.dispose();

    const fresh = await boot(createMemoryKv(), provider, asProfileId("recovered"));
    await fresh.rt.dispatch({ kind: "BeginRecovery", ctx: fresh.ctx, operationId: op("find"), recoveryKey: key.sheet });
    await settle(fresh);
    await fresh.rt.dispatch({ kind: "RequestRecovery", ctx: fresh.ctx, operationId: op("request") });
    await settle(fresh, bob);
    const delay = 72 * 60 * 60 * 1000 + 1;
    const tick = async (p: Party, elapsedMs: number) => p.rt.recoveryTick(p.ctx, { bootSession: "0abc", elapsedMs });
    await tick(fresh, 0);
    await tick(bob, 0);
    await tick(fresh, delay);
    await settle(fresh, bob);
    await tick(bob, delay);
    expect((await fresh.rt.query({ kind: "GetRecoveryStatus", ctx: fresh.ctx })).recovering).toBeUndefined();

    const [candidate] = await fresh.rt.query({ kind: "GetRelationshipRestore", ctx: fresh.ctx });
    expect(candidate).toMatchObject({ label: "Bartholomew", inviteOperationId: null, invite: null, conversationId: null });
    if (!candidate) throw new Error("missing contact");
    expect(await fresh.rt.query({ kind: "GetConversationList", ctx: fresh.ctx })).toEqual([]);
    await fresh.rt.importBackup(fresh.ctx, file, backupKey);
    expect((await fresh.rt.query({ kind: "GetConversationList", ctx: fresh.ctx }))[0]?.relationship).toBe("restored");
    await fresh.rt.dispatch({ kind: "ReconnectContact", ctx: fresh.ctx, operationId: op("reconnect"), accountId: candidate.accountId });
    await settle(fresh);
    const [waiting] = await fresh.rt.query({ kind: "GetRelationshipRestore", ctx: fresh.ctx });
    expect(waiting?.conversationId).toBeNull();
    if (!waiting?.invite) throw new Error("missing reconnect invitation");
    await bob.rt.dispatch({ kind: "AcceptInvitation", ctx: bob.ctx, operationId: op("join-again"), link: waiting.invite.link });
    await settle(fresh, bob);
    const [request] = await fresh.rt.query({ kind: "GetIntroductions", ctx: fresh.ctx });
    if (!request) throw new Error("missing reconnect introduction");
    await fresh.rt.dispatch({ kind: "AcceptIntroduction", ctx: fresh.ctx, operationId: op("bind-again"), requestId: request.id });
    fresh.rt.dispose();
    const restored = await boot(fresh.kv, provider, fresh.id);
    await settle(restored, bob);
    const [ready] = await restored.rt.query({ kind: "GetRelationshipRestore", ctx: restored.ctx });
    expect(ready?.conversationId).toBeTruthy();
    if (!ready?.conversationId) throw new Error("chat still pending");
    expect((await bob.rt.query({ kind: "GetConversationList", ctx: bob.ctx })).map(({ id }) => id)).toEqual([bConv]);

    await bob.rt.dispatch({ kind: "SendMessage", ctx: bob.ctx, operationId: op("after"), conversationId: asConversationId(bConv), draft: { text: "After recovery" } });
    await settle(restored, bob);
    expect((await restored.rt.query({ kind: "GetConversationList", ctx: restored.ctx })).map(({ id }) => id)).toEqual([ready.conversationId]);
    const view = await restored.rt.query({ kind: "GetConversationView", ctx: restored.ctx, conversationId: ready.conversationId });
    expect(view.timeline.map(({ text, readOnly }) => [text, readOnly ?? false])).toEqual([
      ["Before recovery", true],
      ["After recovery", false],
    ]);
    bob.rt.dispose();
    restored.rt.dispose();
  }, 60_000);

  it("first contact on the real Core: the request is unverified, the relationship is unbound until both bindings verify", async () => {
    const provider = createMemoryProvider();
    const alice = await boot(createMemoryKv(), provider, asProfileId("alice"));
    const bob = await boot(createMemoryKv(), provider, asProfileId("bob"));
    await alice.rt.dispatch({ kind: "CreateIdentityProfile", ctx: alice.ctx, operationId: op("a-create"), label: "Alice" });
    await bob.rt.dispatch({ kind: "CreateIdentityProfile", ctx: bob.ctx, operationId: op("b-create"), label: "Bartholomew" });
    await settle(alice, bob);
    await alice.rt.dispatch({ kind: "CreateInvite", ctx: alice.ctx, operationId: op("a-invite") });
    await settle(alice, bob);
    const invite = await alice.rt.query({ kind: "GetInvite", ctx: alice.ctx, operationId: op("a-invite") });
    if (!invite) throw new Error("no invite");
    await bob.rt.dispatch({ kind: "AcceptInvitation", ctx: bob.ctx, operationId: op("b-accept"), link: invite.link });
    await settle(alice, bob);
    const intros = await alice.rt.query({ kind: "GetIntroductions", ctx: alice.ctx });
    expect(intros.map((i) => [i.displayName, i.verification])).toEqual([["Bartholomew", "unverified"]]);
    expect(await alice.rt.query({ kind: "GetIntroductionLoad", ctx: alice.ctx })).toEqual({ throttled: false, dropped: 0 });
    await alice.rt.dispatch({ kind: "AcceptIntroduction", ctx: alice.ctx, operationId: op("a-intro"), requestId: intros[0]?.id ?? "" });
    // Before the symmetric bindings verify (no flush yet), Alice's contact is unbound and unverified.
    const [pending] = await alice.rt.query({ kind: "GetConversationList", ctx: alice.ctx });
    expect(pending?.relationship).toBe("accepted_unbound");
    expect(pending?.notices.map((n) => n.code)).toContain("unverified_contact");
    await settle(alice, bob);
    for (const p of [alice, bob]) {
      const [c] = await p.rt.query({ kind: "GetConversationList", ctx: p.ctx });
      expect(c?.relationship).toBe("active");
      expect(c?.notices).toEqual([]);
    }
  });

  it("destructive intents need a Core-issued nonce for exactly that kind and target (M2)", async () => {
    const provider = createMemoryProvider();
    const { alice, aConv } = await connect(provider);
    const [conv] = await alice.rt.query({ kind: "GetConversationList", ctx: alice.ctx });
    if (!conv) throw new Error("no conversation");
    const person = conv.personId;
    const nonce = async (id: string, target: string): Promise<ConfirmationToken> => {
      await alice.rt.dispatch({ kind: "IssueConfirmation", ctx: alice.ctx, operationId: op(id), intentKind: "BlockPerson", target });
      const v = await alice.rt.query({ kind: "GetConfirmation", ctx: alice.ctx, operationId: op(id) });
      return { nonce: v?.nonce ?? "" } as ConfirmationToken;
    };
    const block = async (id: string, confirmation: unknown): Promise<OutcomeClass | undefined> => {
      await alice.rt.dispatch({ kind: "BlockPerson", ctx: alice.ctx, operationId: op(id), personId: person, scope: "local", confirmation: confirmation as ConfirmationToken });
      return outcome(alice, id);
    };
    expect(await block("b0", Object.freeze({}))).toEqual({ kind: "Rejected", reason: "unauthorized" });
    expect(await block("b1", { nonce: "ab".repeat(16) })).toEqual({ kind: "Rejected", reason: "unauthorized" });
    const other = await nonce("n-other", "someone-else");
    expect(await block("b2", other)).toEqual({ kind: "Rejected", reason: "unauthorized" });
    const good = await nonce("n-good", person);
    expect(await block("b3", good)).toEqual({ kind: "Committed" });
    expect(await block("b4", good)).toEqual({ kind: "Rejected", reason: "unauthorized" });
    expect(aConv).not.toBe("");
  });

  it("a refused store write releases nothing, and the same operation id can be dispatched again", async () => {
    const provider = createMemoryProvider();
    const { alice, bob, aConv, bConv } = await connect(provider);
    alice.kv.failNextPut();
    await expect(alice.rt.dispatch({ kind: "SendMessage", ctx: alice.ctx, operationId: op("m1"), conversationId: asConversationId(aConv), draft: { text: "lost" } })).rejects.toBeInstanceOf(CoreStorageError);
    expect(await timeline(alice, aConv)).toEqual([]);
    expect(await outcome(alice, "m1")).toBeUndefined();
    await alice.rt.dispatch({ kind: "SendMessage", ctx: alice.ctx, operationId: op("m1"), conversationId: asConversationId(aConv), draft: { text: "kept" } });
    await settle(alice, bob);
    expect(await timeline(bob, bConv)).toEqual(["in:kept"]);
  });

  it("a timeout after send stays PendingReconciliation, is retried with the same identity and delivered once", async () => {
    const provider = createMemoryProvider();
    const { alice, bob, aConv, bConv } = await connect(provider);
    await alice.rt.dispatch({ kind: "SendMessage", ctx: alice.ctx, operationId: op("m1"), conversationId: asConversationId(aConv), draft: { text: "once" } });
    provider.inject("timeout_after_effect");
    await alice.rt.flush(alice.id);
    expect(await outcome(alice, "m1")).toEqual({ kind: "PendingReconciliation" });
    const [first] = (await alice.rt.query({ kind: "GetConversationView", ctx: alice.ctx, conversationId: asConversationId(aConv) })).timeline;
    expect(first).toMatchObject({ direction: "outgoing", delivery: { state: "pending_reconciliation" } });
    await settle(alice, bob);
    expect(await outcome(alice, "m1")).toEqual({ kind: "Committed" });
    expect(await timeline(bob, bConv)).toEqual(["in:once"]);
  });

  it("contexts are profile-bound: a forged or stale context is refused and nothing crosses profiles", async () => {
    const provider = createMemoryProvider();
    const p = await boot(createMemoryKv(), provider, asProfileId("one"));
    const forged = { profileId: asProfileId("one"), generation: "gen-0" as ProfileExecutionContext["generation"] };
    await expect(p.rt.query({ kind: "GetDevices", ctx: forged })).rejects.toMatchObject({ code: "profile_access" });
    await expect(p.rt.dispatch({ kind: "CreateInvite", ctx: forged, operationId: op("x") })).rejects.toMatchObject({ code: "profile_access" });
    const other = await boot(createMemoryKv(), provider, asProfileId("two"));
    await p.rt.dispatch({ kind: "CreateIdentityProfile", ctx: p.ctx, operationId: op("c"), label: "One" });
    expect(await other.rt.pendingOperations(other.ctx)).toEqual([]);
    expect([...p.kv.snapshot().keys()]).toEqual(["core/state"]);
  });
  it("a chat-history backup file: write it with a password, read it on a fresh install as history only, refuse wrong passwords and altered files", async () => {
    const provider = createMemoryProvider();
    const { alice, bob, aConv, bConv } = await connect(provider);
    await alice.rt.dispatch({ kind: "SendMessage", ctx: alice.ctx, operationId: op("m1"), conversationId: asConversationId(aConv), draft: { text: "hello bob" } });
    await settle(alice, bob);
    await bob.rt.dispatch({ kind: "SendMessage", ctx: bob.ctx, operationId: op("m2"), conversationId: asConversationId(bConv), draft: { text: "hi alice" } });
    await settle(alice, bob);

    const password = "correct horse battery staple";
    const plan = alice.rt.backupPlan();
    expect(plan.kdf).toEqual({ mKib: 65_536, t: 3, p: 1 }); // the production build writes the full cost
    const key = await deriveBackupKey(password, plan.kdf, fromHex(plan.salt));
    if (key === undefined) throw new Error("no key");
    const file = alice.rt.exportBackup(alice.ctx, plan, key);
    expect(new TextDecoder().decode(file.slice(0, 8))).toBe("OMBACKUP");
    // Nothing readable in the file: neither the messages nor the other person's name.
    const asText = new TextDecoder("latin1").decode(file);
    expect(asText).not.toContain("hello bob");
    expect(asText).not.toContain("Bartholomew");

    // A fresh install (new storage, new identity, a different provider) restores it as read-only history.
    const fresh = await boot(createMemoryKv(), createMemoryProvider(), asProfileId("fresh"));
    await fresh.rt.dispatch({ kind: "CreateIdentityProfile", ctx: fresh.ctx, operationId: op("f-create"), label: "Alice again" });
    const head = fresh.rt.inspectBackup(file);
    expect(head.kdf).toEqual(plan.kdf);
    const key2 = await deriveBackupKey(password, head.kdf, fromHex(head.salt));
    if (key2 === undefined) throw new Error("no key");
    const wrongKey = await deriveBackupKey("not the password at all", head.kdf, fromHex(head.salt));
    if (wrongKey === undefined) throw new Error("no key");
    try {
      await fresh.rt.importBackup(fresh.ctx, file, wrongKey);
      throw new Error("should have refused");
    } catch (e) {
      expect(backupRefusal(e)).toBe("wrong_password");
    }
    expect(await fresh.rt.query({ kind: "GetConversationList", ctx: fresh.ctx })).toEqual([]);
    const altered = file.slice();
    altered[altered.length - 1] = (altered[altered.length - 1] ?? 0) ^ 1;
    await expect(fresh.rt.importBackup(fresh.ctx, altered, key2)).rejects.toSatisfy((e) => backupRefusal(e) === "tampered");
    await expect(fresh.rt.importBackup(fresh.ctx, file.slice(0, file.length - 3), key2)).rejects.toSatisfy((e) => backupRefusal(e) === "truncated");
    expect(await fresh.rt.query({ kind: "GetConversationList", ctx: fresh.ctx })).toEqual([]);

    const summary = await fresh.rt.importBackup(fresh.ctx, file, key2);
    expect(summary).toEqual({ chatsAdded: 1, chatsUpdated: 0, chatsSkipped: 0, messagesAdded: 2 });
    const [chat] = await fresh.rt.query({ kind: "GetConversationList", ctx: fresh.ctx });
    expect(chat).toMatchObject({ displayName: "Bartholomew", relationship: "restored" });
    expect(await timeline(fresh, chat?.id ?? "")).toEqual(["out:hello bob", "in:hi alice"]);
    // It is history only: nothing to send with, nothing to poll, and sending is refused.
    await fresh.rt.dispatch({ kind: "SendMessage", ctx: fresh.ctx, operationId: op("try"), conversationId: asConversationId(chat?.id ?? ""), draft: { text: "as the old me" } });
    expect((await outcome(fresh, "try"))?.kind).toBe("Rejected");
    // And it is durable: a restart over the same storage still has it.
    const again = await boot(fresh.kv, createMemoryProvider(), fresh.id);
    expect(await timeline(again, chat?.id ?? "")).toEqual(["out:hello bob", "in:hi alice"]);
    key.fill(0); key2.fill(0); wrongKey.fill(0);
  }, 120_000);

  it("contact-side recovery: the level changes only by a Core-nonce ChangePrivacyPolicy and survives a restart; the recovery tick commits durably; the new intents are confirmed destructive kinds (ADR-0190)", async () => {
    const a = await boot(createMemoryKv(), createMemoryProvider(), asProfileId("solo"));
    await a.rt.dispatch({ kind: "CreateIdentityProfile", ctx: a.ctx, operationId: op("s-create"), label: "Solo" });
    const setLevel = async (x: typeof a, id: string, policy: "recommended" | "hardened" | "maximum"): Promise<unknown> => {
      await x.rt.dispatch({ kind: "IssueConfirmation", ctx: x.ctx, operationId: op(`${id}-nonce`), intentKind: "ChangePrivacyPolicy", target: policy });
      const view = await x.rt.query({ kind: "GetConfirmation", ctx: x.ctx, operationId: op(`${id}-nonce`) });
      await x.rt.dispatch({ kind: "ChangePrivacyPolicy", ctx: x.ctx, operationId: op(id), policy, confirmation: { nonce: view?.nonce ?? "" } as unknown as ConfirmationToken });
      return outcome(x, id);
    };
    expect(await setLevel(a, "p1", "hardened")).toEqual({ kind: "Committed" });
    // A forged nonce, and a nonce issued for a tightening that is spent after the level moved up, change nothing.
    await a.rt.dispatch({ kind: "ChangePrivacyPolicy", ctx: a.ctx, operationId: op("p-forged"), policy: "recommended", confirmation: { nonce: "00".repeat(16) } as unknown as ConfirmationToken });
    expect(await outcome(a, "p-forged")).toEqual({ kind: "Rejected", reason: "unauthorized" });
    expect(await a.rt.query({ kind: "GetPrivacyLevel", ctx: a.ctx })).toBe("hardened");
    await a.rt.dispatch({ kind: "IssueConfirmation", ctx: a.ctx, operationId: op("p-old"), intentKind: "ChangePrivacyPolicy", target: "hardened" });
    const old = await a.rt.query({ kind: "GetConfirmation", ctx: a.ctx, operationId: op("p-old") });
    expect(await setLevel(a, "p2", "maximum")).toEqual({ kind: "Committed" });
    await a.rt.dispatch({ kind: "ChangePrivacyPolicy", ctx: a.ctx, operationId: op("p-stale"), policy: "hardened", confirmation: { nonce: old?.nonce ?? "" } as unknown as ConfirmationToken });
    expect(await outcome(a, "p-stale")).toEqual({ kind: "Rejected", reason: "conflict" });
    expect(await a.rt.query({ kind: "GetPrivacyLevel", ctx: a.ctx })).toBe("maximum");
    expect(await setLevel(a, "p3", "recommended")).toEqual({ kind: "Committed" });
    expect(await a.rt.query({ kind: "GetPrivacyLevel", ctx: a.ctx })).toBe("recommended");
    // The level is durable: a restart over the same storage reads it back.
    expect(await setLevel(a, "p4", "hardened")).toEqual({ kind: "Committed" });
    const again = await boot(a.kv, createMemoryProvider(), a.id);
    expect(await again.rt.query({ kind: "GetPrivacyLevel", ctx: again.ctx })).toBe("hardened");
    expect(await setLevel(again, "p5", "recommended")).toEqual({ kind: "Committed" });
    await again.rt.recoveryTick(again.ctx, { bootSession: "0a0b", elapsedMs: 1000 });
    await again.rt.dispatch({ kind: "DeclinePeerRecovery", ctx: again.ctx, operationId: op("s-bad"), conversationId: asConversationId("nope"), requestId: "ab", confirmation: { nonce: "forged" } as unknown as ConfirmationToken });
    expect(await outcome(again, "s-bad")).toEqual({ kind: "Rejected", reason: "unauthorized" });
    expect((await again.rt.query({ kind: "GetConversationList", ctx: again.ctx }))).toEqual([]);
  }, 60_000);

});
