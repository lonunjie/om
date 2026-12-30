# ADR-0452 — Several Beacons can be deleted together and one new one made (operator decision)

- **Status:** Accepted by the operator (Majal, 2026-12-30: "what if i want to delete both and start new?"). No security claim.
- **Date:** 2026-12-30
- **Amends:** [ADR-0377](ADR-0377-one-beacon-per-person-and-nothing-left-behind.md) decision 2 (the choices when the account has a Beacon already).
- **Design sources read:** the `client_endpoint_distribution` and `ux_accessibility_personalization` documents and ADRs in full; `discovery_first_contact` and `relay_reachability` by summary.

## Context

"Start over on this Beacon" deletes one Beacon. A person whose account holds two or more had to pick one and was left with the
others, still running in their account.

## Decision

1. Where the account has more than one Beacon and the person is choosing which to start over, the page also offers **Delete all
   and start new**.
2. It has its own confirmation that names each Beacon and what is lost: undelivered messages, guests' mailboxes, channel pages
   and recovery records; devices that use them stop working; there is no undo.
3. Only the Beacons the person was shown are deleted, and only in the account they confirmed. A Beacon that appeared since is
   left alone. If the sign-in is for another account, nothing is changed.
4. If a deletion fails after another went through, the page says some were deleted and no new one was made.
5. It is never offered as a default, and never where the person is recovering or adding a device, because those keep data.

## Where did authority go?

Nowhere. The person's own Cloudflare sign-in could already delete these; OM now does it for them after naming what is lost.
