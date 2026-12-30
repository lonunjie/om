// Help for calls (ADR-0381) over a stand-in for the account, through the real pass-through, so every call it makes is one the site lets out.
// The answers have the shape Cloudflare's API pages give; they are test inputs, not observations of the vendor.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { callsName, prepareCalls, readCallsProfile, type CallsProfile } from "./cloudflareCalls";
import { beginSignIn, deployRelay, readInstallProfile, removeRelay, updateRelay, type VerifiedRelease } from "./cloudflareInstall";
// @ts-expect-error plain JavaScript that ships in the release folder
import { handleSetupCall as passThrough } from "../../../../deploy/cloudflare-pages/functions/cf-setup/[[path]].js";

const handleSetupCall = passThrough as (request: Request, upstream: typeof fetch) => Promise<Response>;
const ACCT = "a".repeat(32);
const API = "https://app.example/cf-setup/client/v4";
const CALLS: CallsProfile = { scopes: ["calls-scope"], apiBase: "https://rtc.example/v1", stun: "stun:stun.example:3478" };
const RELEASE: VerifiedRelease = { version: "0.5.0", worker: new Uint8Array([1]), config: { compatibility_date: "2026-06-01", migrations: [{ tag: "v1", new_sqlite_classes: ["A"] }] } };
const HEX = "ab".repeat(32);
const BEACON = "https://om-relay.mine.workers.dev";
const SECRETS = ["OM_REALTIME_APP_ID", "OM_REALTIME_APP_TOKEN", "OM_REALTIME_TURN_KEY_ID", "OM_REALTIME_TURN_KEY_TOKEN", "OM_MEDIA_STUN", "OM_REALTIME_API_BASE"];
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Kind = "sfu_apps" | "turn_keys";
interface World {
  /** The account's Workers; `held`: what is set on this one, by name or as the API lists it. */
  scripts?: string[]; held?: (string | { type: string; name: string; text?: string; service?: string })[]; heldStatus?: number;
  refuse?: Partial<Record<Kind, number>>; upload?: number;
  /** The status the account gives for a new bucket (403: no R2, or not allowed); `noBinding`: an upload with a bucket is refused. */
  bucket?: number; noBinding?: boolean;
}
function account(w: World = {}) {
  let n = 0;
  const things: Record<Kind, { uid: string; name: string }[]> = { sfu_apps: [], turn_keys: [] };
  const scripts = new Set(w.scripts ?? []);
  const log: string[] = [];
  const uploads: { bindings: { type: string; name: string; text?: string }[]; keep_bindings?: string[] }[] = [];
  const cloudflare = (async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.cloudflare.com/client/v4", "").replace(`/accounts/${ACCT}`, "");
    const method = init.method ?? "GET";
    log.push(`${method} ${path}`);
    if (path === "/accounts?per_page=50") return json({ success: true, result: [{ id: ACCT, name: "Mine" }] });
    if (path === "/workers/subdomain") return json({ success: true, result: { subdomain: "mine" } });
    if (path === "/workers/scripts") return json({ success: true, result: [...scripts].map((id) => ({ id, migration_tag: "v1" })) });
    if (path.endsWith("/settings")) return json({ success: true, result: { bindings: (w.held ?? ["OM_ADMISSION"]).map((b) => (typeof b === "string" ? { name: b, type: "secret_text" } : b)) } }, w.heldStatus ?? 200);
    const m = /^\/realtime\/(sfu_apps|turn_keys)(?:\/([0-9a-f]{32}))?$/.exec(path);
    if (m !== null) {
      const kind = m[1] as Kind;
      const status = w.refuse?.[kind];
      if (status !== undefined && method === "POST") return json({ success: false, errors: [{ code: 1 }], result: null }, status);
      if (method === "GET") return json({ success: true, result: things[kind] });
      if (method === "DELETE") { things[kind] = things[kind].filter((x) => x.uid !== m[2]); return json({ success: true, result: {} }); }
      const made = { uid: (++n).toString(16).padStart(32, "0"), name: (JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer)) as { name: string }).name };
      things[kind].push(made);
      return json({ success: true, result: { ...made, secret: `${kind === "sfu_apps" ? "a" : "b"}${"5".repeat(62)}${String(n)}` } }, 201);
    }
    if (path === "/r2/buckets") return json({ success: w.bucket === undefined, errors: [{ code: 10042 }], result: {} }, w.bucket ?? 200);
    if (method === "PUT") {
      if (w.noBinding === true && (await new Response(init.body, { headers: init.headers ?? {} }).text()).includes("OM_STORE")) return json({ success: false }, 400);
      if (w.upload !== undefined) return json({ success: false }, w.upload);
      const form = await new Response(init.body, { headers: init.headers ?? {} }).formData();
      uploads.push(JSON.parse(await (form.get("metadata") as File).text()) as (typeof uploads)[number]);
      scripts.add(path.split("/").at(-1) ?? "");
      return json({ success: true, result: {} });
    }
    if (method === "DELETE") { scripts.delete((path.split("/").at(-1) ?? "").replace("?force=true", "")); return json({ success: true, result: null }); }
    return json({ success: true, result: {} });
  }) as unknown as typeof fetch;
  const api = { apiBase: API, token: "tok_0123456789abcdefghij", fetch: ((u: string, init?: RequestInit) => handleSetupCall(new Request(u, init), cloudflare)) as unknown as typeof fetch };
  const sent = (i = 0) => Object.fromEntries((uploads[i]?.bindings ?? []).filter((b) => b.type === "secret_text").map((b) => [b.name, b.text]));
  return { api, log, things, uploads, sent, scripts, changed: () => log.filter((l) => !l.startsWith("GET ")) };
}

