# Design summary: provider_deployment_supply_chain

<!-- sources: 9f0c9034e37202aa10f48d3c2f580483c9dc2ce4ba0ccba8c5a2ca072e2c2ced -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Read the originals in full when you change a provider contract, setup, update or release code.

## Providers are replaceable
- Cloudflare is a reference, never a dependency: no vendor id in identity, events or wire semantics; a custom server and a later provider use the same public contracts. [ADR-0014; CLOUDFLARE_REFERENCE_DEPLOYMENT §Failure independence; ADR-0049]
- Every person sets up their own Beacon; there is no built-in default one. A hosted group or company Home may invite its members. [ADR-0186 §Decision]
- A T0 guest mailbox on the inviter's Home stays bounded, revocable, non-chainable and on the sponsor's budget, with a 30-day overlap on revocation. [HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY §3.2; HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY §8]
- Roles run by one operator are one observer; a host or sponsor does not serve members' app code by default. [HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY §8]

## What a provider role must not be able to do
- Holding a relay, directory, recovery store, IntroGate, blob or push role gives no decryption, no account signing and no account authority. Colocation adds observations, not authority. [IMPLEMENTATION_INTERFACES §Negative-capability contracts]
- Provider-local administration uses per-resource capabilities, never AccountID. Bearer capabilities never appear in URLs, cookies, logs or redirects; private responses are `no-store`. [IMPLEMENTATION_INTERFACES §Provider-resource administration capabilities]
- A transport only carries ciphertext; failover never lowers security. [IMPLEMENTATION_INTERFACES §NetworkTransport]
- Home API changes are versioned and capability-advertised; errors come from the registry; unknown major versions fail closed. [ADR-0133 §Decision]
- An optional feature such as the wake channel carries no content or identity, and a client without it falls back to polling. [HOME_WAKE_CHANNEL §1; ADR-0185]

## Cost and quota
- Zero paid budget is enforced before billable use; unknown cost state fails safely. Do not hardcode vendor free-tier numbers in Core. [ADR-0018; CLOUDFLARE_REFERENCE_DEPLOYMENT §Free-plan and billing guardrails]
- The free setup is Worker plus SQLite Durable Object; R2, D1, Pages stay optional. [ADR-0034; ADR-0186 §Decision]

## Setup, deploy, update
- Every path activates a signed, digest-pinned, verified release; nothing builds or auto-deploys a branch head. [PROVISIONING_AND_BOOTSTRAP §10; ADR-0130 §Decision]
- Provisioning tokens live only for the session and are revoked; say the grant covers the whole account. Never store them in the app origin. [PROVISIONING_AND_BOOTSTRAP §4; ADR-0349 §Decision]
- The setup pass-through forwards only the installer's listed calls, stores and logs nothing. [ADR-0353 §Decision]
- Setup and update may also make a forwarding app and a TURN key in the person's account; a refusal never stops the Beacon, and the owner's own values are never replaced. Off in a build unless its scope is set, which needs the OAuth client to list it; the web build sets `realtime.write`. [ADR-0381 §Decision; ADR-0381 §Turning it on]
- Updating a Beacon is the owner's tap: verified, newer, known migrations only; never delete, rename or move a Durable Object class without its own decision. No automatic rollback. [ADR-0358 §Decision]
- Automatic deploy needs two independent monitor observations; none exist, so do not claim independent checking. [SOFTWARE_SUPPLY_CHAIN_AND_UPDATES §6; ADR-0358]

## Release trust
- TUF-style roles with offline threshold root; dependencies and CI actions pinned; no bypass key; a monitor or log never signs. [SOFTWARE_SUPPLY_CHAIN_AND_UPDATES §3; SOFTWARE_SUPPLY_CHAIN_AND_UPDATES §4; SOFTWARE_SUPPLY_CHAIN_AND_UPDATES §7]
- Algorithms are authorized by the pinned root policy; unknown required ones fail closed. [SOFTWARE_SUPPLY_CHAIN_AND_UPDATES §4; ADR-0036]
- S0 custody is one person holding a 2-of-3; never call it multi-party. [SOFTWARE_SUPPLY_CHAIN_AND_UPDATES §2026-09-23 S0 release-root resolution]

## Advisories
- No kill switch, remote disable or master key: clients raise their own floors; a peer floor needs root-threshold signatures and never lowers a stored floor. [VULNERABILITY_RESPONSE_AND_SECURITY_ADVISORIES §6. Raising the floor; ADR-0104]
