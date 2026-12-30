// The site's setup pass-through (ADR-0353, deploy/cloudflare-pages/functions/cf-setup/[[path]].js), tested with a mock of
// Cloudflare's API: the agent workspace cannot reach api.cloudflare.com.
import { describe, expect, it } from "vitest";

type Handler = (request: Request, upstream: typeof fetch) => Promise<Response>;
// An absolute file address, so the test runs the same from the repository root and from apps/web (a bare relative path is resolved
// against the Vite root, which differs between the two).
const modPath = new URL("../../../../deploy/cloudflare-pages/functions/cf-setup/[[path]].js", import.meta.url).href;
const { handleSetupCall } = (await import(/* @vite-ignore */ modPath)) as { handleSetupCall: Handler };

const SITE = "https://om.example";
const ACCT = "0123456789abcdef0123456789abcdef";
const TOKEN = "Bearer tok_0123456789abcdefghijKLMNOP";

interface Seen { url: string; init: RequestInit }
const upstream = (status = 200, body: unknown = { success: true, result: [] }) => {
  const seen: Seen[] = [];
  const f = ((url: string, init: RequestInit) => {
    seen.push({ url, init });
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "set-cookie": "x=y" } }));
  }) as unknown as typeof fetch;
  return { f, seen };
};
const call = (method: string, path: string, init: { headers?: Record<string, string>; body?: BodyInit } = {}) =>
  new Request(`${SITE}/cf-setup/client/v4${path}`, {
    method,
    headers: { authorization: TOKEN, "sec-fetch-site": "same-origin", ...(method === "GET" ? {} : { origin: SITE }), ...init.headers },
    ...(init.body === undefined ? {} : { body: init.body }),
  });

