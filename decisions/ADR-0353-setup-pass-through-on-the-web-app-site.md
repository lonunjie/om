# ADR-0353 — The web app reaches Cloudflare's API for the sign-in setup through a small, stateless pass-through on the site that serves it (operator decision, departs from ADR-0349's "no server in the path")

- **Status:** Accepted by the operator (Majal, 2026-12-20: "build the passthrough"). This is a new element the operator chose, not an ADR by delegation; it departs from one sentence of ADR-0349 (below) and amends no audited text. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-20
- **Builds on:** ADR-0349 (Cloudflare sign-in setup), ADR-0186 (every person runs their own delivery service), ADR-0130 rule 2 (account-wide grant, never called limited to OM; verified release only), R-261, R-262 (token custody), ADR-0178 (the web app installs from any conforming origin), design gate rule 5 (SeedLife's accounts are not a product dependency).
- **Design sources read:** ADR-0349 in full; [`PROVISIONING_AND_BOOTSTRAP.md`](../docs/architecture/providers/PROVISIONING_AND_BOOTSTRAP.md) sections 4, 9 and 10; the 2026-12-20 report [`2026-12-20-cloudflare-sign-in-from-the-web.md`](../docs/reports/2026-12-20-cloudflare-sign-in-from-the-web.md) with the operator's recording of a real sign-in; `apps/web/src/core/cloudflareInstall.ts` and `cloudflareSetup.ts`; the service worker's fetch rule (`apps/web/src/sw/sw.ts`); the web deploy kit ([`README.md`](../deploy/README.md), [`CUTOVER.md`](../deploy/CUTOVER.md), [`deploy/site-stage.mjs`](../deploy/site-stage.mjs), [`apps/web/build/release.mjs`](../apps/web/build/release.mjs)). **Also read:** the constitution digest's operatorless rules (C-01 to C-07) and SOFTWARE_SUPPLY_CHAIN_AND_UPDATES's PWA executable-origin section. **Not read in full:** the other client, discovery, delivery and UX documents `tools/design_gate.py needs` lists for `apps/web` and `deploy/`, and the constitution beyond the digest's consent and operatorless rules.

## Context

On 2026-12-20 the operator recorded a real sign-in on om.lonunjie.org. Cloudflare's sign-in and token exchange work from the page (`dash.cloudflare.com/oauth2/token` answers with `access-control-allow-origin` for OM's origin and gives a bearer token: `expires_in` 3599 seconds, scopes `workers-scripts.edit account-settings.read`, no refresh token). The next call, `GET api.cloudflare.com/client/v4/accounts`, never leaves the browser: its CORS preflight gets `400` with no `access-control-allow-origin`, so the browser refuses it. Cloudflare's API does not answer web pages. It is a browser rule, not a permission problem, and the page cannot work around it. A native shell has no such rule, but none exists yet, so on the web the sign-in path could not work at all, and the person needs a GitHub account for the deploy button.

## Decision

