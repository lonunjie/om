# Guided free Cloudflare setup: where a non-technical person gets stuck, 2026-12-19

Roadmap row: "Setup with nothing to install: a guided free Cloudflare delivery service per person (ADR-0186, ADR-0304)".
Operator direction (2026-12-12): most people cannot install software, so most people's delivery service runs on Cloudflare's
free tier through this guided setup; self-hosting is for advanced people.

Design sources read: [`AGENT_UX_BRIEF.md`](../ux-design/AGENT_UX_BRIEF.md) (the setup section), ADR-0186, [`HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY.md`](../architecture/providers/HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY.md) sections 1 to 3, the
first-run setup code (`packages/om-ui/src/onboarding/RelaySetup.tsx`, `apps/web/src/core/relaySetup.ts`,
`packages/om-provider-http/src/admission.ts` and `config.ts`), its copy (`apps/web/src/copy/en.ts` `onboardingCopy.relay`, the
copy test), the deploy template (`infra/cloudflare-home/release/template`: [`README.md`](../../README.md), [`wrangler.json`](../../infra/cloudflare-home/release/template/wrangler.json), [`package.json`](../../package.json),
`.dev.vars.example`) and the published `lonunjie/om-relay` [`wrangler.json`](../../infra/cloudflare-home/release/template/wrangler.json). Cloudflare's public pages read: Deploy to Cloudflare
buttons, workers.dev routing, claim deployments. Not read in full: the other documents `design_gate.py needs` lists for these
paths (client distribution, discovery, delivery and the full UX domain documents).

Method: the flow walked as a person on a phone would meet it, from the code and copy. No real Cloudflare or GitHub account was
made, and no phone or browser run was done.

## The flow as a person meets it

