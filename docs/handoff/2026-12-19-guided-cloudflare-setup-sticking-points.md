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
| 1 | Step 2 | A GitHub or GitLab account is needed. Most people have never heard of either; sign-up has its own email check and sometimes a puzzle. This is the biggest barrier left. | Open: see "Way forward" |
| 2 | Steps 3 to 5 | The setup opens in a new tab. Phones often reload a tab left in the background, and the reload sent the person back to page one and both "I have it" presses. | **Fixed**: the page reopens on the setup step with "Welcome back" and the same value |
| 3 | Step 5 | Cloudflare often shows the address without `https://`. Pasted like that it was refused as "not a web address". | **Fixed**: `https://` is added when no scheme was typed (`http://` is still refused) |
| 4 | Step 5 | Pasting the Cloudflare dashboard, the deploy form or the GitHub page gave "not a delivery service" or "could not reach". | **Fixed**: caught before checking, with a pointer to the address that ends in workers.dev |
| 5 | Step 5 | A deployment that has just finished may not answer for a minute or two; the first check failed with no way forward. | **Fixed**: unreachable, server-error and not-a-delivery-service results add "wait a minute and check again" |
| 6 | Step 5 | Deployed without the setup value (empty or mistyped box): the refusal said to check the deployment but not where. | **Fixed**: says where in Cloudflare to set `OM_ADMISSION` (dashboard path not checked on a real account) |
| 7 | Steps 3, 5 | Copy said "this OM tab", which is wrong in the installed app. | **Fixed**: says "OM" |
| 8 | Step 4 | The published `lonunjie/om-relay` template (read 2026-12-19) is older than the template in this repository: two Durable Object migrations against six, no recovery store, alerts or call room. A delivery service set up today lacks those. | Open: publishing a newer template is an operator release step (signing) |
| 9 | Step 5 | A setup value from another device or an earlier attempt is a valid value, so the check passes, but this device's secret does not match and creating things fails later. OM cannot see the mismatch at check time. | Open: needs a check that proves the delivery service holds this device's value (a design question) |
| 10 | Settings > Message delivery | Moving to a new delivery service uses its own copy of the steps (`MoreServices.tsx`, `homeCopy.advanced.add.relay`), without fixes 3 to 7. | Open, small |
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

## Way forward for point 1 (operator question)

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
