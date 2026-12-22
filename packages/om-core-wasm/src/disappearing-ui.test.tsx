// @vitest-environment jsdom
// The disappearing-timer line (ADR-0318 amendment) between two real wasm Cores, on the shipped conversation view: what
// Alice's timer stamps on her messages is what Bob's screen announces. Skipped only if the module is not built.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { asConversationId, asOperationId as op, asProfileId } from "@om/platform-api";
import type { ProfileId } from "@om/platform-api";
import { ConversationView, createActionRegistry } from "@om/ui";
import { testCopy } from "../../om-ui/src/conversations/__fixtures__/copy";
import { createCoreRuntime, instantiateCore } from "./index";
import { createMemoryKv, createMemoryProvider, type MemoryProvider } from "./test-support";

const WASM = join(import.meta.dirname, "../dist/om_wasm.wasm");
afterEach(() => { cleanup(); });

async function boot(provider: MemoryProvider, id: ProfileId) {
  const rt = await createCoreRuntime({ core: await instantiateCore(readFileSync(WASM)), provider, storage: () => createMemoryKv(), home: { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] }, autoDrain: false, retryMs: 0 });
  return { rt, ctx: await rt.openProfile(id), id };
}

describe.skipIf(!existsSync(WASM))("the disappearing-timer line between two real Cores", () => {
  it("tells the receiver where messages start disappearing and where they stop", { timeout: 60_000 }, async () => {
    const provider = createMemoryProvider();
    const a = await boot(provider, asProfileId("alice"));
    const b = await boot(provider, asProfileId("bob"));
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 20; i++) for (const p of [a, b]) await p.rt.flush(p.id);
      for (const p of [a, b]) await p.rt.idle();
    };
    await a.rt.dispatch({ kind: "CreateIdentityProfile", ctx: a.ctx, operationId: op("a-create"), label: "Alice" });
    await b.rt.dispatch({ kind: "CreateIdentityProfile", ctx: b.ctx, operationId: op("b-create"), label: "Bob" });
    await settle();
    await a.rt.dispatch({ kind: "CreateInvite", ctx: a.ctx, operationId: op("invite") });
    await settle();
    const invite = await a.rt.query({ kind: "GetInvite", ctx: a.ctx, operationId: op("invite") });
    await b.rt.dispatch({ kind: "AcceptInvitation", ctx: b.ctx, operationId: op("accept"), link: invite?.link ?? "" });
    await settle();
    const [intro] = await a.rt.query({ kind: "GetIntroductions", ctx: a.ctx });
    if (!intro) throw new Error("no introduction");
    await a.rt.dispatch({ kind: "AcceptIntroduction", ctx: a.ctx, operationId: op("intro"), requestId: intro.id });
    await settle();
    const aConv = asConversationId((await a.rt.query({ kind: "GetConversationList", ctx: a.ctx }))[0]?.id ?? "");
    const bConv = asConversationId((await b.rt.query({ kind: "GetConversationList", ctx: b.ctx }))[0]?.id ?? "");

    let n = 0;
    const send = async (text: string): Promise<void> => {
      await a.rt.dispatch({ kind: "SendMessage", ctx: a.ctx, operationId: op(`send-${String(n++)}`), conversationId: aConv, draft: { text } });
      await settle();
    };
    const timer = async (seconds: number): Promise<void> => {
      await a.rt.dispatch({ kind: "SetDisappearingTimer", ctx: a.ctx, operationId: op(`timer-${String(seconds)}`), conversationId: aConv, seconds });
      await settle();
    };
    await send("plain");
    await timer(3600);
    await send("an hour");
    await send("still an hour");
    await timer(0);
    await send("off again");

    for (const [who, conversationId] of [[b, bConv], [a, aConv]] as const) {
      const { container } = render(<ConversationView services={{ client: who.rt, registry: createActionRegistry({}), ctx: who.ctx }} conversationId={conversationId} copy={testCopy} />);
      await screen.findByText("off again");
      const lines = [...container.querySelectorAll(".om-conv-view__timer-change")].map((p) => p.textContent);
      expect(lines).toEqual(["From here, messages disappear after 3600s", "From here, messages stay"]);
      cleanup();
    }
  });
});
