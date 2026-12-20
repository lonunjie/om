# Cloudflare sign-in from the web app: what happened and the way forward, 2026-12-20

Design sources read: ADR-0349 (in full), ADR-0130 rule 2, ADR-0186 (decision 2, through the brief), the setup section of
[`AGENT_UX_BRIEF.md`](../ux-design/AGENT_UX_BRIEF.md), the 2026-12-19 setup handoff. Not read in full: the other documents
`tools/design_gate.py needs` lists for `apps/web` and `packages/om-ui` (client distribution, discovery, delivery and the
full UX domain documents).

## What happened

The OAuth client went public and verified on 2026-12-20. On om.lonunjie.org the operator signed in and allowed the
request; Cloudflare sent the browser back with a code, and the token exchange at `dash.cloudflare.com/oauth2/token`
succeeded (otherwise the flow would have stopped at "sign_in"). The next request, `GET api.cloudflare.com/client/v4/accounts`
with the token, failed as a network error (status 0), which the app shows as `blocked`.

From a web page, a request that fails with no status is almost always the browser refusing it under CORS: the request
carries an `Authorization` header, so the browser first asks api.cloudflare.com whether this origin may call it, and
the answer did not allow it. Cloudflare's docs describe CORS for the OAuth client (`allowed_cors_origins`, which covers
the token endpoint that did work) but say nothing about the API itself. This could not be tested from the agent
workspace (its network does not reach api.cloudflare.com). One other cause fits the same symptom: an error answer
(for example 403 because the scopes do not allow listing accounts) that carries no CORS headers. The browser's console
tells the two apart: "blocked by CORS policy ... preflight" is CORS; a 403 line is the scope.

ADR-0349 named this risk ("Unchecked without a real account: whether Cloudflare's API answers a browser page's requests
made with an OAuth token (CORS). If it does not, the web app cannot use this path and only the native shells can; the
deploy button stays the web path").

## Done now

- The web build leaves the sign-in out (`apps/web/.env.production`, client id commented with the reason), so the setup
  page shows one easy choice that works: **Set up with Cloudflare and GitHub**. The code stays for the native shells.
- Copy (operator: "I don't understand the messaging myself"): short card lines, the account-wide permission (ADR-0130
  rule 2) behind the info button and on Cloudflare's own consent page, an error that says what happened and what to do,
  and no "try again" when trying again cannot help.

## Ways to bring the sign-in back on the web (operator's choice)

1. **If the console shows a 403** (scope, not CORS): add the scope Cloudflare needs to list accounts, or skip the account
   list and ask for the account another way; switch the client id back on. Small, no design change.
2. **Native shells** (desktop and mobile apps): no CORS there; ADR-0349 already covers it. Waits for the shells.
3. **A setup helper**: a tiny open-source Worker that only forwards the setup calls to api.cloudflare.com and adds CORS
   headers, keeping nothing. Anyone can run one; the web build would point to one. Where authority goes: whoever runs the
   helper sees the person's account-wide token for the few minutes of setup. Run by SeedLife it becomes a dependency on
   SeedLife's account (design gate rule 5), so it would need an ADR, a clear label like the default Home's beta label
   (ADR-0183) and the operator's yes. Not built.

## Update, same day: confirmed CORS, and the pass-through is built

The operator recorded a real sign-in (browser network log). The token exchange answered 200 with `access-control-allow-origin`
for OM's origin (bearer token, `expires_in` 3599, scopes `workers-scripts.edit account-settings.read`, no refresh token). The
preflight for `GET api.cloudflare.com/client/v4/accounts` answered **400 with no `access-control-allow-origin`**, so the browser
refused the call; OM then revoked the token (200). So it is CORS (way 1 above does not apply), not the scope.

The operator chose way 3, run on the web app's own site: [ADR-0353](../../decisions/ADR-0353-setup-pass-through-on-the-web-app-site.md). The sign-in
card is back as the first choice. What passes through, its lifetime, the remaining risk and the mitigations are in the ADR;
release steps and what is unchecked are in [`2026-12-20-cloudflare-setup-pass-through.md`](../handoff/2026-12-20-cloudflare-setup-pass-through.md).

