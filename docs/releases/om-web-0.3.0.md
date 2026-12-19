# OM web 0.3.0 (beta, private test)

OM is in beta. It has not been independently audited, and we make no security claims.

This is a private test build for the operator, not a public release (OM is in its construction phase, ADR-0340). It carries
OM main as of its commit, with every feature that is on in release builds today.

## What it is for

- **Sign in to Cloudflare** (ADR-0349): a second way to set up your own delivery service from the first-run and Settings
  screens, with a Cloudflare sign-in and no GitHub or GitLab account. It shows only when the build carries the registered
  sign-in settings, and it deploys the signed relay release published alongside this web release. The deploy-button way
  stays.

## Not in this release

Plugins and bridges are not built enough to ship and stay out (ADR-0345).