1. "Get started", then "OM is different" with one button, "Set up my own, free".
2. "Before you start": two accounts, Cloudflare and GitHub or GitLab, each confirmed with "I have it".
3. "Set up your delivery service": the 64-character setup value with a copy button, four steps, "Open Cloudflare setup" (a new tab
   to Cloudflare's deploy form for `lonunjie/om-relay`).
4. In Cloudflare: sign in, connect GitHub or GitLab, paste the value into the `OM_ADMISSION` box, deploy, wait for the build.
5. Back in OM: paste the address, "Check and continue". OM asks the address who it is and stores it only if it answers as a
   delivery service that asks for the setup value.

## Sticking points found

| # | Where | What happens to the person | Status |
|---|---|---|---|
| 1 | Step 2 | A GitHub or GitLab account is needed. Most people have never heard of either; sign-up has its own email check and sometimes a puzzle. This is the biggest barrier left. | **Built** (ADR-0349): a Cloudflare sign-in from the app; client registered, screens built, first private test pending. See "Follow-up 2" |
| 2 | Steps 3 to 5 | The setup opens in a new tab. Phones often reload a tab left in the background, and the reload sent the person back to page one and both "I have it" presses. | **Fixed**: the page reopens on the setup step with "Welcome back" and the same value |
| 3 | Step 5 | Cloudflare often shows the address without `https://`. Pasted like that it was refused as "not a web address". | **Fixed**: `https://` is added when no scheme was typed (`http://` is still refused) |
| 4 | Step 5 | Pasting the Cloudflare dashboard, the deploy form or the GitHub page gave "not a delivery service" or "could not reach". | **Fixed**: caught before checking, with a pointer to the address that ends in workers.dev |
| 5 | Step 5 | A deployment that has just finished may not answer for a minute or two; the first check failed with no way forward. | **Fixed**: unreachable, server-error and not-a-delivery-service results add "wait a minute and check again" |
| 6 | Step 5 | Deployed without the setup value (empty or mistyped box): the refusal said to check the deployment but not where. | **Fixed**: says where in Cloudflare to set `OM_ADMISSION` (dashboard path not checked on a real account) |
| 7 | Steps 3, 5 | Copy said "this OM tab", which is wrong in the installed app. | **Fixed**: says "OM" |
| 8 | Step 4 | The published `lonunjie/om-relay` template (read 2026-12-19) is older than the template in this repository: two Durable Object migrations against six, no recovery store, alerts or call room. A delivery service set up today lacks those. | Open: publishing a newer template is an operator release step (signing) |
| 9 | Step 5 | A setup value from another device or an earlier attempt is a valid value, so the check passes, but this device's secret does not match and creating things fails later. OM cannot see the mismatch at check time. | Open: needs a check that proves the delivery service holds this device's value (a design question) |
| 10 | Settings > Message delivery | Moving to a new delivery service uses its own copy of the steps (`MoreServices.tsx`, `homeCopy.advanced.add.relay`), without fixes 3 to 7. | **Fixed** (follow-up): fixes 2 to 7 ported, with its own reload mark |
| 11 | Everywhere | No skip: a person who cannot make the two accounts cannot use OM at all. | Accepted by ADR-0186 (no built-in delivery service) |

## Not checked (no real accounts or phone)

- Whether Cloudflare asks for a card for SQLite Durable Objects on the free plan (its docs say they are on the free plan; the
  template README says no payment method is needed).
- Whether a new Cloudflare account must verify its email, or choose its workers.dev subdomain, before the first deployment.
- The exact label of the `OM_ADMISSION` box on the deploy form, the deploy button's name, and whether the form shows the
  description from [`package.json`](../../package.json) `cloudflare.bindings`.
- The dashboard path in fix 6 (Workers & Pages, your Worker, Settings, Variables and Secrets) on today's dashboard.
- Whether the deploy form works well in a phone browser.
- The e2e spec `apps/web/e2e/production.spec.ts` was updated for fix 2 but not run here (no Playwright browsers in this
  workspace); it runs in the batched pre-release check.

## Way forward for point 1 (superseded by ADR-0349, see Follow-up)

Cloudflare's claim deployments (developers.cloudflare.com/workers/platform/claim-deployments) create a temporary account, deploy a
Worker with Durable Objects into it, and give the person a link to claim it into their own Cloudflare account, with no GitHub.
The claim link must be claimed within 60 minutes, account creation has a proof-of-work check, and the docs do not say whether
secrets are supported. It would remove the GitHub step. Open questions before any build: who calls the provisioning API (the
app itself in the person's browser, or a SeedLife service, which ADR-0043 and design-gate rule 5 make a dependency question),
how the setup value reaches the Worker, and how updates reach a Home that has no repository. Not decided; not built.

## Done in this job

- `RelaySetup`: `withScheme`, `isSetupPage`, the wait-and-retry line, the fix line after a refusal, and an optional
  `resume` service that reopens on the setup step.
- `@om/provider-http`: `hasPendingAdmission` (read only).
- Web adapter (`apps/web/src/core/relaySetup.ts`): marks the setup step as shown when the value is shown, clears the mark when an
  address is connected; `resume` is true only with both the mark and a pending value, so a pending value alone (as in the e2e
  rehearsal) does not skip the first pages.
- Copy: steps rewritten for a phone, "this OM tab" removed, new lines `justDeployed`, `wrongPageInAddress`, `welcomeBack`,
  `cloudflare.fixValue`.
- Tests: `RelaySetup.test.tsx` (23, three new and five updated), `relaySetup.test.ts` (one new), `admission.test.ts` (one new),
  `en.test.ts`; `tsc -b` and eslint on the changed files.

## Follow-up, same day: no GitHub account (ADR-0349) and the Settings fixes

Design sources read: [`PROVISIONING_AND_BOOTSTRAP.md`](../architecture/providers/PROVISIONING_AND_BOOTSTRAP.md) in full (sections 4, 9 and 10 already specify a Cloudflare OAuth
installer with PKCE and token custody), the provisioning paragraph of [`CLOUDFLARE_REFERENCE_DEPLOYMENT.md`](../architecture/providers/CLOUDFLARE_REFERENCE_DEPLOYMENT.md), ADR-0186, [`verify-relay.mjs`](../../infra/cloudflare-home/release/verify-relay.mjs), the
web release verifier. Cloudflare pages read: claim deployments and the temporary accounts changelog, OAuth clients (create,
authorize, integration endpoints), the self-managed OAuth announcement. Not read in full: the rest of what `design_gate.py needs`
lists for these paths.

**Choice:** a Cloudflare sign-in from the app (Authorization Code + PKCE, public client, no secret, no OM server), which the
audited design already names, over claim deployments (not in the design; Cloudflare says to call it from a backend and never
expose its token in a browser; 60-minute claim; secrets undocumented) and a pasted API token (the design says people should not
paste long-lived tokens). Trade-offs and the comparison are in ADR-0349.

**Built:** `apps/web/src/core/cloudflareInstall.ts`: the profile from build settings (off unless complete), PKCE sign-in with a
30-minute, one-try pending entry in session storage, revocation, the signed relay release fetched and verified with the web
release's pinned chain plus the Worker's digest, and the deployment (never replaces an existing Worker: picks a free script name;
creates the workers.dev name if missing; setup value as a secret binding; workers.dev on, previews off). Endpoints are in
`.env.production`; client id, scopes and release folder are left for the operator. Tests: `cloudflareInstall.test.ts` (9).

**Settings fixes:** `MoreServices.tsx` (add a backup or move) now has the bare-address, pasted-setup-value, pasted-setup-page,
wait-and-check-again and where-to-fix lines, and a reloaded tab reopens the add steps with "Welcome back" (mark
`relay-add-shown-v1`, set when the steps show the value, cleared when a backup is added). "this OM tab" removed from the help
line. Tests: two new and two updated in `home.test.tsx`, one new in `homeSettings.test.ts`.

**Operator steps before the sign-in path can be switched on (Majal):** register a public OAuth client in a Cloudflare account
(redirect URI and allowed CORS origin: the OM web app's address; scopes for Workers Scripts Write and Account Settings Read),
verify its domain with the TXT record, put the client id and scope names in `apps/web/.env.production`; have the release script
publish the signed relay files (`relay-manifest.json`, `relay/worker.js`) on the web release's own origin and set
`VITE_OM_RELAY_RELEASE_URL`. The published `lonunjie/om-relay` template is still older than the repository's (point 8): that
needs the signing on emeth. Nothing was published or signed in this job.

**Not checked (no real account):** whether api.cloudflare.com accepts a web page's requests with an OAuth token (CORS); if not,
only the native shells can use this path and the web keeps the deploy button. Also: the scope names, whether a public client may
ask for account-wide Workers write, the token answer's shape, the multipart upload with a secret binding and migration steps on a
new account, and creating a workers.dev name for a brand-new account.

**Next job:** once the client is registered, wire the first-run choice "Sign in to Cloudflare" (copy must say the permission
covers every Worker in the account, ADR-0130 rule 2), the return handling, account choice, progress and failure lines, and the
same in Settings; then try it once with a real new account.

## Follow-up 2, same day: the client is registered; screens and relay publishing built

Design sources read: ADR-0349 and this note, [`PROVISIONING_AND_BOOTSTRAP.md`](../architecture/providers/PROVISIONING_AND_BOOTSTRAP.md) sections 4, 9 and 10 (re-read), ADR-0130 rule 2, the
constitution digest's consent rules, the first-run and Settings setup code and copy, [`release-sign-and-stage.sh`](../../deploy/release-sign-and-stage.sh), [`site-stage.mjs`](../../deploy/site-stage.mjs),
[`infra/cloudflare-home/release/build.mjs`](../../infra/cloudflare-home/release/build.mjs) and [`verify-relay.mjs`](../../infra/cloudflare-home/release/verify-relay.mjs). Cloudflare pages read: the List OAuth Scopes reference (example scope
`account.read`), the task-based OAuth consent post (scope `workers-scripts.write`), the API permissions reference. **Not read in full:**
the other documents `design_gate.py needs` lists for these paths (client distribution, discovery, metadata, the rest of the
provider documents) and the constitution beyond the digest.

**Wired:** `.env.production` has the client id (public), the scopes `workers-scripts.write account.read` and
`VITE_OM_RELAY_RELEASE_URL=https://om.lonunjie.org/relay-release/`. First run leads with "Sign in to Cloudflare" (intro, the
account-wide permission line, the account line, Stop-if-payment), keeps "Or set it up with GitHub or GitLab instead". The return
lands on the app's root page; the landing page is skipped and the setup finishes there (signing in, checking the signed files,
setting up, checking the address, saving), with a choice when the person has several accounts, "Check again" when a new address
does not answer yet (its address shown), and a line for each failure. Settings > Message delivery > add a backup has the same block;
a return started there is moved to `/settings/delivery` before the app reads it (`routeSignInReturn` in `main.tsx`), and the
section opens by itself. The permission is handed back right after the deployment (kept only across the account choice); if that
fails, the person is told where to remove it.

**Release script:** builds and signs the relay release when its version is not logged yet, appends its digest-log line to main with
the web line, and stages it under `public/relay-release/` (verified by its own verifier in `site-stage.mjs --relay`). A relay version
already logged is not re-signed: the website's copy is kept after checking its manifest digest against the log. The relay version is
now 0.4.0 (the source changed after 0.3.0 was logged on 2026-11-23; adds migration `v6`, the call room). The vault may ask for its
password twice (two signings).

**Tests:** `CloudflareSignIn.test.tsx` (5), `cloudflareSetup.test.ts` (7), one new case in `RelaySetup.test.tsx`, copy test extended
(the permission line names "Workers" and says every one in the account); `home.test.tsx`, `homeSettings.test.ts`, `relaySetup.test.ts`,
`cloudflareInstall.test.ts`, `template.test.ts` still pass; `tsc -b` for `om-ui` and `apps/web`; eslint on the changed files. Not run:
the release script itself (needs the vault on emeth), e2e, the full check.

**First private test (Majal):** run the next web release on emeth (`deploy/release-sign-and-stage.sh <version> <commit>`, "go live");
it also signs and publishes relay 0.4.0. Then, in a fresh browser profile on om.lonunjie.org: Get started, Sign in to Cloudflare,
sign in with the account that owns the client, allow, and watch the lines. If it stops at "OM could not reach Cloudflare from this
browser", the API refuses web pages (CORS) and the deploy button stays the web path. If the sign-in page refuses the scopes, compare
the client's scopes with the two in `.env.production`.

## 0.3.1: why "Sign in to Cloudflare" only reloaded, and fewer words (2026-12-19, afternoon)

The operator tested 0.3.0 on an Android phone: tapping **Sign in to Cloudflare** "just reloads. Nothing happens", right after the
tap, and the setup screens were "very intimidating. Too many words explaining things."

**Cause (seen, not guessed):** opening the authorize address the app builds, in a browser that was not signed in, Cloudflare at
once redirects back to `https://om.lonunjie.org/?error=invalid_scope&error_description=...The OAuth 2.0 Client is not allowed to
request scope 'workers-scripts.write'.&state=...`. The same answer comes for `account.read`, `account:read`, `workers_scripts:write`,
`workers-platform.write` and `account-settings.read` alone: OM's registered client (id `1cc6df9f0c59140abc984bb2958e51c4`) allows
none of them. Cloudflare's docs name `account.read` (List OAuth Scopes) and `workers-scripts.write` (task-based consent post) as
real scope ids, so the client registration is what lacks them. **Operator step:** in the Cloudflare dashboard, edit OM's OAuth
client and add the scopes Workers Scripts Write and Account Read (ids `workers-scripts.write`, `account.read`), or tell the next job
which ids the client has so `.env.production` can match them. Nothing in the app can fix this.

0.3.0 then showed "You did not allow it" in a desktop browser, and page one again on the phone (the pending entry was in
sessionStorage, which an installed app on Android can lose when the return lands in another window, and a return with no pending
entry was not treated as a return at all).

**Changed:** `finishSignIn` reports an error that the sign-in page sent without asking the person (`invalid_scope`,
`invalid_client`, `unauthorized_client`, `invalid_request`, ...) as `refused`, with its own line ("Cloudflare turned down OM's
sign-in. That is a problem on our side, not yours."), even when the pending entry is gone; only `access_denied` is "declined".
`isSignInReturn` counts any `?state=` with `code` or `error`, so a return never falls back to page one; with no pending entry it
says to sign in again. The pending entry lives in localStorage (`browserSignInStore`, falling back to sessionStorage). Setup
screens: page one is one sentence, the sign-in button, the permission line under it (ADR-0130 rule 2, always shown) and small
"Learn more" / "Advanced" disclosures; Before you start keeps one short line per account with the advice behind "Learn more"; the
deploy steps are four short lines with the extra help behind "If setup stops". The passkey line (R-164) stays visible.

**Still unchecked:** everything after the consent screen (token exchange from a page, CORS on the API, the upload), since the
sign-in cannot get past the scope refusal until the client is fixed.

**Scopes corrected (same evening):** the operator's dashboard shows OM's client lists **Workers Editor (`workers-scripts.edit`)**
and **Account Settings Read (`account-settings.read`)**. With those two ids and the client id, Cloudflare's authorize page goes on
to its login page; with `workers-scripts.write account.read` it returns `invalid_scope`. `.env.production` and the tests now ask for
exactly `workers-scripts.edit account-settings.read`, so no change to the client is needed. Cloudflare also refuses a `state`
shorter than 8 characters; OM's state is 16 random bytes (22 characters), so keep any test or change at 8 or more. Still unchecked:
the consent screen, the token exchange from a page (CORS), whether `account-settings.read` lets `GET /accounts` list the account,
and the upload.

**Setup page as choice cards (same evening, operator: "the onboarding should be clean", "each choice is a big button"):** page
one is "Set up your delivery service", then **Easy** (Use Cloudflare login; Use your Cloudflare account + GitHub) and **Advanced**
(Install on your own server, coming later, not pressable), built with `SetupChoice` (`packages/om-ui/src/onboarding`): the card is
the button, one short line, an info button opens the details in place. The Git way is labelled GitHub only: Cloudflare's deploy
form may offer GitLab, but nobody here has tried it, so its info says so. The operator wrote "home relay"; the title keeps
"delivery service" (plain-words rule, AGENT_UX_BRIEF section 7, copy test); change it only on the operator's word. The e2e specs'
headings and button names were updated but the e2e suite was not run.

**Making the client public (late evening):** the first real sign-in reached Cloudflare's consent step and was refused with
"This is a private application and can only be authorized by members of the developer's account". That is expected for a
private client. Cloudflare's OAuth client docs (developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/ and the
`PATCH /accounts/{account_id}/oauth_clients/{id}` API reference, read 2026-12-19) say promotion to public needs a client
name, a **logo URL** (`logo_uri`, no format or size documented), a **client URL** (`client_uri`) whose host has passed
**TXT-record domain verification** (`cloudflare_oauth_client_publisher=...`, polled for up to two days), and at least one
non-identity scope. Privacy policy and terms URLs (`policy_uri`, `tos_uri`) are optional. No manual review is described.
**Public is permanent** (no way back to private), and once the host is verified the client URL's domain cannot change.
The `lonunjie.org` zone's records live in `lonunjie/hq` `infra/dns.tf` (applied with `bin/lonunjie-tofu`, never the
dashboard), so the TXT record belongs there under the name the dashboard shows. The live icon
`https://om.lonunjie.org/icons/icon-512.png` can serve as the logo now; logo drafts in the SeedLife family are in
`docs/ux-design/assets/identity/r13-lonunjie-family/`. A logo hosted on om.lonunjie.org is published through the signed web
release.

**Verification host (2026-12-20):** the client URL is `https://om.lonunjie.org/` (operator: "OM is OM", kept apart
from lonunjie.org). The `cloudflare_oauth_client_publisher=` TXT record sits on `om.lonunjie.org` beside its proxied
CNAME (Cloudflare's DNS refuses only A/AAAA next to a CNAME) in `lonunjie/hq` `infra/dns.tf`, applied with
`bin/lonunjie-tofu apply`, which now takes its token from the agent vault on any workstation. The logo was uploaded to
the client directly as a PNG (OM mark v1, `docs/ux-design/assets/identity/om-mark-v1/`).
