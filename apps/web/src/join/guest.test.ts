import { describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { admissionHash, encode, map, toBase64Url } from "@om/home-wire";
import { GROUP_POOL_SIZE, GUEST_BAR_AFTER_MS, GUEST_SEND_WAITS_AFTER_MS, groupLinkHost, groupPassesFor, guestStage, inviteBeacon, joinOnBeacon, noteGuestClosing, readGuest, redeemPass, releaseGuestPlace, topUpGroupPasses, writeGuest } from "./guest";
import { adoptAdmission, createIndexedDbSecretStore, createMemorySecretStore, pendingAdmissionHash, readAdmission } from "@om/provider-http";

const tokenFor = (uri: string): string => toBase64Url(Uint8Array.from([...new Uint8Array(48).fill(7), ...encode([map([[0, uri]])])]));

describe("guest joining (ADR-0354)", () => {
  it("reads the inviter's service out of an invite, and only an https address", () => {
    expect(inviteBeacon(tokenFor("https://om-relay.example.workers.dev"))).toBe("https://om-relay.example.workers.dev");
    expect(inviteBeacon(tokenFor("http://evil.example"))).toBeNull();
    expect(inviteBeacon("not-a-token")).toBeNull();
    expect(inviteBeacon(toBase64Url(new Uint8Array(48)))).toBeNull();
  });

  it("an invite from a full or unreachable service never shows a raw error", async () => {
    const answer = (status: number): typeof fetch => (() => Promise.resolve(new Response(null, { status })));
    expect(await redeemPass("https://b.example", "p", "h", answer(200))).toBe("ok");
    for (const s of [401, 409, 410, 429, 507]) expect(await redeemPass("https://b.example", "p", "h", answer(s))).toBe("full");
    expect(await redeemPass("https://b.example", "p", "h", answer(503))).toBe("unavailable");
    expect(await redeemPass("https://b.example", "p", "h", (() => Promise.reject(new Error("offline"))))).toBe("unavailable");
  });

  it("the bar comes after one hour and sending waits after a day; a finished person sees neither", () => {
    const g = { beacon: "https://b.example", since: 1_000_000, name: "A" };
    expect(guestStage(g, g.since + GUEST_BAR_AFTER_MS - 1)).toBe("none");
    expect(guestStage(g, g.since + GUEST_BAR_AFTER_MS)).toBe("none"); // an hour of use, but nobody has written back yet
    expect(guestStage({ ...g, replyAt: g.since + 5 }, g.since + GUEST_BAR_AFTER_MS - 1)).toBe("none"); // a reply, but not yet an hour
    expect(guestStage({ ...g, replyAt: g.since + 5 }, g.since + GUEST_BAR_AFTER_MS)).toBe("bar");
    expect(guestStage(g, g.since + GUEST_SEND_WAITS_AFTER_MS)).toBe("send_waits");
    expect(guestStage(null, g.since + GUEST_SEND_WAITS_AFTER_MS * 9)).toBe("none");
  });
});

describe("redeemPass against a Beacon that predates guest places", () => {
  it("treats an unknown route (404) as full, so the person goes to normal setup", async () => {
    const f = (() => Promise.resolve(new Response("not found", { status: 404 }))) as unknown as typeof fetch;
    expect(await redeemPass("https://old.example", "A".repeat(32), "ab".repeat(32), f)).toBe("full");
  });

  it("keeps the closing time the inviter's service announced, only for that service, earliest first (R-266)", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
    expect(noteGuestClosing("https://b.example", 1_800_000_000, store)).toBe(false); // not a guest
    writeGuest({ beacon: "https://b.example", since: 1, name: "A" }, store);
    expect(noteGuestClosing("https://other.example", 1_800_000_000, store)).toBe(false); // the person's own service, or another
    expect(noteGuestClosing("https://b.example", 1_800_000_000, store)).toBe(true);
    expect(noteGuestClosing("https://b.example", 1_900_000_000, store)).toBe(false);
    expect(noteGuestClosing("https://b.example", 1_700_000_000, store)).toBe(true);
    expect(readGuest(store)?.closesAt).toBe(1_700_000_000);
    expect(noteGuestClosing("https://b.example", Number.NaN, store)).toBe(false);
  });

  it("leaving after the move tells the inviter's service the person moved (PC-D06)", async () => {
    const secrets = createMemorySecretStore();
    const seen: string[] = [];
    const doFetch = ((url: string) => { seen.push(url); return Promise.resolve(new Response(null, { status: 204 })); }) as unknown as typeof fetch;
    // without a secret for that service nothing is sent
    await releaseGuestPlace({ indexedDB: undefined as unknown as IDBFactory, fetch: doFetch }, secrets, "https://b.example");
    expect(seen).toEqual([]);
    await pendingAdmissionHash(secrets);
    expect(await adoptAdmission(secrets, "https://b.example")).toBe(true);
    await releaseGuestPlace({ indexedDB: undefined as unknown as IDBFactory, fetch: doFetch }, secrets, "https://b.example");
    expect(seen).toEqual(["https://b.example/v1/sponsorship/self?moved=1"]);
  });
});


