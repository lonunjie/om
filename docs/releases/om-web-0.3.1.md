# OM web 0.3.1 (beta, private test)

OM is in beta. It has not been independently audited, and we make no security claims.

This is a private test build for the operator, not a public release (OM is in its construction phase, ADR-0340).

## What changed since 0.3.0

- **Sign in to Cloudflare no longer looks like a reload.** Cloudflare's sign-in page sent 0.3.0 straight back with
  `invalid_scope` ("The OAuth 2.0 Client is not allowed to request scope 'workers-scripts.write'"), so no Cloudflare page ever
  showed. The app now says plainly that Cloudflare turned the sign-in down and that the fault is ours, instead of "you did not
  allow it" or page one again. The pending sign-in is kept in localStorage, so a phone that comes back in another window still
  finds it; a return that finds none says to sign in again. The build now asks for the scopes OM's registered client lists,
  `workers-scripts.edit account-settings.read` (Workers Editor, Account Settings Read; `apps/web/.env.production`), which
  Cloudflare's sign-in page accepts.
- **A clean setup page.** A title and big choices: Easy, "Use Cloudflare login" or "Use your Cloudflare account + GitHub";
  Advanced, "Install on your own server" (coming later). Each choice has at most one short line; the Cloudflare one says the
  permission covers every Worker in the account (ADR-0130 rule 2). Details open from an info button beside each choice.

## Not in this release

Plugins and bridges are not built enough to ship and stay out (ADR-0345).
