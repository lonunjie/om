// SPDX-License-Identifier: AGPL-3.0-or-later
// A group delivered through a queue (ADR-0332, ADR-0420 slice 3), end to end: the real Core groups module, the group driver, the real
// provider and queue clients, and the real Worker bundle. Two profiles of one install: the group turns the queue on, and each message
// after that is written to the Beacon once and arrives through the queue.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asConversationId, asOperationId, asProfileId } from "@om/platform-api";
import type { GroupEvent, HomeSummary, ProfileExecutionContext } from "@om/platform-api";
import { createCoreRuntime, instantiateCore, type QueueHost } from "@om/core-wasm";
import { createMemoryKv } from "@om/core-wasm/test-support";
import { createHttpProvider, createMemorySecretStore, createRoomClient, openRoomSocket, parseProviderUrl } from "@om/provider-http";
import { admissionHash, parseDeposit } from "@om/home-wire";
import { providerFetch, startHome, type Home } from "./harness";
import { rand } from "./kit";

const WASM = join(import.meta.dirname, "../../../packages/om-core-wasm/dist/om_wasm_groups.wasm");
const HOME: HomeSummary = { tier: "T1", observers: ["host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin"] };
/** Core names a Beacon by an https address; the host maps it to the local one. */
const BEACON = "https://beacon.test";
const op = asOperationId;
const owner = rand(32);
let home: Home;
beforeAll(async () => { home = await startHome({ vars: { OM_ADMISSION: await admissionHash(owner) } }); }, 120_000);
afterAll(async () => { await home.dispose(); });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until<T>(get: () => T | undefined | Promise<T | undefined>, what: string): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const v = await get();
    if (v !== undefined) return v;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}

