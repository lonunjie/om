import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { createHomeSettings } from "./homeSettings";
import { ADMISSION_HEADER, MEDIA_SETTINGS_PATH, admissionHash, toBase64Url } from "@om/home-wire";
import { adoptAdmission, createIndexedDbSecretStore, pendingAdmissionHash, readAdmission } from "@om/provider-http";
import { addBackupHome, createHomesProviderFor, resolveHomeSet, resolveProviderChoice, saveRelayUrl, type ProviderEnv } from "./providerConfig";

const doc = { schema_version: 1, provider_id: "test-home", provider_kinds: ["relay"], durability_class: "durable", features: [], api_versions: ["1"], health: "healthy" };
const urlOf = (i: RequestInfo | URL): string => (typeof i === "string" ? i : i instanceof URL ? i.href : i.url);
const homeFetch = (log: string[]): typeof fetch => (i) => {
  log.push(urlOf(i));
  return Promise.resolve(new Response(JSON.stringify(doc), { status: 200, headers: { "content-type": "application/json" } }));
};

describe("Settings > Your Home over the real configuration", () => {
  it("probes only after the address passes the URL rules, and only the public capabilities document", async () => {
    const urls: string[] = [];
    const env = { indexedDB: new IDBFactory(), fetch: homeFetch(urls) };
    const s = createHomeSettings({ env, choice: null, provider: null, reconnect: () => undefined });
    for (const [bad, reason] of [["http://home.example", "not_https"], ["https://u:p@home.example", "credentials"], ["https://home.example/?c=1", "query_or_fragment"], ["nope", "malformed"]] as const) {
      expect(await s.probe(bad)).toEqual({ kind: "invalid_url", reason });
    }
    expect(urls).toEqual([]); // nothing was requested for an unacceptable address
    expect(await s.probe(" https://home.example/ ")).toEqual({ kind: "ok", baseUrl: "https://home.example", providerId: "test-home", health: "healthy", admission: false, devices: false, calls: false, files: false });
    expect(urls).toEqual(["https://home.example/.well-known/om-provider-capabilities"]);
  });

  it("saving stores a choice that wins over the build default; clearing returns to the default; a bad address is refused", async () => {
    const env = { indexedDB: new IDBFactory(), buildUrl: "https://default.example" };
    const reconnect = vi.fn();
    const s = createHomeSettings({ env, choice: { config: { baseUrl: "https://default.example" }, source: "default" }, provider: null, reconnect });
    expect(s.current).toEqual({ baseUrl: "https://default.example", source: "default", hasDefault: true });
    expect(await s.save("http://nope.example")).toBe(false);
    expect((await resolveProviderChoice(env))?.source).toBe("default");
    expect(await s.save("https://mine.example")).toBe(true);
    expect(await resolveProviderChoice(env)).toEqual({ config: { baseUrl: "https://mine.example" }, source: "chosen" });
    expect(await s.clear()).toBe(true);
    expect((await resolveProviderChoice(env))?.source).toBe("default");
    s.reconnect();
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("reports no default when the build has none, and no lost mailboxes without a provider", () => {
    const s = createHomeSettings({ env: { indexedDB: new IDBFactory() }, choice: null, provider: null, reconnect: () => undefined });
    expect(s.current).toEqual({ baseUrl: undefined, source: "none", hasDefault: false });
    expect(s.lostMailboxes()).toEqual([]);
  });

  it("passes the provider's lost mailboxes through", () => {
    const provider = { lostMailboxes: () => ["aa", "bb"] } as unknown as Parameters<typeof createHomeSettings>[0]["provider"];
    const s = createHomeSettings({ env: { indexedDB: new IDBFactory() }, choice: null, provider, reconnect: () => undefined });
    expect(s.lostMailboxes()).toEqual(["aa", "bb"]);
  });
});

describe("no link-based way to set the Home", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });

  it("the stored choice is written only by saveRelayUrl, which only the Settings screen's services and the first-run setup page's services call (both from typed text), and by the one guest join (ADR-0354), which stores the inviter's service only after the person tapped Join and that service accepted their pass, and by 'I already use OM' (ADR-0377), from the device link the person scanned or typed on that page, and by a test link (ADR-0461), only after the person pressed Start test", () => {
    const callers = files(join(here, "..")).filter((f) => /saveRelayUrl/.test(readFileSync(f, "utf8"))).map((f) => f.slice(join(here, "..").length + 1));
    expect(callers.sort()).toEqual(["core/existingBeacon.ts", "core/homeSettings.ts", "core/leaving.ts", "core/providerConfig.ts", "core/relaySetup.ts", "join/host.ts", "review/tester.ts"]);
    // Deleting a profile only ever forgets the address (ADR-0377 decision 3).
    const forgets = readFileSync(join(here, "leaving.ts"), "utf8").match(/saveRelayUrl\([^)]*\)/g) ?? [];
    expect(new Set(forgets)).toEqual(new Set(["saveRelayUrl(env, undefined)"]));
  });

  it("a test link joins only from the screen with the Start test button", () => {
    const callers = files(join(here, "..")).filter((f) => /joinAsTester/.test(readFileSync(f, "utf8"))).map((f) => f.slice(join(here, "..").length + 1));
    expect(callers.sort()).toEqual(["review/start.tsx", "review/tester.ts"]);
    // It stores the link's Beacon when joining and forgets it when the account ended, and does nothing else with the address.
    const uses = readFileSync(join(here, "..", "review", "tester.ts"), "utf8").match(/saveRelayUrl\([^()]*\)/g) ?? [];
    expect(uses).toEqual(["saveRelayUrl(env, link.beacon)", "saveRelayUrl(env, undefined)"]);
  });

  it("services are added or left only by the Settings screen's services (typed text, then a tap), never by a link", () => {
    const callers = files(join(here, "..")).filter((f) => /addBackupHome|markHomeLeaving/.test(readFileSync(f, "utf8"))).map((f) => f.slice(join(here, "..").length + 1));
    expect(callers.sort()).toEqual(["core/homeSettings.ts", "core/providerConfig.ts"]);
  });

  it("configuration never reads the page address, so a link cannot point the app at a Home", () => {
    for (const f of ["providerConfig.ts", "homeSettings.ts", "relaySetup.ts", "existingBeacon.ts", "ConfiguredApp.tsx"]) {
      expect(readFileSync(join(here, f), "utf8"), f).not.toMatch(/location|URLSearchParams|document\.referrer|window\.name/);
    }
  });

  it("saving rejects any address that could carry a query or fragment, so a link-shaped value cannot become the Home", async () => {
    const indexedDB = new IDBFactory();
    expect(await saveRelayUrl({ indexedDB }, "https://home.example/?relay=https://evil.example")).toBe(false);
  });
});