describe("the build's part", () => {
  it("is off unless the extra scope and an https address are both set", () => {
    const full = { VITE_OM_CF_OAUTH_CALLS_SCOPES: "x y", VITE_OM_CF_CALLS_API_URL: "https://rtc.example/v1/", VITE_OM_CF_CALLS_STUN: "stun:stun.example:3478" };
    expect(readCallsProfile(full)).toEqual({ scopes: ["x", "y"], apiBase: "https://rtc.example/v1", stun: "stun:stun.example:3478" });
    for (const over of [{ VITE_OM_CF_OAUTH_CALLS_SCOPES: " " }, { VITE_OM_CF_OAUTH_CALLS_SCOPES: undefined }, { VITE_OM_CF_CALLS_API_URL: "http://rtc.example" }, { VITE_OM_CF_CALLS_API_URL: undefined }]) expect(readCallsProfile({ ...full, ...over })).toBeUndefined();
    expect(readCallsProfile({ ...full, VITE_OM_CF_CALLS_STUN: "javascript:x" })).not.toHaveProperty("stun");
  });

  it("is on in the production settings: every sign-in but a repair asks for the Realtime scope", async () => {
    const env = Object.fromEntries(readFileSync(new URL("../../.env.production", import.meta.url), "utf8").split("\n")
      .filter((l) => l.startsWith("VITE_")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]));
    const profile = readInstallProfile(env, "https://om.lonunjie.org/");
    if (profile === undefined) throw new Error("profile");
    expect(profile.calls).toEqual({ scopes: ["realtime.write"], apiBase: "https://rtc.live.cloudflare.com/v1", stun: "stun:stun.cloudflare.com:3478" });
    const asked = async (origin: "first_run" | "beacon_repair") => new URL(await beginSignIn(profile, { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, 0, origin)).searchParams.get("scope");
    expect(await asked("first_run")).toBe("workers-scripts.admin account-settings.read realtime.write workers-r2.write");
    expect(profile.storage).toEqual({ scopes: ["workers-r2.write"] });
    expect(await asked("beacon_repair")).toBe("workers-scripts.admin account-settings.read");
  });
});

/** A new Beacon's script name (ADR-0390). */
const FRESH = /^om-relay-[a-z2-7]{16}$/;

