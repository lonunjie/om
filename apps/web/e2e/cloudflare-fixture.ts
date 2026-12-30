// A stand-in for the person's own Cloudflare account, for the flows that sign in (ADR-0349, ADR-0377): the sign-in page, the token calls and
// the few API calls OM makes, answered in the browser. The Beacon in it is the second local locked Home (8790), reached under the workers.dev
// address setup would give it. These answers are test inputs, not observations of the vendor.
import { createHash, randomBytes } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { delegate, mkOnline, mkRoot, signWith } from "../build/testkit.ts";
import type { BundleManifest } from "../src/update/manifest.ts";
import { ROOT_KEYS } from "../src/update/release-key.ts";
import { E2E_ADMISSION_SECRET, E2E_ADMISSION_SECRET_2, LOCKED_RELAY, LOCKED_RELAY_2 } from "./admission-fixture.ts";
import type { OwnBeacon } from "./locked-owner.ts";

export const BEACON = "https://om-relay.mine.workers.dev";
export const MINE: OwnBeacon = { address: BEACON, secret: E2E_ADMISSION_SECRET_2 };
/** A second Beacon in the same account: the first local locked Home (8789). */
export const SECOND_BEACON = "https://om-relay-2.mine.workers.dev";
const HOMES: Readonly<Record<string, { readonly home: string; readonly secret: Buffer }>> = {
  "om-relay": { home: LOCKED_RELAY_2, secret: E2E_ADMISSION_SECRET_2 },
  "om-relay-2": { home: LOCKED_RELAY, secret: E2E_ADMISSION_SECRET },
};
const ACCOUNT = "a".repeat(32);
const API = /^http:\/\/localhost:4179\/cf-setup\/client\/v4(\/.*)$/;
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };

export interface FakeAccount {
  /** The Workers in the account. The Beacon answers only while its own is here. */
  readonly scripts: Set<string>;
  /** The account's workers.dev name; another one is another account. */
  subdomain: string;
  /** What the next delete call does: `lost` deletes but answers nothing, `refused` does nothing and says so. */
  onDelete: "ok" | "lost" | "refused";
  /** While the lists cannot be read. */
  listsFail: boolean;
  /** The setup value (its hash) each upload set. It ends the one the local Home was started with, and stands for it from then on. */
  readonly admissions: Map<string, string>;
  /** Every call that changes something. */
  readonly changes: string[];
  readonly revoked: { count: number };
  /** The forwarding apps and TURN keys the account holds for calls (ADR-0381). */
  readonly realtime: Record<"sfu_apps" | "turn_keys", { uid: string; name: string }[]>;
}

export async function cloudflareAccount(contexts: readonly BrowserContext[], scripts: readonly string[] = ["om-relay", "my-site"]): Promise<FakeAccount> {
  const account: FakeAccount = { scripts: new Set(scripts), subdomain: "mine", onDelete: "ok", listsFail: false, admissions: new Map(), changes: [], revoked: { count: 0 }, realtime: { sfu_apps: [], turn_keys: [] } };
  for (const context of contexts) await answer(context, account);
  return account;
}

