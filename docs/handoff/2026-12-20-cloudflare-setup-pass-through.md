# Cloudflare sign-in setup on the web: the pass-through, 2026-12-20

Decision: [ADR-0353](../../decisions/ADR-0353-setup-pass-through-on-the-web-app-site.md) (operator: "build the passthrough"). Background:
[`2026-12-20-cloudflare-sign-in-from-the-web.md`](../reports/2026-12-20-cloudflare-sign-in-from-the-web.md).

## State

- The web build offers "Sign in with Cloudflare" again as the first card; "Set up with Cloudflare and GitHub" stays as the other
  way (`apps/web/.env.production`: client id on, `VITE_OM_CF_API_URL=/cf-setup/client/v4`).
- The pass-through is `deploy/cloudflare-pages/functions/cf-setup/[[path]].js`, a Pages Function with no imports. It forwards only
  the installer's six Cloudflare API calls, from OM's own page only, and keeps and logs nothing. Tests with a mock of Cloudflare:
  `apps/web/src/core/cfSetupPassthrough.test.ts`.
- [`apps/web/build/release.mjs`](../../apps/web/build/release.mjs) copies `functions/` into every release folder (covered by `SHA256SUMS` and the provenance);
  [`deploy/site-stage.mjs`](../../deploy/site-stage.mjs) puts it at the website repository's root as `functions/`, replacing what was there.

## To finish (operator, on emeth)

1. Sign and stage a new web release as usual (`deploy/release-sign-and-stage.sh <ver> <commit>`). The staged website branch now
   has `functions/` at its root as well as `public/`.
2. On the Pages preview, check `https://<preview>/cf-setup/client/v4/accounts?per_page=50` answers JSON with 401 "Sign in again."
   from a browser tab (that shows the function runs; the SPA would answer HTML).
3. Run one real setup on the preview or after go-live. The OAuth client's redirect address is `https://om.lonunjie.org/`, so the
   full sign-in works only on the production address; a preview can only show step 2.

## Not checked from the agent workspace

It cannot reach Cloudflare: that the website's Pages project compiles `functions/` from the repository root (its build settings
were not visible here), and the real multipart upload, workers.dev name creation and enabling through the function. If step 2
answers HTML, the Pages project's root directory is not the repository root; move `functions/` beside whatever that root is.

## If it ever needs removing

Set `VITE_OM_CF_API_URL` back to `https://api.cloudflare.com/client/v4` only if Cloudflare starts answering web pages; otherwise
comment out the client id (the sign-in card disappears and the GitHub way is the easy choice), then delete `functions/`.
