# ADR-0350 — Each device renews its 1:1 routes and delivery keys at half their life, and sends the renewal again until the contact acknowledges it (delivery, by delegation; fills a gap in MULTI_RELAY section 2.2, amends nothing)

- **Status:** Accepted.
- **Date:** 2026-12-19
- **Decided by:** the project's coordinating agent by delegation, under the operator's direction of 2026-12-14, 2026-12-18 and 2026-12-19 ("decide well", push good work; construction phase, no mature-product gates).
- **Amends:** nothing. [`MULTI_RELAY_AND_DELIVERY_RESILIENCE.md`](../docs/architecture/delivery/MULTI_RELAY_AND_DELIVERY_RESILIENCE.md) section 2.2 says delivery-key records "rotate or expire independently of RelaySet publication", section 2.1 that the effective set changes by a new RelaySet version and that "an old entry's overlap ends at its own `expires_at`", and [`SEALED_SENDER_DELIVERY_PROFILE.md`](../docs/architecture/delivery/SEALED_SENDER_DELIVERY_PROFILE.md) section 7 that a wrapper never outlives its delivery key or its route. Neither says when a device renews. This ADR answers that with the existing `RelaySet` control message (kind 6) and its ack (kind 7): no wire object, label, registry entry or vector changes. One local stored field is added (`Relationship.set_resend`, absent when unused).
- **Design sources read:** MULTI_RELAY_AND_DELIVERY_RESILIENCE.md in full; SEALED_SENDER_DELIVERY_PROFILE.md sections 4 and 5 and the expiry rules of section 7; ADR-0346 (the same gap for Room routes); the 1:1 route, delivery-key, RelaySet and ack code in `crates/om-core/src/flows.rs`, `route.rs` and `relayset.rs`. Not read in full: the other documents `design_gate.py needs` lists for `crates/om-core` (crypto, discovery, identity, metadata and time domains).

## Context

A 1:1 route entry and the delivery key bound to it last 90 days (`DELIVERY_KEY_TTL_S`). Nothing renewed them: the RelaySet changed only when a Home was added or retired. On day 90 every sender found the contact's only route and key ended, so a message could not be sealed and was refused. Every chat older than three months stopped working in both directions. A test that runs a chat for 100 days showed the send refused on day 90.

## Decision

1. **Renew at half life.** On every maintenance pass (after each transition: app open, a send, a poll), a device renews the routes it publishes to a contact once any of them, or the newest delivery key of any of them, has less than half the 90-day life left (day 45). The next RelaySet version names the **same** routes (same Home, capability and mailbox, so nothing changes at the Home) with a full 90 days from now, and each route gets a fresh delivery key whose signed record goes in the same message. A legacy entry with no recorded expiry keeps it and renews only its key. A device renews only when it can seal to the contact; otherwise it tries again on a later pass.
2. **Old keys stay until their own end.** A wrapper already sealed to an older key still opens. A receive key is forgotten only after its own end plus the clock skew, and only when a newer key for the same route is held. In steady state a device holds two keys per route.
3. **Send it again until the contact says it has it.** The Home keeps a wrapper for a week, so a contact whose phone is off when the renewal goes out would miss it and be cut off at day 90. The device sends the same signed record again, with fresh signed key records, every six days until the contact's ack names that version or a later one, or until the record is no longer the effective one or its keys have ended. A receiver that gets a record it already holds and that is its effective record acks it again, because the first ack may have been lost.
4. **Cost.** One control message each way per contact every 45 days, plus one more per week only while a contact is away. It stays well inside the Cloudflare free tier.

## Where did authority go?

Nowhere new. Each device still signs only its own RelaySet versions and its own key records, under the same signer and lineage rules (R-211, ADR-0161). The renewal changes no capability at the Home and no contact relationship. An ack only stops a resend; it cannot retire a route that is still published.

## Residual

- **Both sides away past day 90.** If a contact's device is off for so long that both its own keys and the renewed ones it missed have ended, neither side can seal to the other. Getting back then needs the reachability repair path ([`REACHABILITY_AND_OBJECT_REPAIR.md`](../docs/architecture/delivery/REACHABILITY_AND_OBJECT_REPAIR.md)) or a fresh introduction. Not built.
- In a multi-device relationship an ack from any of the contact's devices stops the resend; another of the contact's devices that missed the renewal learns it with the next renewal 45 days later, while its view of the old key lasts until day 90.
- A RelaySet lineage keeps at most 128 records; with one renewal every 45 days that lasts about 16 years. Compaction of old records is not built.

Design-Departures: none.