describe("Settings > Message delivery > Advanced over the real configuration", () => {
  const retired: string[] = [];
  /** A person with a main service and one backup, as the app resolves them at start. */
  async function rig(opts: { retire?: (uri: string) => Promise<number>; main?: string; backups?: readonly string[] } = {}) {
    const env: ProviderEnv = { indexedDB: new IDBFactory(), fetch: homeFetch([]) };
    await saveRelayUrl(env, opts.main ?? "https://main.example");
    for (const b of opts.backups ?? ["https://backup.example"]) await addBackupHome(env, b);
    const set = await resolveHomeSet(env);
    if (set === null) throw new Error("no set");
    const provider = await createHomesProviderFor(env, set);
    const host = createHomeSettings({ env, choice: await resolveProviderChoice(env), set, provider, deployUrl: "https://deploy.example/start", reconnect: () => undefined });
    retired.length = 0;
    const bound = host.bindCore?.(opts.retire ?? ((uri) => { retired.push(uri); return Promise.resolve(0); }));
    if (bound?.more === undefined) throw new Error("no more");
    return { env, provider, host, more: bound.more };
  }

  it("lists the main service first, then backups, then the ones being left, and hands the screen the setup pieces", async () => {
    const { more, env } = await rig();
    expect(more.services).toEqual([{ baseUrl: "https://main.example", role: "main" }, { baseUrl: "https://backup.example", role: "backup" }]);
    expect(more.setup.deployUrl).toBe("https://deploy.example/start");
    const hash = await more.setup.prepare();
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await more.setup.prepare()).toBe(hash); // the same setup value until a service is added
    expect(await resolveHomeSet(env)).not.toBeNull();
  });

  it("offers more only where there is a service to add to", () => {
    const none = createHomeSettings({ env: { indexedDB: new IDBFactory() }, choice: null, provider: null, reconnect: () => undefined });
    expect(none.more).toBeUndefined();
    expect(none.bindCore?.(() => Promise.resolve(0)).more).toBeUndefined();
  });

  it("adding a backup stores the address and the matching setup secret together, and only for that address", async () => {
    const { more, env } = await rig({ backups: [] });
    const shown = await more.setup.prepare();
    expect(await more.add("http://nope.example")).toBe("failed");
    expect(await more.add("https://new.example/")).toBe("added");
    const secret = await readAdmission(createIndexedDbSecretStore(env.indexedDB), "https://new.example");
    expect(await admissionHash(secret ?? new Uint8Array(0))).toBe(shown);
    expect(await readAdmission(createIndexedDbSecretStore(env.indexedDB), "https://main.example")).toBeUndefined();
    expect((await resolveHomeSet(env))?.homes.map((h) => h.config.baseUrl)).toEqual(["https://main.example", "https://new.example"]);
  });

  it("a reloaded tab reopens an add in progress: resume is true after the steps were shown and false once a backup is added", async () => {
    const { more } = await rig({ backups: [] });
    expect(await more.setup.resume?.()).toBe(false);
    await more.setup.prepare();
    expect(await more.setup.resume?.()).toBe(true);
    expect(await more.add("https://new.example")).toBe("added");
    expect(await more.setup.resume?.()).toBe(false);
  });

  it("refuses an address that is already in the list without touching its secret, and refuses when no setup value was ever made", async () => {
    const { more, env } = await rig();
    expect(await more.add("https://backup.example")).toBe("already");
    expect(await more.add("https://main.example/")).toBe("already");
    expect(await readAdmission(createIndexedDbSecretStore(env.indexedDB), "https://backup.example")).toBeUndefined(); // an existing service's secret is never overwritten
    expect(await more.add("https://fresh.example")).toBe("failed"); // prepare() was never called: no secret to bind, so nothing is stored
    expect((await resolveHomeSet(env))?.homes).toHaveLength(2);
  });

  it("refuses a typed backup in the main Beacon's account (ADR-0377 decision 5)", async () => {
    const { more } = await rig({ main: "https://om-relay.mine.workers.dev", backups: ["https://om-relay-2.mine.workers.dev"] });
    expect(more.services[1]).toEqual(expect.objectContaining({ sameAccount: true })); // one that already exists keeps working and is labelled
    await more.setup.prepare();
    expect(await more.add("https://om-relay-3.mine.workers.dev")).toBe("same_account");
    expect(await more.add("https://om-relay.theirs.workers.dev")).toBe("added");
  });

  it("a second attempt for an address whose secret was already bound still succeeds", async () => {
    const { more, env } = await rig({ backups: [] });
    await more.setup.prepare();
    // Simulate a first attempt that bound the secret and then failed to store the list.
    const store = createIndexedDbSecretStore(env.indexedDB);
    const { adoptAdmission } = await import("@om/provider-http");
    expect(await adoptAdmission(store, "https://again.example")).toBe(true);
    expect(await more.add("https://again.example")).toBe("added");
  });

  it("moving away asks Core with the service's route name, then records it as leaving; the list shows it as moving away after a restart", async () => {
    const { more, env, provider } = await rig();
    const offers = async (): Promise<string[]> => [...new Set((await provider.allocateRoutes(6)).map((o) => o.relayUri))].sort();
    expect(await offers()).toEqual(["https://backup.example/", "https://main.example/"]);
    expect(await more.move("https://main.example")).toEqual({ kind: "moved", stuck: 0 });
    expect(retired).toEqual(["https://main.example/"]);
    expect(await offers()).toEqual(["https://backup.example/"]); // not offered again before the restart
    const set = await resolveHomeSet(env);
    expect(set?.homes.map((h) => [h.config.baseUrl, h.leaving])).toEqual([["https://backup.example", false], ["https://main.example", true]]);
    // The next connection passes it as draining: still collected from, never offered.
    const next = await createHomesProviderFor(env, set ?? { source: "chosen", homes: [] });
    expect([...new Set((await next.allocateRoutes(6)).map((o) => o.relayUri))]).toEqual(["https://backup.example/"]);
  });

  it("reports chats that have no other service as a plain count, keeps the service in the list, and can be repeated", async () => {
    let stuck = 2;
    const { more, env } = await rig({ retire: () => Promise.resolve(stuck) });
    expect(await more.move("https://main.example")).toEqual({ kind: "moved", stuck: 2 });
    stuck = 0;
    expect(await more.move("https://main.example")).toEqual({ kind: "moved", stuck: 0 }); // a service already being left may be moved again
    expect((await resolveHomeSet(env))?.homes.find((h) => h.config.baseUrl === "https://main.example")?.leaving).toBe(true);
  });

  it("will not move away from the only service that is not being left, and says so", async () => {
    const { more } = await rig({ backups: [] });
    expect(await more.move("https://main.example")).toEqual({ kind: "last" });
    expect(retired).toEqual([]); // Core was not even asked
    const two = await rig();
    expect(await two.more.move("https://main.example")).toEqual({ kind: "moved", stuck: 0 });
    expect(await two.more.move("https://backup.example")).toEqual({ kind: "last" });
  });

  it("when Core fails nothing is recorded and the service is offered again; an unknown address or an unbound host cannot move anything", async () => {
    const { more, env, provider, host } = await rig({ retire: () => Promise.reject(new Error("core")) });
    expect(await more.move("https://main.example")).toEqual({ kind: "failed" });
    expect((await resolveHomeSet(env))?.homes.every((h) => !h.leaving)).toBe(true);
    expect([...new Set((await provider.allocateRoutes(6)).map((o) => o.relayUri))].sort()).toEqual(["https://backup.example/", "https://main.example/"]);
    expect(await more.move("https://unknown.example")).toEqual({ kind: "failed" });
    expect(await host.more?.move("https://main.example")).toEqual({ kind: "failed" }); // before an identity is open there is no Core to ask
  });
});