describe("the secret a guest place is made with", () => {
  it("is never the one of a Beacon the person is setting up, nor another inviter's, and a lost answer asks again with the same one", async () => {
    const indexedDB = new IDBFactory();
    const secrets = createIndexedDbSecretStore(indexedDB);
    const own = await pendingAdmissionHash(secrets); // shown to the person, and perhaps already deployed
    const sent: string[] = [];
    let lost = true;
    const fetch = ((_: string, init: RequestInit) => {
      sent.push((JSON.parse(init.body as string) as { admission_hash: string }).admission_hash);
      return lost ? Promise.reject(new TypeError("offline")) : Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof globalThis.fetch;
    const env = { indexedDB, fetch };
    expect(await joinOnBeacon(env, "https://a.example", "p")).toBe("unavailable");
    lost = false;
    expect(await joinOnBeacon(env, "https://b.example", "p")).toBe("joined");
    expect(await joinOnBeacon(env, "https://a.example", "p")).toBe("joined");
    expect(sent[2]).toBe(sent[0]);
    expect(new Set([own, ...sent]).size).toBe(3);
    expect(await admissionHash((await readAdmission(secrets, "https://a.example")) ?? new Uint8Array(0))).toBe(sent[0]);
    expect(await admissionHash((await readAdmission(secrets, "https://b.example")) ?? new Uint8Array(0))).toBe(sent[1]);
    expect(await pendingAdmissionHash(secrets)).toBe(own); // their own setup goes on as before
  });
});

describe("guest places on a group link (ADR-0453)", () => {
  const beacon = "https://b.example";
  const groupLink = (service: string, name: string): string => `om:group/${toBase64Url(Uint8Array.from(encode(map([[0, 1], [3, [service]], [4, name]]))))}`;

  it("reads the sharer's service and the group's name, without direction characters", () => {
    expect(groupLinkHost(groupLink(`${beacon}/`, "Trail \u202ecrew"))).toEqual({ beacon, name: "Trail crew" });
    expect(groupLinkHost(groupLink("http://evil.example/", "x"))).toBeNull();
    expect(groupLinkHost("om:group/not-cbor")).toBeNull();
  });

  it("keeps five places for links of the own service, and renews one for each guest who joins", async () => {
    const indexedDB = new IDBFactory();
    const secrets = createIndexedDbSecretStore(indexedDB);
    await pendingAdmissionHash(secrets);
    expect(await adoptAdmission(secrets, beacon)).toBe(true);
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
    let minted = 0;
    const guests: { redeemed_at: number }[] = [];
    const fetch = ((url: string) => Promise.resolve(new Response(JSON.stringify(url.endsWith("/guests") ? guests : { pass: String(++minted).padStart(32, "0") }), { status: 200 }))) as unknown as typeof globalThis.fetch;
    let now = 1_000_000_000_000;
    const env = { baseUrl: beacon, indexedDB, fetch, store, now: () => now };
    await topUpGroupPasses(env);
    expect(minted).toBe(GROUP_POOL_SIZE);
    await topUpGroupPasses(env);
    expect(minted).toBe(GROUP_POOL_SIZE);
    const link = groupLink(`${beacon}/`, "g");
    expect(groupPassesFor(link, false, store, now)).toHaveLength(GROUP_POOL_SIZE);
    expect(groupPassesFor(groupLink("https://other.example/", "g"), false, store, now)).toEqual([]);
    now += 60_000;
    guests.push({ redeemed_at: now / 1000 });
    await topUpGroupPasses(env);
    expect(minted).toBe(GROUP_POOL_SIZE + 1);
    expect(groupPassesFor(link, false, store, now)[0]).toBe(String(minted).padStart(32, "0"));
    expect(groupPassesFor(link, false, store, now)).toHaveLength(GROUP_POOL_SIZE);
  });
});
