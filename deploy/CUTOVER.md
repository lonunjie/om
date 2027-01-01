# Cutover: `om.lonunjie.org` becomes the OM app (beta)

> **2026-12-28 (ADR-0417):** the app's address is now `https://omchat.app` (Pages project `omchat`, direct upload).
> **2027-01-01:** publishing there runs on GitHub ([`README.md`](README.md), "Publishing a signed web release"). `om.lonunjie.org` redirects (301) to `https://omchat.app` (ADR-0417). The steps below are the 2026 cutover record.

Today `https://om.lonunjie.org` is the static marketing site (`lonunjie/om.lonunjie.org`, Cloudflare Pages project
`om-lonunjie`, git-connected, no build, serves `public/`, push to `main` = production). The app becomes the site
(ADR-0178): the signed web bundle is served at the origin root; with no identity it shows the prerendered landing.

Nothing below touches production until step 6, which is the operator's.

## Serving model (no Pages settings change)

The Pages project keeps serving `public/` from git. For a release, the repo's `public/` is replaced by the verified
`site/` of the signed release folder (bundle, `bundle-manifest.json`, `_headers`). Never edit a file in it: the service
worker rejects any byte that differs from the manifest.

The repo has no `release/` folder and no "Deploy to Cloudflare" source: ADR-0186 removed them (people set up their own delivery service from onboarding).

## Steps

0. Steps 1 to 3 in one run, from the vault machine: `deploy/release-sign-and-stage.sh <version> <commit>` (it builds the frozen commit, tags it `om-web-<version>`,
   records the digest-log line and pushes the preview branch; publishing is then the commands it prints). It first stops unless that commit
   passed its checks ([`require-checks.mjs`](require-checks.mjs); needs `gh`, signed in).
1. Build and sign: `cd "$OM/apps/web" && node build/release.mjs --sign-from-vault` (it picks the
   newest online key that is valid now; delegation v1 and its key expire 2027-01-26, see
   [`docs/reports/2026-12-11-release-delegation-renewal-2027-01.md`](../docs/reports/2026-12-11-release-delegation-renewal-2027-01.md);
   the PQ co-signature is required). Then
   `node verify.mjs --require-signed` inside the produced folder.
2. Stage on a branch of `om.lonunjie.org` (never `main`): `node deploy/site-stage.mjs <release folder> <website repo>`
   refuses an unverified folder, replaces `public/` with `site/` and writes nothing else.
3. Push the branch. Pages builds a preview at `https://<hash>.om-lonunjie.pages.dev` (noindex).
4. Verify on the preview URL: headers (CSP, Trusted Types, Permissions-Policy) equal `apps/web/csp.ts` output; the SW
   registers at scope `/`; manifest and icons load; the PWA installs; first load shows the landing with the beta banner;
   the SW update check passes against the manifest signature; offline reload works; no request leaves the origin except
   the configured Home.
5. Rollback: revert the cutover commit on `main` (Pages redeploys the old `public/`) or roll back to the previous
   deployment in the Pages dashboard. Installed PWAs keep working offline and update only to manifests that verify
   against the pinned roots.
6. **Operator only:** merge the branch to `main` (push = production). A custom domain for the Home
   (`home.om.lonunjie.org`) comes later via `infra/dns.tf` in hq, never the dashboard.

## Checks on the preview

- Exactly one CSP header (the `_headers` file in `public/`).
- Old marketing deep links disappear; unknown paths get the SPA fallback.
- The old site registered no service worker, so nothing stale is cached on returning visitors.