1. **A pass-through on the web app's own site.** The site that serves the web app answers at `/cf-setup/client/v4/...` with a small Cloudflare Pages Function ([`deploy/cloudflare-pages/functions/cf-setup/[[path]].js`](../deploy/cloudflare-pages/functions/cf-setup/[[path]].js)) that forwards a call to `https://api.cloudflare.com/client/v4/...` and hands the answer back. The page calls it on its own origin, so no CORS is involved.
2. **Only the installer's six calls pass,** by exact method and path, everything else is refused before anything leaves: list accounts (`GET /accounts?per_page=50`, no other query), read and create the account's workers.dev name (`GET`/`PUT /accounts/{id}/workers/subdomain`), list Workers (`GET /accounts/{id}/workers/scripts`), upload a Worker (`PUT /accounts/{id}/workers/scripts/{name}`, multipart) and turn it on at workers.dev (`POST /accounts/{id}/workers/scripts/{name}/subdomain`). `{id}` is a 32-hex account id; `{name}` is only one of the names the installer may use (`om-relay`, `om-relay-2` to `om-relay-9`), so the pass-through cannot touch a Worker OM did not make, even with a valid token. JSON calls must carry a JSON body type and the upload a multipart one; bodies are capped at 12 MiB.
3. **OM's own page only.** A call that another site's page makes is refused (`Sec-Fetch-Site` other than `same-origin`, or an `Origin` that is not the site's own); a preflight is refused, and no CORS header is ever sent, so no other origin can use it from a browser.
4. **Stateless.** No storage, no binding, no console output; the function never reads the token or a body except to forward them. Only the token (`Authorization: Bearer`), the body's type and `accept` go upstream: no cookie, address or other header of the person's. Answers come back with only safe headers (`no-store`, `nosniff`, no referrer, `default-src 'none'`). A refusal or failure says what happened in fixed words and never repeats the token, a body or an upstream error; redirects are refused, not followed.
5. **The web build uses it; native shells call Cloudflare directly.** `VITE_OM_CF_API_URL` may now be a path on the app's own origin (`/cf-setup/client/v4` in `apps/web/.env.production`) or an https address (a native shell's `https://api.cloudflare.com/client/v4`). Sign-in, token exchange and revocation still go straight from the page to `dash.cloudflare.com`, which allows it.
6. **The token is handed back right after setup, as before** (ADR-0349 decision 3): the revocation goes straight to Cloudflare, not through the pass-through.
7. **It ships with every release.** The function is copied into each web release folder next to `site/` ([`apps/web/build/release.mjs`](../apps/web/build/release.mjs)), so it is covered by `SHA256SUMS` and, for a signed release, by the provenance signed with the release key. [`deploy/site-stage.mjs`](../deploy/site-stage.mjs) copies it to the website repository's `functions/` from the verified folder and replaces whatever was there, so the site never runs a function that is not part of the release. Any copy deployed on Cloudflare Pages from a release folder has its own pass-through.
8. **Words.** Behind the setup card's info button, next to the account-wide line (ADR-0130 rule 2), one sentence says the setup steps pass through OM's website for that minute and that it keeps nothing. Nothing new is on the card itself (operator, 2026-12-19: clean screens).

## What passes through, and for how long

| What | Lifetime | Who could misuse it while it passes |
|---|---|---|
| The Cloudflare access token | At most one hour by Cloudflare's own expiry; in practice the minute or two of setup, then revoked. No refresh token exists. | Whoever controls the site's function could use it, while it lives, for anything the scopes allow: every Worker in that account, not only OM's (the grant is account-wide, PROVISIONING section 4). |
| Account ids and names, the workers.dev name, the list of the account's Worker names | Answers of one setup | The same party could read them. |
| The signed relay Worker and its configuration | Persistent (it is the delivery service) | A changed function could deploy different code than the signed release the page verified. |
| The delivery service's setup value (`OM_ADMISSION`, sent as a secret binding in the upload) | Persistent (it stays in the delivery service) | Whoever saw it could register devices on that person's delivery service. It does not open any message: messages stay end-to-end encrypted and the delivery service never holds a key to read them. |

No message, contact, key or identity of the person ever passes through it: only these setup calls, once.

## Where did authority go?

For the minutes of one setup, the party that serves the web app gains the ability to act on the person's Cloudflare account within the token's scopes. That is close to the trust the person already places in whoever serves the web app ([`SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md`](../docs/architecture/providers/SOFTWARE_SUPPLY_CHAIN_AND_UPDATES.md), "PWA executable-origin limitation": a fully compromised web origin can serve malicious code whatever the signatures say), with one difference: the web app's code is signed and checked by the service worker, and the function is not checked by the page. The function is signed as part of the release folder, so what was released is auditable, but a person cannot check what the site runs at the moment of setup. Before this ADR the token never left the person's device except to Cloudflare (ADR-0349, "Where did authority go?"); this is the departure, accepted by the operator.

Constitution (digest C-02, C-04 to C-06): it is a convenience of one distribution, optional and replaceable. It holds no account, key, plaintext or log, nothing already set up depends on it, and the deploy button, a self-served copy and native shells reach the same result without it. Design gate rule 5: the pass-through runs on the account that serves om.lonunjie.org, on Cloudflare's free Pages plan (a setup is six calls; the free plan's daily allowance covers far more setups than OM has people), so OM does not rely on money there. If it is gone, existing delivery services keep working and setup falls back to the deploy button (PROVISIONING section 4). It is a convenience of the official site, like the default Home (ADR-0183), not a protocol element.

