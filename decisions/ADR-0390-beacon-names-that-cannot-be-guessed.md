# ADR-0390 — A new Beacon's address cannot be guessed

- **Status:** Accepted (by delegation, 2026-12-25; builds R9 of [`ADVERSARIAL_RESILIENCE.md`](../docs/threat-model/ADVERSARIAL_RESILIENCE.md)). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Decided by:** agent
- **Amends:** the script names in [ADR-0349](ADR-0349-cloudflare-sign-in-setup-without-a-code-host-account.md) decision 5, [ADR-0353](ADR-0353-setup-pass-through-on-the-web-app-site.md) decision 2 and [ADR-0376](ADR-0376-setup-names-cloudflare-and-explains-the-beacon.md) point 1.

## Context

A Beacon was `om-relay` (or `om-relay-2` to `-9`) under the account's workers.dev name, so knowing that name gave the address. A free Beacon counts every request against a daily allowance, refused ones too.

## Decision

1. Setup with a Cloudflare sign-in names a new Beacon `om-relay-` and 16 random base32 characters (80 bits).
2. The old names stay valid: they are found, updated, taken over and deleted as before. Nothing is renamed.
3. The installer, the address check and the setup pass-through accept the old and the new form and no other.
4. A new account's workers.dev name is made as before.

## Consequences

- It protects against guessing only, not against anyone who holds a link.
- The nine-name limit no longer applies.
- A retry after an upload whose answer was lost uses another name, so a calls app or TURN key made for the lost try stays unused in the person's account.
- An app from before this decision does not recognise a new-form name: it cannot update that Beacon, and its setup does not see it.
- The deploy-button template still proposes `om-relay`.

## Where did authority go?

Nowhere. Only the name of the script in the person's own account changes.
