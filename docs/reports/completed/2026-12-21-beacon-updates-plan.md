# Updating Beacons made by the sign-in setup: findings and plan (2026-12-21)

> **Applied 2026-12-22 by ADR-0358**, which replaces this plan. The card was built. Two corrections: the capabilities document does not name the release a Beacon runs (a new owner-only read does, home-api.md section 3.6), and a Worker made by the deploy button is updated too when its name matches.

**Design sources read:** `apps/web/src/core/cloudflareInstall.ts` and `cloudflareSetup.ts` (what the sign-in deploys), ADR-0354 decision 12, Cloudflare's own Dynamic Workers pages (changelog 2026-03-24, pricing, limits, Durable Object facets). **Not read this session:** [`CLOUDFLARE_REFERENCE_DEPLOYMENT.md`](../../architecture/providers/CLOUDFLARE_REFERENCE_DEPLOYMENT.md), [`PROVISIONING_AND_BOOTSTRAP.md`](../../architecture/providers/PROVISIONING_AND_BOOTSTRAP.md) section 10 and [`CLIENTHOST_UPDATE_LIFECYCLE.md`](../../architecture/client/CLIENTHOST_UPDATE_LIFECYCLE.md) in full; the plan below must be checked against them before anything is built.

## Do Beacons made by the sign-in get updates at all?

No. The sign-in deploys one signed release into the person's own account once and stops (`deployRelay`). It never replaces a Worker it did not just make, and nothing re-deploys later. A Beacon stays on the release it was made with until the person redoes setup by hand.

## Worker Loader (a thin shell that loads OM's signed relay release)

It does not fit today.

- It is **beta** ("open beta for all paid Workers users", changelog 2026-03-24; no general-availability notice in the pages read).
- It is **paid-plan only** ("currently only available on the Workers Paid plan", pricing page). OM's promise is a free Beacon (ADR-0186, ADR-0304), so the free plan cannot host the shell.
- It can run loaded code as a Durable Object with SQLite (facets), so the technical shape would work on a paid plan.

Revisit when it is generally available on the free plan. Until then it would break the free-Beacon rule, so no ADR is proposed.

## Plan: an "Update your Beacon" card (not built)

1. Detect: the capabilities document already names the release the Beacon runs; the app already verifies the newest signed release (`fetchVerifiedRelease`). When the Beacon's is older, Settings > Beacon shows a card with one button. No pressure and no bar.
2. Update: the same sign-in as setup, then upload the verified release **over the same script name**, with `keep_bindings` for the setup-value secret (so the person is not asked for it again) and only appended Durable Object migrations (the release test `upgrade.test.ts` already enforces append-only). Hand the permission back as setup does.
3. Safety: check the signed release's migrations extend what the Beacon has applied; refuse otherwise. Never replace a Worker the app cannot show it made (the Worker's own `/` answer plus the matching setup-value hash).
4. Not built because step 2 changes a live Beacon and needs a design call on the secret binding and on rollback. A card with a button that cannot finish would be worse than no card.
