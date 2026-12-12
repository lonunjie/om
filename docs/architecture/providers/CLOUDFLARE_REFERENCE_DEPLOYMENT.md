# Cloudflare Reference Deployment Profile

## Purpose

The initial OM implementation deliberately uses **user-owned Cloudflare accounts** as a frictionless personal infrastructure substrate while keeping Cloudflare outside canonical identity/protocol semantics.

Cloudflare is a reference deployment and bootstrap convenience, not OM's central relay fleet.

## v1 personal model

> **2026-09-24 (ADR-0112):** the same code base is also the **first T1 hosted-Home reference**, multi-tenant from
> W0: one Durable Object per hosted mailbox, per-member quotas, a host console, and no ClientHost deployed into the
> mailbox account. See [`HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY.md`](HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY.md) §4.1–4.2.

```text
Alice owns CF account -> Alice Worker / SQLite DO
Bob owns CF account   -> Bob Worker / SQLite DO
```

Preferred operatorless provisioning is a provider-native **Deploy to Cloudflare** public template where feasible: Cloudflare deploys the template into the user's own account and can automatically provision supported bound resources. The template's first step is a verifier that deploys only a signed, digest-pinned release checked against the distribution's TUF metadata, never a branch head, and it stays behind as the update controller ([`PROVISIONING_AND_BOOTSTRAP.md`](PROVISIONING_AND_BOOTSTRAP.md) §10, ADR-0130). OAuth + Authorization Code/PKCE remains an optional convenience for richer in-client automation; its scopes are account-wide, so tokens are short-lived and not retained (§4 there). Users should not paste long-lived API tokens.

**Roles in one deployment are one observer (ADR-0130 rule 4).** The reference Home serves the ContactDescriptor, the
IntroGate and the mailbox from one account, so that account's operator can link them. As defense in depth the
reference still separates them: distinct Workers/Durable Object namespaces and hostnames per role, per-role
credentials, and no shared request logs. This limits what one leaked credential or log exposes; it is not a
non-collusion claim.

## workers.dev discovery

Workers accounts have configurable `workers.dev` subdomains and every Worker receives a `<worker>.<account-subdomain>.workers.dev` FQDN. That gives a personal user a zero-domain HTTPS locator for:

- signed `ContactDescriptor` / `IntroductionServiceDescriptor`;
- IntroGate endpoints;
- relay API ingress;
- minimal human install/contact landing page.

The FQDN is a replaceable alias/locator, not AccountID. Cloudflare recommends custom domains/routes for production/business-critical uses, so organizations/FQDN owners should publish domain-scoped OM discovery under domains they control.

## Minimal zero-payment core

| OM capability | Cloudflare option | v1 status |
| --- | --- | --- |
| HTTPS API / personal discovery / IntroGate | Worker | core |
| bounded mailbox/queue/rate-limit/ticket state | SQLite Durable Object | core |
| small temporary encrypted blob spool | SQLite DO, tightly bounded | optional core optimization |
| encrypted large/offline blobs | R2 | optional expansion |
| richer organizational/search directory | D1 | optional |
| richer landing/site content | Pages | optional |
| STUN/TURN/SFU | Realtime | default forwarding provider for group calls above the direct-connection limit, on the owner's own account, behind OM's own hard stop (ADR-0304); optional otherwise |

SQLite Durable Objects are available on Workers Free. Cloudflare documents that exceeding a Workers Free DO limit causes further operations of that type to fail until reset, so OM monitors and sheds/fails over before the hard edge.

## Why R2 is not mandatory

R2 includes free monthly usage but Cloudflare requires an R2 subscription/checkout to enable it, and usage-based products can require billing/payment setup. Therefore the baseline "set up OM without entering a card" path must not depend on R2.

R2 remains a good `BlobStore` for users who enable it. Alternatives remain equally valid.

## File/data routing

```text
small message -> DO queue
online file   -> P2P/LAN where policy permits
small temporary offline blob -> bounded DO spool if implementation benchmarks allow
large/offline media -> configured BlobStore (R2/S3/WebDAV/etc.)
archive/backup -> configured encrypted StoragePool
```

Exact DO blob thresholds are implementation benchmarks, not wire-protocol constants.

## Free-plan and billing guardrails

Provider adapters expose quota/cost semantics. A policy such as `monthly_paid_budget = 0` is enforced before billable resource use.

Cloudflare product behavior differs:

- Free SQLite DO: hard failure after documented Free limits;
- R2: subscription/usage-based product with included free allowance;
- Realtime TURN/SFU: one shared 1,000 GB monthly egress allowance, then $0.05 per GB, with no documented spending cap (read 2026-12-12), so the Home meters TURN and forwarding itself and stops at its budget, 900 GB by default, unless the owner chose a paid limit (ADR-0304). Whether a payment method is needed before Realtime can be used is rechecked at setup.

OM never assumes "free tier" means one universal billing model.

## Provisioning independence

No OM-controlled provisioning service is required. `ProvisioningMethod` supports:

- Deploy-to-Cloudflare/public template deployment;
- CLI/manual Wrangler deployment;
- Terraform/OpenTofu/IaC;
- optional reference-distribution OAuth client;
- third-party distribution OAuth clients;
- future provider-native provisioning.

Cloudflare's current Deploy-to-Cloudflare flow is tied to public GitHub/GitLab repositories, so it is a convenience path rather than the only bootstrap path. Mirrored/manual/IaC deployment remains documented. Every path deploys the same verified release artifact; none builds from a mutable branch (R-261).

If any reference provisioning client or source forge is blocked/revoked, existing identities and communication continue.

## Failure independence

Users may configure multiple relays/providers. Diversity across provider/account/ASN/region is more meaningful than several endpoints sharing one failure domain.

Cloudflare-specific resource IDs never appear in AccountID, canonical events, or required wire semantics.