describe("Settings > Message delivery > calls past the free allowance over the real configuration", () => {
  const state = { past_allowance: "end", used_bytes: 0, budget_bytes: 900_000_000, resets_at: 1_800_000_000 };
  it("asks the main service with this device's own setup secret only, and offers nothing for a service another device set up", async () => {
    const seen: Request[] = [];
    const fetch: typeof globalThis.fetch = async (i, init) => {
      const req = new Request(i, init);
      seen.push(req);
      const sent = req.method === "PUT" ? JSON.parse(await req.text()) as Record<string, unknown> : {};
      return new Response(JSON.stringify({ ...state, ...sent }));
    };
    const env: ProviderEnv = { indexedDB: new IDBFactory(), fetch };
    const store = createIndexedDbSecretStore(env.indexedDB);
    await pendingAdmissionHash(store);
    await adoptAdmission(store, "https://main.example");
    await saveRelayUrl(env, "https://main.example");
    const host = createHomeSettings({ env, choice: await resolveProviderChoice(env), provider: null, reconnect: () => undefined });
    const media = host.media;
    if (media === undefined) throw new Error("no media");
    expect(media.gbPerUsd).toBe(20);
    expect(media.maxUsd).toBe(10_000);
    expect(await media.read()).toMatchObject({ kind: "ok", state: { pastAllowance: "end" } });
    expect(await media.save({ pastAllowance: "pay", monthlyLimitUsd: 4 })).toMatchObject({ kind: "ok", state: { pastAllowance: "pay", monthlyLimitUsd: 4 } });
    const secret = await readAdmission(store, "https://main.example");
    expect(seen.map((r) => [r.method, r.url, r.headers.get(ADMISSION_HEADER)])).toEqual([
      ["GET", `https://main.example${MEDIA_SETTINGS_PATH}`, toBase64Url(secret ?? new Uint8Array(0))],
      ["PUT", `https://main.example${MEDIA_SETTINGS_PATH}`, toBase64Url(secret ?? new Uint8Array(0))],
    ]);

    seen.length = 0;
    const other = createHomeSettings({ env, choice: { config: { baseUrl: "https://someone-elses.example" }, source: "chosen" }, provider: null, reconnect: () => undefined });
    expect(await other.media?.read()).toEqual({ kind: "unavailable" });
    expect(seen).toEqual([]);
    expect(createHomeSettings({ env, choice: null, provider: null, reconnect: () => undefined }).media).toBeUndefined();
  });
});