## Residual risk and mitigations

- **A compromised or malicious site operator could keep or misuse a token while it lives, or change what is deployed.** Mitigations: the function ships inside the release folder, hashed and signed with the release; the site runs only the function from a verified release (site-stage); its code is short and public; the token is revoked at once; the path allowlist limits what a stolen call can do through the function itself (it does not limit a token copied out by a changed function); the deploy-button way (no pass-through) stays offered beside it; a person can serve their own copy of the web app with its own pass-through; native shells skip it.
- **Logs.** The function writes no logs. Cloudflare's own request logging for Pages Functions is off unless the site's owner turns on a live tail, which shows the `Authorization` header redacted. The token is never in a URL.
- **Abuse as a proxy.** It forwards only the six calls, only with a token, only from the site's own page, and only to Cloudflare's API. Its cost is bounded by the free plan's allowance.
- **Copies on other hosts.** A copy served from a host without Pages Functions has no pass-through; the OAuth client's redirect address is om.lonunjie.org, so the sign-in does not work on copies anyway, and the deploy-button way does.

## Consequences

- Built: the function and its tests with a mock of Cloudflare's API (`apps/web/src/core/cfSetupPassthrough.test.ts`); `readInstallProfile` accepts a same-origin path; the web build turns the sign-in back on; release and site-stage carry `functions/`.
- **Unchecked from the agent workspace** (it cannot reach Cloudflare): that the website's Pages project picks up `functions/` at the repository root (it should: Pages compiles `functions/` from the project root for git-connected projects, and `wrangler pages deploy` reads `./functions` beside `site/`), and the whole setup against a real account through it. The first live run on a preview of the website is that check.
- If Cloudflare's API later answers web pages, the web build can point `VITE_OM_CF_API_URL` back to the API and the function can be removed.

## Amendment 2026-12-24: a seventh call, deleting a Beacon

"Start over on this Beacon" and "Remove my Beacon too" ([ADR-0377](ADR-0377-one-beacon-per-person-and-nothing-left-behind.md) decisions 2 and 3) need one more call, so the pass-through forwards seven, not six. Wherever the text above says six calls, read seven.

- **Delete a Worker:** `DELETE /accounts/{id}/workers/scripts/{name}?force=true`. Exactly that query, no body. `{id}` and `{name}` are limited as in decision 2, so it can only name a Worker with one of the installer's names. Any other delete is refused before anything leaves.
- **What it adds to the risk.** A person's token already allowed deleting Workers, so no scope was added. A mistaken or misused call through the function can now delete a Beacon and what is stored on it, where before it could only replace its program. The page therefore deletes only the account and Beacon the person confirmed by name (ADR-0377 decision 2).
- The other rules hold unchanged for it: OM's own page only, stateless, nothing kept or logged. The pass-through test covers the accepted form and the refused ones.

## Amendment 2026-12-25: the calls that set up help for calls

[ADR-0381](ADR-0381-setup-turns-on-help-for-calls.md) adds these to the seven, by exact method and path, with no query. `{id}` and `{name}` are limited as in decision 2, and `{kind}` is only `sfu_apps` or `turn_keys`:

- **What is set on the Beacon:** `GET /accounts/{id}/workers/scripts/{name}/settings`, read only. The answer carries the names of all settings and the values of plain ones, so that nothing the owner set is replaced. The page looks at names only.
- **The app and the key:** `GET` and `POST /accounts/{id}/realtime/{kind}`, and `DELETE /accounts/{id}/realtime/{kind}/{thing}`, where `{thing}` is a 32-hex id. The page deletes only what carries the name setup gave it.
- **What it adds to the risk.** The answer to `POST` carries a new secret, once. A changed function could keep it and use that person's Realtime allowance. It opens no call and no message. The function here stores and logs nothing, as before.
- These calls are made only by a build that asks for the Realtime scope, and work only with a token that has it.
