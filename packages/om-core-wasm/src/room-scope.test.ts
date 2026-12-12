// Room topics, services and bridges as the engineering client exposes them (ADR-0303 slice 4): two real engineering Cores with OpenMLS
// over the in-memory carriage. What one member changes, the other reads from its own Core once the frame arrives. Needs
// `pnpm --filter @om/core-wasm build:wasm:scope`; skipped, loudly, only if absent.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asConversationId, asGroupId, asOperationId, asProfileId } from "@om/platform-api";
import type { ConversationId, HomeSummary, ProfileExecutionContext, ProfileId } from "@om/platform-api";
import { createCoreRuntime, instantiateCore } from "./index";
import type { WasmCoreClient } from "./index";
import { createMemoryKv, createMemoryProvider } from "./test-support";
import type { Provider } from "./types";

const SCOPE = join(import.meta.dirname, "../dist/om_wasm_scope.wasm");
const GROUPS = join(import.meta.dirname, "../dist/om_wasm_groups.wasm");
const HOME: HomeSummary = { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] };
const op = asOperationId;
if (!existsSync(SCOPE)) console.warn("om_wasm_scope.wasm not built: run `pnpm --filter @om/core-wasm build:wasm:scope`; skipping the Room scope suite");

interface Boot { rt: WasmCoreClient; ctx: ProfileExecutionContext; id: ProfileId }

async function boot(provider: Provider, id: ProfileId, roomScope: boolean, file = SCOPE): Promise<Boot> {
  const core = await instantiateCore(readFileSync(file));
  const rt = await createCoreRuntime({ core, provider, storage: () => createMemoryKv(), home: HOME, autoDrain: false, retryMs: 0, groupDriver: { retryMs: 0 }, ...(roomScope ? { roomScope: true } : {}) });
  return { rt, ctx: await rt.openProfile(id), id };
}
async function settle(...ps: Boot[]): Promise<void> {
  for (let i = 0; i < 20; i++) for (const p of ps) await p.rt.flush(p.id);
  for (const p of ps) await p.rt.idle();
}
async function connect(): Promise<{ alice: Boot & { rel: ConversationId }; bob: Boot }> {
  const provider = createMemoryProvider();
  const a = await boot(provider, asProfileId("alice"), true);
  const b = await boot(provider, asProfileId("bob"), true);
  await a.rt.dispatch({ kind: "CreateIdentityProfile", ctx: a.ctx, operationId: op("a-create"), label: "Alice" });
  await b.rt.dispatch({ kind: "CreateIdentityProfile", ctx: b.ctx, operationId: op("b-create"), label: "Bob" });
  await settle(a, b);
  await a.rt.dispatch({ kind: "CreateInvite", ctx: a.ctx, operationId: op("a-invite") });
  await settle(a, b);
  const invite = await a.rt.query({ kind: "GetInvite", ctx: a.ctx, operationId: op("a-invite") });
  if (!invite) throw new Error("no invite");
  await b.rt.dispatch({ kind: "AcceptInvitation", ctx: b.ctx, operationId: op("b-accept"), link: invite.link });
  await settle(a, b);
  const [intro] = await a.rt.query({ kind: "GetIntroductions", ctx: a.ctx });
  if (!intro) throw new Error("no introduction");
  await a.rt.dispatch({ kind: "AcceptIntroduction", ctx: a.ctx, operationId: op("a-intro"), requestId: intro.id });
  await settle(a, b);
  const [ac] = await a.rt.query({ kind: "GetConversationList", ctx: a.ctx });
  if (!ac) throw new Error("no conversation");
  return { alice: { ...a, rel: asConversationId(ac.id) }, bob: b };
}

describe.skipIf(!existsSync(SCOPE))("Room topics, services and bridges on the engineering client (ADR-0303 slice 4)", () => {
  it("one member's topic and its status change reach the other member's own Core", async () => {
    const { alice, bob } = await connect();
    expect((await alice.rt.groups.do(alice.ctx, { kind: "create", name: "Workshop", relationshipIds: [alice.rel] })).ok).toBe(true);
    await settle(alice, bob);
    const [inv] = bob.rt.groups.invites(bob.ctx);
    expect((await bob.rt.groups.do(bob.ctx, { kind: "accept", inviteId: inv?.id ?? "" })).ok).toBe(true);
    await settle(alice, bob);
    const conv = asGroupId(alice.rt.groups.list(alice.ctx)[0]?.conversationId ?? "");
    const topics = (p: Boot) => p.rt.groups.topics?.(p.ctx, conv) ?? null;
    expect(topics(bob)).toEqual([]);
    expect(bob.rt.groups.scope?.(bob.ctx, conv)).toEqual([]);

    expect((await alice.rt.groups.do(alice.ctx, { kind: "create_topic", conversationId: conv, title: "Planning" })).ok).toBe(true);
    await settle(alice, bob);
    const seen = topics(bob);
    expect(seen?.map((t) => [t.title, t.status])).toEqual([["Planning", 1]]);
    expect(seen?.[0]?.canManage).toBe(false); // Bob is a member: renaming or closing another's topic needs room.manage_topics
    expect(topics(alice)?.[0]?.canManage).toBe(true);

    expect((await alice.rt.groups.do(alice.ctx, { kind: "set_topic_status", conversationId: conv, topicId: seen?.[0]?.id ?? "", status: 2 })).ok).toBe(true);
    await settle(alice, bob);
    expect(topics(bob)?.map((t) => t.status)).toEqual([2]);
    // Core refuses what Bob may not do, before anything is sent.
    expect(await bob.rt.groups.do(bob.ctx, { kind: "set_topic_status", conversationId: conv, topicId: seen?.[0]?.id ?? "", status: 3 })).toMatchObject({ ok: false });
  }, 60_000);

  it("a client not started for the engineering build has neither view, even over the engineering module", async () => {
    const plain = await boot(createMemoryProvider(), asProfileId("p"), false);
    expect("topics" in plain.rt.groups).toBe(false);
    expect("scope" in plain.rt.groups).toBe(false);
  });

  it.skipIf(!existsSync(GROUPS))("over a release groups module, even an older one without the queries, the views read empty", async () => {
    const r = await boot(createMemoryProvider(), asProfileId("r"), true, GROUPS);
    await r.rt.dispatch({ kind: "CreateIdentityProfile", ctx: r.ctx, operationId: op("r-create"), label: "R" });
    await settle(r);
    expect(r.rt.groups.topics?.(r.ctx, asGroupId("00".repeat(16)))).toEqual([]);
    expect(r.rt.groups.scope?.(r.ctx, asGroupId("00".repeat(16)))).toEqual([]);
  });
});
