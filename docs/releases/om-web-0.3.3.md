# OM web 0.3.3 (beta, private test)

OM is in beta. It has not been independently audited, and we make no security claims.

This is a private test build for the operator, not a public release (OM is in its construction phase, ADR-0340).

## What changed since 0.3.2

- **"Sign in with Cloudflare" can now create the delivery service.** In 0.3.2 the sign-in and the first setup steps worked, but
  Cloudflare refused the Worker upload with `403 No access to the specified resource.`: the sign-in only granted the Editor
  role, which cannot create a Worker, and a new account has none yet. OM's registered client now lists Workers Admin
  (`workers-scripts.admin`) and Account Settings Read, and the build asks for exactly those (`apps/web/.env.production`).
- **What the person is asked to allow** is unchanged in kind: the permission is account-wide (ADR-0130 rule 2) and the words
  behind the info button already say OM may manage every Worker in the account. It now includes creating and deleting
  Workers. OM hands the permission back (revokes it) right after setup, and the setup only creates or replaces its own
  `om-relay` Worker names (ADR-0353).

## Not in this release

Plugins and bridges are not built enough to ship and stay out (ADR-0345).
