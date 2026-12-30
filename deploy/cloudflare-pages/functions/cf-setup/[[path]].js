// SPDX-License-Identifier: AGPL-3.0-or-later
// OM's setup pass-through (ADR-0353). A Cloudflare Pages Function that ships next to site/ in every web release folder, so the
// site that serves the web app answers on its own origin at /cf-setup/client/v4/... and forwards ONLY the few Cloudflare API
// calls that the "Sign in with Cloudflare" setup makes (ADR-0349). Cloudflare's API refuses calls made from a web page (it sends
// no CORS headers), so the page calls this instead, on its own origin, and no CORS is needed at all.
//
// Rules (keep them; they are the ADR):
// - Only the exact method and path pairs in ROUTES pass. Everything else is refused before anything leaves.
// - Only same-origin browser calls: a request another site's page makes is refused, and no CORS header is ever sent.
// - Stateless: no storage, no binding, no console output. The token, bodies and answers are never logged or kept, and no error
//   text ever repeats the token, a body or an upstream error.
// - Only the person's token and the body's type are forwarded upstream: no cookie, no address, no other header of theirs.
// Plain JavaScript with no imports, so it needs no build step and reads the same in the release folder as here.

const PREFIX = "/cf-setup/client/v4";
const UPSTREAM = "https://api.cloudflare.com/client/v4";
const MAX_BODY = 12 * 1024 * 1024; // the relay Worker upload is well under this; Cloudflare's free plan caps a Worker at 3 MB
const ACCOUNT = "[0-9a-f]{32}";
const SCRIPT = "om-relay(?:-(?:[2-9]|[a-z2-7]{16}))?"; // the names the installer may use (cloudflareInstall.ts), never a Worker it did not make
const REALTIME = "(?:sfu_apps|turn_keys)";

/** method, path pattern (after PREFIX), the only query allowed, and the body type it must carry ("" = no body). */
const ROUTES = [
  ["GET", new RegExp("^/accounts$"), "per_page=50", ""],
  ["GET", new RegExp(`^/accounts/${ACCOUNT}/workers/subdomain$`), "", ""],
  ["PUT", new RegExp(`^/accounts/${ACCOUNT}/workers/subdomain$`), "", "json"],
  ["GET", new RegExp(`^/accounts/${ACCOUNT}/workers/scripts$`), "", ""],
  // "Start over on this Beacon" (ADR-0377 decision 2): the person's own choice, after being told what is lost.
  ["DELETE", new RegExp(`^/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}$`), "force=true", ""],
  ["PUT", new RegExp(`^/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}$`), "", "multipart"],
  ["POST", new RegExp(`^/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/subdomain$`), "", "json"],
  // Help for calls (ADR-0381): what is set on the Beacon (to leave it alone), and the forwarding app and TURN key in the person's account.
  ["GET", new RegExp(`^/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/settings$`), "", ""],
  ["GET", new RegExp(`^/accounts/${ACCOUNT}/realtime/${REALTIME}$`), "", ""],
  ["POST", new RegExp(`^/accounts/${ACCOUNT}/realtime/${REALTIME}$`), "", "json"],
  ["DELETE", new RegExp(`^/accounts/${ACCOUNT}/realtime/${REALTIME}/[0-9a-f]{32}$`), "", ""],
  // Files on the Beacon (ADR-0425): the person's own bucket for them.
  ["POST", new RegExp(`^/accounts/${ACCOUNT}/r2/buckets$`), "", "json"],
];

const TOKEN = /^Bearer [A-Za-z0-9._~+/=-]{20,4096}$/;
const JSON_TYPE = /^application\/json(?:;\s*charset=utf-8)?$/i;
const MULTIPART_TYPE = /^multipart\/form-data;\s*boundary=[A-Za-z0-9'()+_,./:=?-]{1,70}$/i;

const SAFE_HEADERS = {
  "content-type": "application/json",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

/** A refusal in Cloudflare's own answer shape, so the installer reads it like any failed call. Never echoes the request. */
const refuse = (status, message) =>
  new Response(JSON.stringify({ success: false, errors: [{ code: 0, message }], result: null }), { status, headers: SAFE_HEADERS });

/**
 * Handles one call. `upstream` is the fetch that reaches Cloudflare (the platform's own fetch in production, a mock in tests).
 * @param {Request} request
 * @param {typeof fetch} upstream
 * @returns {Promise<Response>}
 */
export async function handleSetupCall(request, upstream) {
  const url = new URL(request.url);
  // Same origin only. Browsers send Sec-Fetch-Site on every fetch and Origin on every call that is not GET or HEAD.
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return refuse(403, "Only OM's own page can use this.");
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== url.origin) return refuse(403, "Only OM's own page can use this.");
  if (request.method === "OPTIONS") return refuse(405, "Not allowed."); // a preflight means another origin: no CORS, ever

  if (!url.pathname.startsWith(`${PREFIX}/`)) return refuse(404, "Not a setup call.");
  const path = url.pathname.slice(PREFIX.length);
  const query = url.search.startsWith("?") ? url.search.slice(1) : url.search;
  const route = ROUTES.find(([m, p, q]) => m === request.method && p.test(path) && q === query);
  if (route === undefined) return refuse(404, "Not a setup call.");

  const auth = request.headers.get("authorization") ?? "";
  if (!TOKEN.test(auth)) return refuse(401, "Sign in again.");

  const headers = { authorization: auth, accept: "application/json" };
  let body;
  const kind = route[3];
  if (kind !== "") {
    const type = request.headers.get("content-type") ?? "";
    if (!(kind === "json" ? JSON_TYPE : MULTIPART_TYPE).test(type)) return refuse(415, "Not a setup call.");
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MAX_BODY) return refuse(413, "Too large.");
    try { body = await request.arrayBuffer(); } catch { return refuse(400, "Not a setup call."); }
    if (body.byteLength === 0 || body.byteLength > MAX_BODY) return refuse(body.byteLength === 0 ? 400 : 413, body.byteLength === 0 ? "Not a setup call." : "Too large.");
    headers["content-type"] = type;
  }

  let res;
  try {
    res = await upstream(`${UPSTREAM}${path}${query === "" ? "" : `?${query}`}`, { method: request.method, headers, body, redirect: "manual" });
  } catch {
    return refuse(502, "Cloudflare could not be reached.");
  }
  if (res.status >= 300 && res.status < 400) return refuse(502, "Cloudflare answered in a way setup does not expect.");
  // Cloudflare's answer goes back as it came, with only safe headers: nothing of it is read, kept or logged here.
  return new Response(res.body, { status: res.status, headers: SAFE_HEADERS });
}

/** Cloudflare Pages entry point for /cf-setup/* (functions/cf-setup/[[path]].js). */
export const onRequest = (context) => handleSetupCall(context.request, (input, init) => fetch(input, init));