describe("setup pass-through", () => {
  it("forwards each of the installer's calls to Cloudflare with only the token and the body type", async () => {
    const form = new FormData();
    form.append("worker.js", new Blob(["export default {}"], { type: "application/javascript+module" }), "worker.js");
    const multipart = new Request("https://x/", { method: "PUT", body: form });
    const mpType = multipart.headers.get("content-type") ?? "";
    const mpBody = await multipart.arrayBuffer();
    const cases: [string, string, Record<string, string>?, BodyInit?][] = [
      ["GET", "/accounts?per_page=50"],
      ["GET", `/accounts/${ACCT}/workers/subdomain`],
      ["PUT", `/accounts/${ACCT}/workers/subdomain`, { "content-type": "application/json" }, '{"subdomain":"om-abc"}'],
      ["GET", `/accounts/${ACCT}/workers/scripts`],
      ["PUT", `/accounts/${ACCT}/workers/scripts/om-relay-2`, { "content-type": mpType }, mpBody],
      ["POST", `/accounts/${ACCT}/workers/scripts/om-relay/subdomain`, { "content-type": "application/json" }, '{"enabled":true}'],
      ["GET", `/accounts/${ACCT}/workers/scripts/om-relay-3/settings`],
      ["GET", `/accounts/${ACCT}/realtime/sfu_apps`],
      ["POST", `/accounts/${ACCT}/realtime/turn_keys`, { "content-type": "application/json" }, '{"name":"x"}'],
      ["DELETE", `/accounts/${ACCT}/realtime/sfu_apps/${ACCT}`],
      ["POST", `/accounts/${ACCT}/r2/buckets`, { "content-type": "application/json" }, '{"name":"om-files-om-relay"}'],
      ["DELETE", `/accounts/${ACCT}/workers/scripts/om-relay?force=true`],
      ["PUT", `/accounts/${ACCT}/workers/scripts/om-relay-abcdefgh234567qr`, { "content-type": mpType }, mpBody],
      ["DELETE", `/accounts/${ACCT}/workers/scripts/om-relay-abcdefgh234567qr?force=true`],
    ];
    for (const [method, path, headers, body] of cases) {
      const u = upstream();
      const res = await handleSetupCall(call(method, path, { headers: { cookie: "session=1", "x-forwarded-for": "1.2.3.4", ...headers }, ...(body === undefined ? {} : { body }) }), u.f);
      expect(res.status, `${method} ${path}`).toBe(200);
      expect(u.seen).toHaveLength(1);
      expect(u.seen[0]?.url).toBe(`https://api.cloudflare.com/client/v4${path}`);
      expect(u.seen[0]?.init.method).toBe(method);
      expect(u.seen[0]?.init.redirect).toBe("manual");
      const sent = u.seen[0]?.init.headers as Record<string, string>;
      expect(Object.keys(sent).sort()).toEqual(body === undefined ? ["accept", "authorization"] : ["accept", "authorization", "content-type"]);
      expect(sent.authorization).toBe(TOKEN);
      expect(res.headers.get("set-cookie")).toBeNull(); // only safe headers come back
      expect(res.headers.get("access-control-allow-origin")).toBeNull(); // never any CORS
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ success: true, result: [] });
    }
  });

  it("passes Cloudflare's own refusal back as it came", async () => {
    const u = upstream(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] });
    const res = await handleSetupCall(call("GET", `/accounts/${ACCT}/workers/scripts`), u.f);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { errors: { code: number }[] }).errors[0]?.code).toBe(10000);
  });

  it("refuses every call that is not one of the installer's, before anything leaves", async () => {
    const refused: [string, string, Record<string, string>?, BodyInit?][] = [
      ["GET", "/accounts"], // the account list only with its one query
      ["GET", "/accounts?per_page=50&x=1"],
      ["GET", "/user/tokens"],
      ["GET", "/zones"],
      ["DELETE", `/accounts/${ACCT}/workers/scripts/om-relay`], // only the one query
      ["DELETE", `/accounts/${ACCT}/workers/scripts/someone-elses-worker?force=true`],
      ["PUT", `/accounts/${ACCT}/workers/scripts/someone-elses-worker`, { "content-type": "application/json" }, "{}"], // only OM's names
      ["PUT", `/accounts/${ACCT}/workers/scripts/om-relay-10`, { "content-type": "application/json" }, "{}"],
      ["GET", `/accounts/${ACCT}/workers/scripts/om-relay/content`],
      ["DELETE", `/accounts/${ACCT}/workers/scripts/om-relay-abcdefgh234567q?force=true`],
      ["GET", "/accounts/not-an-account/workers/subdomain"],
      ["GET", `/accounts/${ACCT}/workers/scripts/someone-elses-worker/settings`],
      ["PATCH", `/accounts/${ACCT}/workers/scripts/om-relay/settings`, { "content-type": "application/json" }, "{}"],
      ["PUT", `/accounts/${ACCT}/workers/scripts/om-relay/secrets`, { "content-type": "application/json" }, "{}"],
      ["GET", `/accounts/${ACCT}/realtime/sfu_apps/${ACCT}`],
      ["DELETE", `/accounts/${ACCT}/realtime/turn_keys`],
      ["PUT", `/accounts/${ACCT}/realtime/turn_keys/${ACCT}`, { "content-type": "application/json" }, "{}"],
      ["GET", `/accounts/${ACCT}/calls/apps`],
      ["GET", `/accounts/${ACCT}/r2/buckets`],
      ["DELETE", `/accounts/${ACCT}/r2/buckets/om-files-om-relay`],
      ["PUT", `/accounts/${ACCT}/workers/subdomain`, { "content-type": "text/plain" }, "{}"], // wrong body type
      ["PUT", `/accounts/${ACCT}/workers/scripts/om-relay`, { "content-type": "application/json" }, "{}"], // upload must be multipart
      ["PUT", `/accounts/${ACCT}/workers/subdomain`, { "content-type": "application/json" }], // no body
    ];
    for (const [method, path, headers, body] of refused) {
      const u = upstream();
      const res = await handleSetupCall(call(method, path, { ...(headers === undefined ? {} : { headers }), ...(body === undefined ? {} : { body }) }), u.f);
      expect(res.status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
      expect(u.seen).toHaveLength(0);
    }
    const u = upstream();
    expect((await handleSetupCall(new Request(`${SITE}/cf-setup/other`, { headers: { authorization: TOKEN } }), u.f)).status).toBe(404);
    expect(u.seen).toHaveLength(0);
  });

  it("serves OM's own page only: another site's page, a preflight or a missing token gets nothing", async () => {
    const u = upstream();
    const path = "/accounts?per_page=50";
    expect((await handleSetupCall(call("GET", path, { headers: { "sec-fetch-site": "cross-site" } }), u.f)).status).toBe(403);
    expect((await handleSetupCall(call("GET", path, { headers: { origin: "https://evil.example" } }), u.f)).status).toBe(403);
    const pre = await handleSetupCall(new Request(`${SITE}/cf-setup/client/v4${path}`, { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-headers": "authorization" } }), u.f);
    expect(pre.status).toBe(403);
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
    expect((await handleSetupCall(call("GET", path, { headers: { authorization: "" } }), u.f)).status).toBe(401);
    expect((await handleSetupCall(call("GET", path, { headers: { authorization: "Basic abc" } }), u.f)).status).toBe(401);
    expect(u.seen).toHaveLength(0);
  });

  it("never repeats the token, a body or an upstream error, and refuses redirects", async () => {
    const throwing = (() => Promise.reject(new Error(`boom ${TOKEN}`))) as unknown as typeof fetch;
    const res = await handleSetupCall(call("PUT", `/accounts/${ACCT}/workers/subdomain`, { headers: { "content-type": "application/json" }, body: '{"subdomain":"secret-body"}' }), throwing);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("tok_");
    expect(text).not.toContain("secret-body");
    expect(text).not.toContain("boom");
    const redirect = (() => Promise.resolve(new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }))) as unknown as typeof fetch;
    const r = await handleSetupCall(call("GET", `/accounts/${ACCT}/workers/scripts`), redirect);
    expect(r.status).toBe(502);
    expect(r.headers.get("location")).toBeNull();
    const big = await handleSetupCall(call("PUT", `/accounts/${ACCT}/workers/subdomain`, { headers: { "content-type": "application/json", "content-length": String(13 * 1024 * 1024) }, body: "{}" }), upstream().f);
    expect(big.status).toBe(413);
  });
});