async function answer(context: BrowserContext, account: FakeAccount): Promise<void> {
  // Playwright's WebKit hands a route the upload without the contents of its files, so the page repeats the upload's settings in a header.
  await context.addInitScript(() => {
    const send = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (input, init) => {
      const metadata = init?.body instanceof FormData ? init.body.get("metadata") : null;
      if (!(metadata instanceof Blob)) return send(input, init);
      const headers = new Headers(init?.headers);
      headers.set("x-test-metadata", await metadata.text());
      return send(input, { ...init, headers });
    };
  });
  await context.route("https://dash.cloudflare.com/oauth2/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/oauth2/token") return route.fulfill({ json: { access_token: "test-only", token_type: "bearer" }, headers: CORS });
    if (url.pathname === "/oauth2/revoke") { account.revoked.count += 1; return route.fulfill({ json: {}, headers: CORS }); }
    const back = (q: string): string => `${url.searchParams.get("redirect_uri") ?? ""}?${q}&state=${url.searchParams.get("state") ?? ""}`;
    return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en"><title>Sign in</title><h1>Test sign-in</h1><a href="${back("code=test")}">Allow</a> <a href="${back("error=access_denied")}">Deny</a>` });
  });
  await context.route(API, async (route) => {
    const method = route.request().method();
    const path = API.exec(route.request().url())?.[1] ?? "";
    const ok = (result: unknown) => route.fulfill({ json: { success: true, result } });
    // Calls (ADR-0381) are kept apart from `changes`, which is about the Beacon itself.
    if (path.endsWith("/settings")) return ok({ bindings: [{ type: "secret_text", name: "OM_ADMISSION" }] });
    const calls = /\/realtime\/(sfu_apps|turn_keys)(?:\/([0-9a-f]{32}))?$/.exec(path);
    if (calls !== null) {
      const kind = calls[1] as keyof FakeAccount["realtime"];
      if (method === "GET") return ok(account.realtime[kind]);
      if (method === "DELETE") { account.realtime[kind] = account.realtime[kind].filter((x) => x.uid !== calls[2]); return ok({}); }
      const made = { uid: randomBytes(16).toString("hex"), name: (route.request().postDataJSON() as { name: string }).name };
      account.realtime[kind].push(made);
      return ok({ ...made, secret: randomBytes(32).toString("hex") });
    }
    // Files on the Beacon (ADR-0425): a bucket is made beside it, so it is not one of `changes` either.
    if (path.endsWith("/r2/buckets")) return ok({});
    if (method !== "GET") account.changes.push(`${method} ${path}`);
    if (path.startsWith("/accounts?")) return ok([{ id: ACCOUNT, name: "Test account" }]);
    const script = /\/workers\/scripts\/([a-z0-9-]+)/.exec(path)?.[1];
    if (path.endsWith("/workers/subdomain")) return ok({ subdomain: account.subdomain });
    if (path.endsWith("/workers/scripts")) return account.listsFail ? route.fulfill({ status: 503, json: {} }) : ok([...account.scripts].map((id) => ({ id, migration_tag: "v1" })));
    if (method === "DELETE" && script !== undefined) {
      if (account.onDelete === "refused") return route.fulfill({ status: 403, json: { success: false } });
      account.scripts.delete(script);
      return account.onDelete === "lost" ? route.abort() : ok(null);
    }
    if (method === "PUT" && script !== undefined) {
      const metadata = route.request().headers()["x-test-metadata"] ?? "";
      const hash = /"name":"OM_ADMISSION","text":"([0-9a-f]{64})"/.exec(metadata)?.[1];
      // An update (ADR-0358) sends no setup value and keeps what is there; anything else must set one.
      if (hash === undefined && !(account.scripts.has(script) && metadata.includes('"keep_bindings"'))) return route.fulfill({ status: 400, json: { success: false } });
      account.scripts.add(script);
      if (hash !== undefined) account.admissions.set(script, hash);
      return ok({ id: script });
    }
    if (method === "POST" && script !== undefined) return ok({ enabled: true });
    return route.fulfill({ status: 404, json: { success: false } });
  });
  // The Beacons themselves, while the account holds them.
  await context.route(/^https:\/\/om-relay(-2|-[a-z2-7]{16})?\.mine\.workers\.dev\//, async (route) => {
    const url = new URL(route.request().url());
    const script = url.hostname.split(".")[0] ?? "";
    const at = HOMES[script] ?? (script.length === "om-relay-".length + 16 ? HOMES["om-relay-2"] : undefined); // a new Beacon has a random name
    if (at === undefined || !account.scripts.has(script)) return route.abort();
    const headers = route.request().headers();
    const shown = headers["om-admission"], now = account.admissions.get(script);
    if (shown !== undefined && now !== undefined) {
      const hash = createHash("sha256").update("OM-RELAY-ADMISSION-v1").update(Buffer.from(shown, "base64url")).digest("hex");
      if (hash === now) headers["om-admission"] = at.secret.toString("base64url");
      else if (shown === at.secret.toString("base64url")) headers["om-admission"] = Buffer.alloc(32, 1).toString("base64url"); // the old setup value
    }
    // The page, or the test, may be gone before the answer is.
    const response = await route.fetch({ url: `${at.home}${url.pathname}${url.search}`, headers }).catch(() => undefined);
    return response === undefined ? undefined : route.fulfill({ response }).catch(() => undefined);
  });
  await context.routeWebSocket((u) => u.hostname.endsWith(".workers.dev"), (ws) => { void ws.close(); }); // OM then asks at its own pace
}

/**
 * A signed relay release for the setup to upload. Releases are signed with keys no test has, so the page is served with throwaway root keys in
 * the place of the pinned ones; every check of the chain runs as it does in the product. The Worker in it is never run.
 */
export async function signedRelease(contexts: readonly BrowserContext[]): Promise<void> {
  const worker = Buffer.from("export default {};");
  const pinned = Object.entries(ROOT_KEYS).map(([id, k]) => (typeof k === "string" ? { id, pub: k, frame: "raw" as const } : { id, pub: k.pub, frame: "solana-offchain-v0" as const }));
  const roots = pinned.map((p) => ({ from: p, to: mkRoot(p.frame) }));
  const online = mkOnline();
  const manifest = signWith({
    format: "om.relay-release/1", version: "9.9.9", worker: "relay/worker.js",
    files: [{ path: "relay/worker.js", sha256: createHash("sha256").update(worker).digest("hex"), bytes: worker.byteLength }],
    config: { wrangler: { main: "relay/worker.js", no_bundle: true, compatibility_date: "2026-01-01", durable_objects: { bindings: [{ name: "HOME", class_name: "Home" }] }, migrations: [{ tag: "v1", new_sqlite_classes: ["Home"] }] } },
    signature: null,
  } as unknown as BundleManifest, delegate({ roots: roots.map((r) => r.to), online, now: Date.now() }), online);
  for (const context of contexts) {
    await context.route("**/relay-release/**", (r) => (r.request().url().endsWith("/relay-manifest.json")
      ? r.fulfill({ json: manifest, headers: CORS }) : r.fulfill({ body: worker, contentType: "application/javascript", headers: CORS })));
    await context.route(/^http:\/\/localhost:4179\/assets\/.*\.js$/, async (route) => {
      const response = await route.fetch().catch(() => undefined);
      if (response === undefined) return;
      let body = await response.text();
      for (const { from, to } of roots) body = body.replaceAll(from.id, to.id).replaceAll(from.pub, to.pub);
      return route.fulfill({ response, body });
    });
  }
}

/** On the sign-in page: say yes, or no. */
export async function atSignIn(page: Page, answerWith: "Allow" | "Deny"): Promise<void> {
  await page.getByRole("heading", { name: "Test sign-in" }).waitFor({ timeout: 30_000 });
  await page.getByRole("link", { name: answerWith }).click();
}