describe("Settings > Your Beacon > Update your Beacon over the real configuration (ADR-0358)", () => {
  const host = { profile: { release: "https://app.example/relay-release/" }, trustRoot: { roots: { keys: [], threshold: 1 }, now: () => 0 }, store: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, fetch: () => Promise.reject(new Error("no release here")), go: () => undefined, pageUrl: () => "https://app.example/", clearReturn: () => undefined } as unknown as NonNullable<Parameters<typeof createHomeSettings>[0]["signIn"]>;
  const at = (baseUrl: string, env: ProviderEnv) => createHomeSettings({ env, choice: { config: { baseUrl }, source: "chosen" }, provider: null, reconnect: () => undefined, signIn: host });
  const MINE = "https://om-relay.mine.workers.dev";

  it("remembers today's free-use reading for this Beacon only, and forgets it once the day is over", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } });
    const env: ProviderEnv = { indexedDB: new IDBFactory() };
    const put = (baseUrl: string, resetsAt: number) => kept.set("om.free-use-last-v1", JSON.stringify({ baseUrl, percent: 93, state: "soft", resetsAt }));
    const soon = Math.floor(Date.now() / 1000) + 3600;
    put(MINE, soon);
    expect(at(MINE, env).freeUse?.last?.()).toMatchObject({ percent: 93, resetsAt: soon });
    put("https://om-relay.other.workers.dev", soon);
    expect(at(MINE, env).freeUse?.last?.()).toBeUndefined();
    put(MINE, 1);
    expect(at(MINE, env).freeUse?.last?.()).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("is wired for the main Beacon that setup made, and for nothing else", () => {
    const env = { indexedDB: new IDBFactory() };
    expect(at(MINE, env).update).toBeDefined();
    expect(at(MINE, env).bindCore?.(() => Promise.resolve(0)).update).toBeDefined();
    expect(at(MINE, env).repair).toBeDefined();
    expect(at(MINE, env).calls).toBeUndefined(); // this build does not ask for help for calls
    expect(at("https://home.example", env).update).toBeUndefined();
    expect(at("https://home.example", env).repair).toBeUndefined();
    expect(createHomeSettings({ env, choice: { config: { baseUrl: MINE }, source: "chosen" }, provider: null, reconnect: () => undefined }).update).toBeUndefined();
  });

  it("asks the Beacon only with the setup secret bound to its own address; without one it asks nothing and offers nothing", async () => {
    const asked: string[] = [];
    const env = { indexedDB: new IDBFactory(), fetch: ((i: RequestInfo | URL, init?: RequestInit) => { asked.push(`${urlOf(i)} ${new Headers(init?.headers).has(ADMISSION_HEADER) ? "owner" : "stranger"}`); return Promise.resolve(new Response('{"version":"0.5.0"}')); }) as typeof fetch };
    expect(await at(MINE, env).update?.available()).toBe(false);
    expect(asked).toEqual([]);
    const secrets = createIndexedDbSecretStore(env.indexedDB);
    await pendingAdmissionHash(secrets);
    await adoptAdmission(secrets, MINE);
    expect(await at(MINE, env).update?.available()).toBe(false); // the signed release could not be read
    expect(asked).toEqual([`${MINE}/v1/relay/release owner`]);
  });
});
