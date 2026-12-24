// A stand-in for the person's own Cloudflare account, for the flows that sign in (ADR-0349, ADR-0377): the sign-in page, the token calls and
// the few API calls OM makes, answered in the browser. The Beacon in it is the second local locked Home (8790), reached under the workers.dev
// address setup would give it. These answers are test inputs, not observations of the vendor.
import type { BrowserContext, Page } from "@playwright/test";
import { E2E_ADMISSION_SECRET_2, LOCKED_RELAY_2 } from "./admission-fixture.ts";
import type { OwnBeacon } from "./locked-owner.ts";

export const BEACON = "https://om-relay.mine.workers.dev";
export const MINE: OwnBeacon = { address: BEACON, secret: E2E_ADMISSION_SECRET_2 };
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
  /** Every call that changes something. */
  readonly changes: string[];
  readonly revoked: { count: number };
}

export async function cloudflareAccount(contexts: readonly BrowserContext[], scripts: readonly string[] = ["om-relay", "my-site"]): Promise<FakeAccount> {
  const account: FakeAccount = { scripts: new Set(scripts), subdomain: "mine", onDelete: "ok", listsFail: false, changes: [], revoked: { count: 0 } };
  for (const context of contexts) await answer(context, account);
  return account;
}

async function answer(context: BrowserContext, account: FakeAccount): Promise<void> {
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
    if (method !== "GET") account.changes.push(`${method} ${path}`);
    if (path.startsWith("/accounts?")) return ok([{ id: ACCOUNT, name: "Test account" }]);
    const script = /\/workers\/scripts\/([a-z0-9-]+)/.exec(path)?.[1];
    if (path.endsWith("/workers/subdomain")) return ok({ subdomain: account.subdomain });
    if (path.endsWith("/workers/scripts")) return account.listsFail ? route.fulfill({ status: 503, json: {} }) : ok([...account.scripts].map((id) => ({ id })));
    if (method === "DELETE" && script !== undefined) {
      if (account.onDelete === "refused") return route.fulfill({ status: 403, json: { success: false } });
      account.scripts.delete(script);
      return account.onDelete === "lost" ? route.abort() : ok(null);
    }
    return route.fulfill({ status: 404, json: { success: false } });
  });
  // The Beacon itself, while the account holds it.
  await context.route(`${BEACON}/**`, async (route) => {
    if (!account.scripts.has("om-relay")) return route.abort();
    const url = route.request().url().replace(BEACON, LOCKED_RELAY_2);
    return route.fulfill({ response: await route.fetch({ url }) }).catch(() => undefined); // the page may be gone by then
  });
  await context.routeWebSocket((u) => u.hostname.endsWith(".workers.dev"), (ws) => { void ws.close(); }); // OM then asks at its own pace
}

/** On the sign-in page: say yes, or no. */
export async function atSignIn(page: Page, answerWith: "Allow" | "Deny"): Promise<void> {
  await page.getByRole("heading", { name: "Test sign-in" }).waitFor({ timeout: 30_000 });
  await page.getByRole("link", { name: answerWith }).click();
}
