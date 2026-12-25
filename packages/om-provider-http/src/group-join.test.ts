// SPDX-License-Identifier: MPL-2.0
// Joining a running group call over the real provider (ADR-0383): `poll` answers nothing both for an empty mailbox and for a
// request that failed, so the join asks with `drain`, which tells them apart.
import { describe, expect, it } from "vitest";
import { decodeDrainRequest, encodeDrainResponse, encodeHomeError, HomeError, toHex } from "@om/home-wire";
import { createGroupDriver, type GroupCore } from "@om/core-wasm";
import { asGroupId, asProfileId, captureProfileContext, type EncryptedKv, type GroupStep } from "@om/platform-api";
import { createHomesProvider, createHttpProvider, createMemorySecretStore, parseProviderUrl, type HttpProvider } from "./index";

const ctx = captureProfileContext(asProfileId("p1"), "g1" as never);
const ok: GroupStep = { ok: true, events: [], out: [] };
const MAILBOX = "ab".repeat(16);
const CBOR = { "content-type": "application/cbor" };
const cbor = (body: Uint8Array, status = 200): Response => new Response(body as BodyInit, { status, headers: CBOR });
const page = (items: { seq: number; id: Uint8Array; bytes: Uint8Array }[] = [], next?: Uint8Array): Response => cbor(encodeDrainResponse({ items, ...(next === undefined ? {} : { next }) }));
const waiting = { seq: 1, id: new Uint8Array(16).fill(1), bytes: new Uint8Array([7]) };

type Answer = () => Response | Promise<Response>;
const broken: Record<string, Answer> = {
  "no network": () => Promise.reject(new TypeError("down")),
  "a server error": () => new Response("busy", { status: 503 }),
  "a refusal to answer now": () => cbor(encodeHomeError(new HomeError("retryable")), 503),
};
/** What a sign-in page of a public network says to everything: 200, and not an answer of a Home. */
const portal: Answer = () => new Response("<html></html>", { status: 200 });

interface Answers { queue: Answer; drain: (after: number) => Response | Promise<Response> }

/** A Home whose queue creation and drain answer what the test says. */
function home(baseUrl = "https://home.example"): { p: HttpProvider; answer: Answers } {
  const answer: Answers = { queue: () => new Response(null, { status: 201 }), drain: () => page() };
  const config = parseProviderUrl(baseUrl);
  if (!config) throw new Error("bad url");
  const p = createHttpProvider({
    config, secrets: createMemorySecretStore(), timeoutMs: 1000, webSocket: false,
    fetch: async (i, init) => {
      const url = typeof i === "string" ? i : i instanceof URL ? i.href : i.url;
      if (url.endsWith("/v1/relay/queues")) return answer.queue();
      if (url.endsWith("/v1/relay/drain")) return answer.drain(decodeDrainRequest(new Uint8Array(await new Response(init?.body).arrayBuffer())).after ?? 0);
      return new Response(null, { status: 404 });
    },
  });
  return { p, answer };
}

/** The group driver over `provider`, with a Core that only counts the joins it is asked for and what it received before them. */
function driver(provider: HttpProvider, relayUri = "https://home.example/") {
  const received: string[] = [];
  const joins: number[] = [];
  const step = (): Promise<GroupStep> => Promise.resolve(ok);
  const core = {
    available: () => true,
    do: () => { joins.push(received.length); return step(); },
    settle: step, lanePump: step, outbox: () => [], laneFlush: () => Promise.resolve({ ok: true, moved: false }),
    routesExpire: () => Promise.resolve([]), queueRetires: () => Promise.resolve([]), pendingLarge: () => [],
    status: () => ({ mailboxes: [{ mailbox: MAILBOX, relayUri }], routeOwed: [], outbox: 0, pending: 0, laneOut: 0, laneLost: 0 }),
    frameReceive: (_c: unknown, wrapper: string) => { received.push(wrapper); return step(); },
  } as unknown as GroupCore;
  const kept = new Map<string, Uint8Array>();
  const kv = {
    get: (k: string) => Promise.resolve({ ok: true, value: kept.get(k) }),
    put: (k: string, v: Uint8Array) => { kept.set(k, v); return Promise.resolve({ ok: true }); },
  } as unknown as EncryptedKv;
  const d = createGroupDriver({ core, provider, storage: () => kv, contextFor: () => ctx, topUp: () => Promise.resolve(), retryMs: 0 });
  return { d, joins, join: () => d.do(ctx, { kind: "join_call", conversationId: asGroupId("aa"), callId: "11".repeat(16) }) };
}

describe("a failed read of a mailbox is no answer", () => {
  for (const [name, fail] of Object.entries(broken)) {
    it(`${name}: poll says nothing waits, as before, and drain says it could not tell`, async () => {
      const { p, answer } = home();
      const works = answer.queue;
      answer.queue = fail;
      expect(await p.drain(MAILBOX, 0)).toEqual({ items: [], complete: false });
      expect(await p.poll(MAILBOX, 0)).toEqual([]);
      answer.queue = works;
      answer.drain = fail;
      expect(await p.drain(MAILBOX, 0)).toEqual({ items: [], complete: false });
      expect(await p.poll(MAILBOX, 0)).toEqual([]);
      answer.drain = () => page();
      expect(await p.drain(MAILBOX, 0)).toEqual({ items: [], complete: true });
    });
  }

  for (const [name, fail] of Object.entries({ ...broken, "a sign-in page": portal })) {
    it(`${name}: the join is refused as unavailable, and works when tried again after the Home answers`, async () => {
      const { p, answer } = home();
      const works = answer.queue;
      const t = driver(p);
      answer.queue = fail;
      answer.drain = fail;
      expect(await t.join()).toEqual({ ok: false, refused: "unavailable" });
      answer.queue = works;
      expect(await t.join()).toEqual({ ok: false, refused: "unavailable" });
      expect(t.joins).toEqual([]);
      answer.drain = (after) => page(after < 1 ? [waiting] : []);
      expect(await t.join()).toMatchObject({ ok: true });
      expect(t.joins).toEqual([1]); // what waited came first
      await t.d.idle();
      t.d.dispose();
    });
  }

  it("does not take a page that is not a Home's for an empty mailbox", async () => {
    const { p, answer } = home();
    answer.drain = portal;
    expect(await p.drain(MAILBOX, 0)).toEqual({ items: [], complete: false });
    expect(await p.poll(MAILBOX, 0)).toEqual([]);
  });

  it("keeps what came before a page that failed", async () => {
    const { p, answer } = home();
    const next = new Uint8Array(8);
    next[7] = 1;
    answer.drain = (after) => (after === 0 ? page([waiting], next) : Promise.reject(new TypeError("down")));
    const items = [{ seq: 1, bytes: toHex(waiting.bytes) }];
    expect(await p.drain(MAILBOX, 0)).toEqual({ items, complete: false });
    expect(await p.poll(MAILBOX, 0)).toEqual(items);
  });

  it("asks the Home that holds the mailbox when the person has several", async () => {
    const a = home("https://a.example");
    const b = home("https://b.example");
    const t = driver(createHomesProvider([a.p, b.p]), "https://b.example/");
    b.answer.drain = () => Promise.reject(new TypeError("down"));
    expect(await t.join()).toEqual({ ok: false, refused: "unavailable" });
    b.answer.drain = () => page();
    expect(await t.join()).toMatchObject({ ok: true });
    await t.d.idle();
    t.d.dispose();
  });
});