describe("a new Beacon", () => {
  it("gets a forwarding app and a TURN key of its own, their secrets only as secret bindings in the one upload", async () => {
    const a = account({ scripts: ["my-site"] });
    const r = await deployRelay(a.api, RELEASE, HEX, { calls: CALLS });
    const name = r.kind === "deployed" ? r.scriptName : "";
    expect(name).toMatch(FRESH);
    expect(r).toEqual({ kind: "deployed", scriptName: name, baseUrl: `https://${name}.mine.workers.dev` });
    expect(Object.keys(a.sent()).sort()).toEqual(["OM_ADMISSION", ...SECRETS].sort());
    expect(a.sent()).toMatchObject({ OM_REALTIME_APP_ID: a.things.sfu_apps[0]?.uid, OM_REALTIME_TURN_KEY_ID: a.things.turn_keys[0]?.uid, OM_REALTIME_API_BASE: CALLS.apiBase, OM_MEDIA_STUN: CALLS.stun });
    expect(a.things.sfu_apps[0]?.name).toBe(callsName(name));
    expect(a.log.join("\n")).not.toContain("5".repeat(20)); // no secret in an address
  });

  it("is made all the same when the account refuses either, with nothing left half made", async () => {
    for (const refuse of [{ sfu_apps: 403 }, { turn_keys: 402 }, { sfu_apps: 500 }]) {
      const a = account({ refuse });
      expect(await deployRelay(a.api, RELEASE, HEX, { calls: CALLS })).toMatchObject({ kind: "deployed", callsOff: true });
      expect(Object.keys(a.sent())).toEqual(["OM_ADMISSION"]);
      expect([...a.things.sfu_apps, ...a.things.turn_keys]).toEqual([]);
    }
  });

  it("asks the account for nothing while the build does not", async () => {
    const a = account();
    expect((await deployRelay(a.api, RELEASE, HEX)).kind).toBe("deployed");
    expect(a.log.some((l) => l.includes("realtime"))).toBe(false);
  });

  it("takes back what it made when the upload is refused, but not after a lost answer; the next try, under a new name, touches none of them", async () => {
    const no = account({ upload: 400 });
    expect(await deployRelay(no.api, RELEASE, HEX, { calls: CALLS })).toMatchObject({ kind: "failed", step: "upload" });
    expect(no.things.sfu_apps).toEqual([]);
    const lost = account({ upload: 502 });
    lost.things.sfu_apps.push({ uid: "e".repeat(32), name: "My own app" }, { uid: "f".repeat(32), name: callsName("om-relay-2") });
    await deployRelay(lost.api, RELEASE, HEX, { calls: CALLS });
    await deployRelay(lost.api, RELEASE, HEX, { calls: CALLS });
    expect(lost.things.sfu_apps.slice(0, 2).map((x) => x.name)).toEqual(["My own app", callsName("om-relay-2")]);
    expect(lost.log.filter((l) => l.startsWith("DELETE /realtime/sfu_apps"))).toEqual([]);
  });
});

describe("file storage in a new Beacon (ADR-0425)", () => {
  const bucketIn = (a: ReturnType<typeof account>) => a.uploads[0]?.bindings.filter((b) => b.type === "r2_bucket").map((b) => b.name);

  it("is bound where the account gives a bucket", async () => {
    const a = account();
    expect((await deployRelay(a.api, RELEASE, HEX, { storage: true })).kind).toBe("deployed");
    expect(bucketIn(a)).toEqual(["OM_STORE"]);
    expect(a.log.some((l) => l.endsWith("/settings"))).toBe(false);
  });

  it("is never required: no R2, a declined permission or a refused binding still gives a Beacon", async () => {
    for (const w of [{ bucket: 403 }, { noBinding: true }]) {
      const a = account(w);
      expect((await deployRelay(a.api, RELEASE, HEX, { storage: true })).kind).toBe("deployed");
      expect(bucketIn(a)).toEqual([]);
    }
  });
});

