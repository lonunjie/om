// SPDX-License-Identifier: AGPL-3.0-or-later
// The owner page of review and tester links (ADR-0461), at `GET /review` on a Beacon with OM_REVIEW=1. One self-contained page:
// no outside request, the setup secret stays in the page's memory and goes only to this Beacon, in the `om-admission` header.
import { toBase64Url } from "@om/home-wire";

const STYLE = `
:root{color-scheme:light dark}body{font:16px/1.4 system-ui,sans-serif;max-width:32rem;margin:0 auto;padding:1rem}
label{display:block;margin:.75rem 0 .25rem}input,button{font:inherit;padding:.6rem;border-radius:.5rem;border:1px solid #888;box-sizing:border-box}
input:not([type=checkbox]){width:100%}button{margin-top:.75rem;min-height:2.75rem}
li{margin:.75rem 0;list-style:none}ul{padding:0}output{display:block;word-break:break-all;margin-top:.5rem}
`;

const SCRIPT = `
const $ = (id) => document.getElementById(id);
let secret = "";
const say = (t) => { $("status").textContent = t; };
const call = async (method, path, body) => {
  const r = await fetch(path, { method, headers: { "om-admission": secret, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(r.status === 401 ? "That setup secret is not right" : "That did not work (" + r.status + ")");
  return r.status === 204 ? null : r.json();
};
const b64 = (s) => btoa(s).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
const day = (t) => t === null ? "no expiry" : "until " + new Date(t * 1000).toLocaleDateString();
async function list() {
  const { links } = await call("GET", "/v1/review/links");
  $("links").replaceChildren(...links.map((l) => {
    const li = document.createElement("li");
    li.textContent = (l.label || "Link") + ": " + l.state + ", " + l.live + " of " + l.limit + " accounts, " + day(l.expires_at) + " ";
    if (l.state !== "revoked") {
      const b = document.createElement("button");
      b.textContent = "Revoke";
      b.onclick = () => { if (confirm("Revoke this link and end its accounts?")) run(async () => { await call("DELETE", "/v1/review/links/" + l.id); await list(); }); };
      li.append(b);
    }
    return li;
  }));
}
const run = (f) => { say(""); f().catch((e) => say(e.message)); };
$("unlock").onsubmit = (e) => { e.preventDefault(); secret = $("secret").value.trim(); run(async () => { await list(); $("unlock").hidden = true; $("main").hidden = false; }); };
$("new").onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    const days = Number($("days").value);
    const { token } = await call("POST", "/v1/review/links", { label: $("label").value.trim(), limit: Number($("limit").value), expires_at: $("forever").checked ? null : Math.floor(Date.now() / 1000) + days * 86400 });
    const link = $("app").value.trim().replace(/\\/+$/, "") + "/#test/" + token + "." + b64(location.origin);
    $("made").textContent = link;
    $("copy").hidden = false;
    $("copy").onclick = () => navigator.clipboard.writeText(link).then(() => say("Copied"));
    await list();
  });
};
`;

const escapeAttribute = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${String(c.charCodeAt(0))};`);

export function reviewPage(app: string): Response {
  const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test links</title><style nonce="${nonce}">${STYLE}</style></head>
<body><h1>Test links</h1>
<form id="unlock"><label for="secret">Setup secret</label><input id="secret" type="password" autocomplete="off" required><button>Open</button></form>
<div id="main" hidden>
<form id="new"><label for="app">App address</label><input id="app" type="url" value="${escapeAttribute(app)}" required><label for="label">Who is it for</label><input id="label" maxlength="40">
<label for="limit">Accounts at once</label><input id="limit" type="number" min="2" max="100" value="20" required>
<label for="days">Days it works</label><input id="days" type="number" min="1" max="365" value="14" required>
<label><input id="forever" type="checkbox"> No expiry (store review)</label><button>New link</button></form>
<output id="made"></output><button id="copy" type="button" hidden>Copy link</button>
<p>A link is shown only once</p><ul id="links"></ul></div>
<p id="status" role="status"></p><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
