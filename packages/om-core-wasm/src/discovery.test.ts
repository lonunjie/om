// SPDX-License-Identifier: MPL-2.0
// Discovery by address (ADR-0290) through the real Core build: publish, look up, see who answered, request, accept.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { asOperationId, asProfileId } from "@om/platform-api";
import type { HomeSummary } from "@om/platform-api";
import { createCoreRuntime, instantiateCore } from "./index";
import { createMemoryKv, createMemoryProvider, TEST_RELAY_URI } from "./test-support";

const wasm = join(import.meta.dirname, "../dist/om_wasm.wasm");
const home: HomeSummary = { tier: "T1", observers: [], migrationAvailable: true, clientOriginChoice: [] };
const op = asOperationId;

it("an address is published, found at another domain and becomes a contact; a name nobody has is not found", async () => {
  const provider = createMemoryProvider();
  async function boot(name: string) {
    const id = asProfileId(name);
    const kv = createMemoryKv();
    const core = await instantiateCore(readFileSync(wasm));
    const rt = await createCoreRuntime({ core, provider, storage: () => kv, home, autoDrain: false });
    const ctx = await rt.openProfile(id);
    await rt.dispatch({ kind: "CreateIdentityProfile", ctx, operationId: op("create"), label: name });
    return { rt, ctx, id };
  }
  const a = await boot("Alice");
  const b = await boot("Bob");
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) { await a.rt.flush(a.id); await b.rt.flush(b.id); }
  };
  const outcome = async (rt: typeof a.rt, ctx: typeof a.ctx, id: string) => new Promise((resolve) => { const u = rt.observe(ctx, op(id), (o) => { resolve(o); queueMicrotask(u); }); });

  expect(await a.rt.query({ kind: "CheckAddress", ctx: a.ctx, text: " Alice@Example.ORG " })).toEqual({ address: "alice@example.org" });
  expect(await a.rt.query({ kind: "CheckAddress", ctx: a.ctx, text: "аlice@example.org" })).toMatchObject({ error: "mixed_script" });

  await a.rt.dispatch({ kind: "PublishAddress", ctx: a.ctx, operationId: op("publish"), name: "alice", domain: "example.org" });
  await settle();
  const [mine] = await a.rt.query({ kind: "GetAddresses", ctx: a.ctx });
  if (!mine) throw new Error("no address");
  expect(mine.address).toBe("alice@example.org");
  expect(mine.directory).toBe(TEST_RELAY_URI.replace(/\/$/, ""));
  // example.org is not the Home's own host, so its owner has to serve this document; the test host serves it here.
  if (mine.wellKnown === undefined) throw new Error("no well-known line");
  provider.setWellKnown("example.org", mine.wellKnown);

  await b.rt.dispatch({ kind: "FindAddress", ctx: b.ctx, operationId: op("find"), address: "alice@example.org" });
  await settle();
  expect(await outcome(b.rt, b.ctx, "find")).toEqual({ kind: "Committed" });
  const found = await b.rt.query({ kind: "GetAddressLookup", ctx: b.ctx, operationId: op("find") });
  expect(found).toMatchObject({ address: "alice@example.org", label: "Alice", keyChanged: false });
  expect(await a.rt.query({ kind: "GetIntroductions", ctx: a.ctx })).toEqual([]); // a lookup tells Alice nothing

  await b.rt.dispatch({ kind: "RequestContactByAddress", ctx: b.ctx, operationId: op("ask"), lookupOperationId: op("find") });
  await settle();
  const [intro] = await a.rt.query({ kind: "GetIntroductions", ctx: a.ctx });
  if (!intro) throw new Error("no introduction");
  await a.rt.dispatch({ kind: "AcceptIntroduction", ctx: a.ctx, operationId: op("accept"), requestId: intro.id });
  await settle();
  expect(await a.rt.query({ kind: "GetConversationList", ctx: a.ctx })).toHaveLength(1);
  expect(await b.rt.query({ kind: "GetConversationList", ctx: b.ctx })).toHaveLength(1);

  await b.rt.dispatch({ kind: "FindAddress", ctx: b.ctx, operationId: op("find2"), address: "carol@example.org" });
  await settle();
  expect(await outcome(b.rt, b.ctx, "find2")).toEqual({ kind: "Rejected", reason: "not_found" });

  // Taking the address down closes it: the same lookup now finds nobody.
  await a.rt.dispatch({ kind: "RevokeInvite", ctx: a.ctx, operationId: op("down"), inviteId: mine.operationId });
  await settle();
  expect(await a.rt.query({ kind: "GetAddresses", ctx: a.ctx })).toEqual([]);
  await b.rt.dispatch({ kind: "FindAddress", ctx: b.ctx, operationId: op("find3"), address: "alice@example.org" });
  await settle();
  expect(await outcome(b.rt, b.ctx, "find3")).toMatchObject({ kind: "Rejected" });
});