describe("a Beacon that is there already", () => {
  it("gets file storage with an update where the account gives it, and is updated all the same where it does not", async () => {
    for (const [w, bound] of [[{}, ["OM_STORE"]], [{ bucket: 403 }, []], [{ noBinding: true }, []]] as const) {
      const a = account({ scripts: ["om-relay"], ...w });
      expect(await updateRelay(a.api, RELEASE, BEACON, undefined, { only: false })).toEqual({ kind: "uploaded" });
      expect(a.uploads[0]?.bindings.filter((b) => b.type === "r2_bucket").map((b) => b.name)).toEqual(bound);
    }
  });

  it("gets it with an update, and what its owner set by hand is never replaced", async () => {
    const plain = account({ scripts: ["om-relay"] });
    expect(await updateRelay(plain.api, RELEASE, BEACON, { profile: CALLS, only: false })).toEqual({ kind: "uploaded" });
    expect(Object.keys(plain.sent()).sort()).toEqual([...SECRETS].sort());
    expect(plain.uploads[0]?.keep_bindings).toContain("secret_text");

    const half = account({ scripts: ["om-relay"], held: ["OM_ADMISSION", "OM_REALTIME_APP_TOKEN", "OM_REALTIME_API_BASE"] });
    await updateRelay(half.api, RELEASE, BEACON, { profile: CALLS, only: false });
    expect(Object.keys(half.sent()).sort()).toEqual(["OM_MEDIA_STUN", "OM_REALTIME_TURN_KEY_ID", "OM_REALTIME_TURN_KEY_TOKEN"]);
    expect(half.things.sfu_apps).toEqual([]);

    const both = account({ scripts: ["om-relay"], held: ["OM_REALTIME_APP_TOKEN", "OM_REALTIME_TURN_KEY_TOKEN"] });
    expect(await updateRelay(both.api, RELEASE, BEACON, { profile: CALLS, only: false })).toEqual({ kind: "uploaded" });
    expect(both.sent()).toEqual({});
    expect(both.changed()).toEqual(["PUT /workers/scripts/om-relay"]);
  });

  it("keeps the plain settings its owner made: another STUN server, another address, an app that is not finished", async () => {
    const plain = (name: string, text: string) => ({ type: "plain_text", name, text });
    const stun = account({ scripts: ["om-relay"], held: ["OM_ADMISSION", plain("OM_MEDIA_STUN", "stun:mine.example:3478"), plain("OM_REALTIME_API_BASE", "https://mine.example/v1")] });
    expect(await updateRelay(stun.api, RELEASE, BEACON, { profile: CALLS, only: false })).toEqual({ kind: "uploaded" });
    expect(Object.keys(stun.sent()).sort()).toEqual(SECRETS.slice(0, 4).sort());
    expect(stun.uploads[0]?.keep_bindings).toContain("plain_text");

    const begun = account({ scripts: ["om-relay"], held: [plain("OM_REALTIME_APP_ID", "d".repeat(32))] });
    await updateRelay(begun.api, RELEASE, BEACON, { profile: CALLS, only: false });
    expect(Object.keys(begun.sent()).sort()).toEqual(SECRETS.slice(2).sort());
  });

  it("makes no TURN key beside the owner's own issuer of TURN permits, and the update keeps that issuer", async () => {
    for (const refuse of [{}, { sfu_apps: 403 }]) {
      const a = account({ scripts: ["om-relay"], held: ["OM_ADMISSION", { type: "service", name: "MEDIA_TURN", service: "my-turn" }], refuse });
      await updateRelay(a.api, RELEASE, BEACON, { profile: CALLS, only: false });
      expect(Object.keys(a.sent()).sort()).toEqual("sfu_apps" in refuse ? [] : ["OM_REALTIME_API_BASE", "OM_REALTIME_APP_ID", "OM_REALTIME_APP_TOKEN"]);
      expect(a.things.turn_keys).toEqual([]);
      expect(a.uploads[0]?.keep_bindings).toEqual(["secret_text", "secret_key", "plain_text", "json", "r2_bucket", "service"]);
    }
  });

  it("is updated without it when the account refuses or its settings cannot be read; asked for alone, nothing is changed then", async () => {
    for (const w of [{ refuse: { sfu_apps: 403 } }, { heldStatus: 500 }] satisfies World[]) {
      const a = account({ scripts: ["om-relay"], ...w });
      expect(await updateRelay(a.api, RELEASE, BEACON, { profile: CALLS, only: false })).toEqual({ kind: "uploaded", callsOff: true });
      expect(a.sent()).toEqual({});
      const only = account({ scripts: ["om-relay"], ...w });
      expect(await updateRelay(only.api, RELEASE, BEACON, { profile: CALLS, only: true })).toEqual({ kind: "calls_refused" });
      expect(only.uploads).toEqual([]);
    }
  });

  it("takes them along when it is removed, and leaves everything else in the account", async () => {
    const a = account({ scripts: ["om-relay"] });
    await updateRelay(a.api, RELEASE, BEACON, { profile: CALLS, only: false });
    a.things.turn_keys.push({ uid: "e".repeat(32), name: "My own key" });
    expect(await removeRelay(a.api, BEACON, () => Promise.resolve(), true)).toEqual({ kind: "removed" });
    expect(a.things).toEqual({ sfu_apps: [], turn_keys: [{ uid: "e".repeat(32), name: "My own key" }] });
  });
});

it("treats an answer that is not what the API describes as a refusal", async () => {
  for (const result of [null, { uid: "short", secret: "5".repeat(64) }, { uid: "c".repeat(32) }, { uid: "c".repeat(32), secret: "line\nbreak and more" }]) {
    expect(await prepareCalls((method) => Promise.resolve({ status: 200, body: { success: true, result: method === "GET" ? [] : result } }), CALLS, ACCT, "om-relay", false)).toMatchObject({ ok: false });
  }
});