describe.skipIf(!existsSync(WASM))("a group on a queue", () => {
  it("writes each message once to the Beacon, and the others read it there", async () => {
    const config = parseProviderUrl(home.url, { allowLoopbackHttp: true });
    if (!config) throw new Error("url");
    const calls = { create: 0, register: 0, append: 0, pushed: 0, rotate: 0, revoke: 0, ring: 0 };
    let open = true; // the app is on screen
    let sockets = 0;
    let full = false; // the Beacon refuses writes
    const queue: QueueHost = {
      ownBeacon: () => Promise.resolve(BEACON),
      client: () => {
        const c = createRoomClient({ config, fetch: providerFetch(home), admission: owner });
        return Promise.resolve({
          ...c,
          create: (...a) => { calls.create++; return c.create(...a); },
          register: (...a) => { calls.register++; return c.register(...a); },
          append: (...a) => { calls.append++; return full ? Promise.resolve({ ok: false as const, failure: { kind: "home" as const, name: "quota" as const, retryable: true, retryAfterSeconds: 1 } }) : c.append(...a); },
          rotate: (...a) => { calls.rotate++; return c.rotate(...a); },
          revoke: (...a) => { calls.revoke++; return c.revoke(...a); },
          ring: (...a) => { calls.ring++; return c.ring(...a); },
        });
      },
      socket: (_url, room, read, on) => {
        const s = openRoomSocket({ base: config.baseUrl, webSocket: (u, p) => new WebSocket(u, p), room, read, on: { ...on, item: (i) => { calls.pushed++; on.item(i); } } });
        sockets++;
        return { close: () => { sockets--; s.close(); } };
      },
      active: () => open,
    };
    const inner = createHttpProvider({ config, secrets: createMemorySecretStore(), allowLoopbackHttp: true, admission: owner });
    let rings = 0;
    // A doorbell is the one delivery that ends within a day; a message is kept for longer.
    const isRing = (hex: string): boolean => { try { const v = parseDeposit(Uint8Array.from(Buffer.from(hex, "hex"))); return v.kind === "sealed" && v.expiresAt <= Date.now() / 1000 + 86_400; } catch { return false; } };
    const provider: typeof inner = { ...inner, poll: async (...a) => { const got = await inner.poll(...a); rings += got.filter((i) => isRing(i.bytes)).length; return got; } };
    const kvs = new Map([["alice", createMemoryKv()], ["bob", createMemoryKv()]]);
    const core = await instantiateCore(readFileSync(WASM));
    const rt = await createCoreRuntime({ core, provider, storage: (id) => kvs.get(id) ?? createMemoryKv(), home: HOME, pollMs: 200, retryMs: 300, largeRooms: true, groupDriver: { retryMs: 300, queue } });
    const events: GroupEvent[] = [];
    rt.groups.onEvents?.((_p, e) => { events.push(...e); });
    const a = await rt.openProfile(asProfileId("alice"));
    const b = await rt.openProfile(asProfileId("bob"));
    await rt.dispatch({ kind: "CreateIdentityProfile", ctx: a, operationId: op("a-create"), label: "Alice" });
    await rt.dispatch({ kind: "CreateIdentityProfile", ctx: b, operationId: op("b-create"), label: "Bob" });
    await rt.dispatch({ kind: "CreateInvite", ctx: a, operationId: op("a-invite") });
    const invite = await until(async () => (await rt.query({ kind: "GetInvite", ctx: a, operationId: op("a-invite") })) ?? undefined, "invite");
    await sleep(1000); // the invite is published after the step that made it
    await rt.dispatch({ kind: "AcceptInvitation", ctx: b, operationId: op("b-accept"), link: invite.link });
    const intro = await until(async () => (await rt.query({ kind: "GetIntroductions", ctx: a }))[0], "introduction");
    await rt.dispatch({ kind: "AcceptIntroduction", ctx: a, operationId: op("a-intro"), requestId: intro.id });
    const conv = await until(async () => (await rt.query({ kind: "GetConversationList", ctx: a }))[0], "conversation");

    const made = await until(async () => {
      const r = await rt.groups.do(a, { kind: "create", name: "Big", relationshipIds: [asConversationId(conv.id)] });
      return r.ok ? r : undefined;
    }, "group");
    expect(made.ok).toBe(true);
    const inv = await until(() => rt.groups.invites(b).find((i) => i.dir === "incoming"), "group invite");
    await rt.groups.do(b, { kind: "accept", inviteId: inv.id });
    const id = await until(() => rt.groups.list(b)[0]?.conversationId, "joined");
    await until(() => (rt.groups.get(a, id)?.summary.members === 2 ? true : undefined), "admitted");
    const texts = (ctx: ProfileExecutionContext): string[] => rt.groups.messages(ctx, id).map((m) => m.text);
    const say = async (ctx: ProfileExecutionContext, text: string): Promise<void> => {
      await until(async () => ((await rt.groups.do(ctx, { kind: "send_text", conversationId: id, text })).ok ? true : undefined), `send ${text}`);
    };
    await say(a, "direct");
    await until(() => (texts(b).includes("direct") ? true : undefined), "direct message");
    expect(calls).toEqual({ create: 0, register: 0, append: 0, pushed: 0, rotate: 0, revoke: 0, ring: 0 });

    const on = await rt.groups.do(a, { kind: "group_delivery", conversationId: id, on: true });
    expect(on).toMatchObject({ ok: true });
    await until(() => (calls.register >= 2 ? true : undefined), "both registered");
    // What the screens show: where the group goes, and who may change it.
    expect(rt.groups.get(a, id)).toMatchObject({ delivery: BEACON, canManageDelivery: true, devices: 2 });
    await until(() => (rt.groups.get(b, id)?.delivery === BEACON ? true : undefined), "the member sees the Beacon");
    expect(rt.groups.get(b, id)?.canManageDelivery).toBe(false);

    await say(a, "once for all");
    await until(() => (texts(b).includes("once for all") ? true : undefined), "queued message");
    await say(b, "heard");
    await until(() => (texts(a).includes("heard") ? true : undefined), "queued reply");
    expect(calls.create).toBe(1);
    expect(calls.append).toBeGreaterThanOrEqual(2);
    expect(calls.pushed).toBeGreaterThanOrEqual(2);
    const down = (): unknown[] => events.filter((e) => e.kind === "delivery_down").map((e) => ({ down: e.down, waiting: e.waiting }));
    expect(down()).toEqual([]);

    // ADR-0332 rule 5: a Beacon that refuses writes: the message goes to each device instead, and the app is told.
    full = true;
    await say(a, "the long way");
    await until(() => (texts(b).includes("the long way") ? true : undefined), "fallback");
    expect(down()).toEqual([{ down: true, waiting: false }]);
    full = false;
    await sleep(1100); // the time the refusal asked for
    await say(a, "back");
    await until(() => (texts(b).includes("back") ? true : undefined), "queued again");
    await until(() => (down().length === 2 ? true : undefined), "up again");
    expect(down()[1]).toEqual({ down: false, waiting: false });

    // ADR-0332 rule 6: off until chosen. Bob chooses it, closes the app, and a message rings his own mailbox.
    expect(rt.groups.get(b, id)?.alerts).toBe(false);
    expect(calls.ring).toBe(0);
    expect((await rt.groups.do(b, { kind: "group_alerts", conversationId: id, on: true })).ok).toBe(true);
    await until(() => (calls.ring >= 1 ? true : undefined), "route given");
    expect(rt.groups.get(b, id)?.alerts).toBe(true);
    expect(rings).toBe(0);
    open = false;
    await until(() => (sockets === 0 ? true : undefined), "sockets closed");
    await sleep(500); // the Beacon hears of the close
    await say(a, "while you were away");
    await until(() => (rings > 0 ? true : undefined), "doorbell");
    open = true;
    await until(() => (texts(b).includes("while you were away") ? true : undefined), "read after opening");
    expect(texts(b).filter((t) => t === "while you were away")).toHaveLength(1);

    // A removal replaces the capability and shuts the removed device's pair out.
    const other = rt.groups.get(a, id)?.people.find((m) => !m.you);
    if (!other) throw new Error("no member");
    expect((await rt.groups.do(a, { kind: "remove", conversationId: id, account: other.account })).ok).toBe(true);
    await until(() => (calls.rotate >= 1 && calls.revoke >= 1 ? true : undefined), "rotated and revoked");
    rt.dispose();
  }, 90_000);
});
