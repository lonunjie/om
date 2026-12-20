# OM web 0.3.2 (beta, private test)

OM is in beta. It has not been independently audited, and we make no security claims.

This is a private test build for the operator, not a public release (OM is in its construction phase, ADR-0340).

## What changed since 0.3.1

- **Sign in with Cloudflare works from the web app.** In 0.3.1 the sign-in and token exchange worked, but Cloudflare's API refuses
  calls made from a web page (its CORS preflight answers 400 with no allow-origin), so setup stopped. The web app now reaches
  Cloudflare's API through a small pass-through on the site that serves it, at `/cf-setup/client/v4` (ADR-0353). It forwards
  only the six calls setup makes, only for OM's own delivery-service names, only from OM's own page, and keeps and logs nothing.
  The permission is still handed back to Cloudflare right after setup, straight from the page. The pass-through ships in the
  release folder as `functions/` and is staged at the website repository's root.
- **Plain words on the setup page.** "Sign in with Cloudflare" ("Free. The quickest way.") is the first choice again, with "Set
  up with Cloudflare and GitHub" as the other way. The account-wide permission (ADR-0130 rule 2) and a sentence saying setup
  passes through OM's website, which keeps nothing, are behind the info button. An error that trying again cannot fix offers
  no "try again".

## Not in this release

Plugins and bridges are not built enough to ship and stay out (ADR-0345).
