# ADR-0308 — An address's request key changes with each ticket (delegated; additive)

- **Status:** Accepted for engineering. Amends ADR-0290 rule 4 (ticket rotation) additively. No wire change: the
  descriptor and the ticket already carry the request key. No security claim: the beta keeps saying "not independently
  audited; no security claims".
- **Date:** 2026-12-12
- **Decided by:** crypto review agent, from note N7-1 of the AI crypto review done at the owner's direction
  ([`2026-12-12-ai-crypto-review-area-7-address-discovery.md`](../docs/reports/2026-12-12-ai-crypto-review-area-7-address-discovery.md)),
  under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them
  yourself. Decide well.").
- **Scope:** `core_kernel`, discovery by address (ADR-0290): when a published address's ticket is renewed.
- **Builds on:** ADR-0290, ADR-0131,
  [`INVITES_INTROGATE_AND_SPAM.md`](../docs/architecture/discovery/INVITES_INTROGATE_AND_SPAM.md) (the request key is
  published in the signed descriptor and may be repeated in the signed ticket; tickets are rotatable).

## Context

A published address is a reusable invite. Until now its HPKE request key was made once, when the address was
published, and kept for as long as the address stayed up. Contact requests are sealed to that key and pass through the
Home, which can keep them. Anyone who later took the key from the device (a stolen or seized phone, a leaked state
file) could open every request ever sent to the address that the Home or anyone on the path had kept: who wrote, their
greeting, their reply route.

## Decision

1. **A new key with each new ticket.** When Core renews an address's ticket (within 3 days of its end, or once its
   uses are spent, at most hourly), it also makes a new request key. The descriptor and the ticket it signs name the new
   key. Publishing an address still makes its first key.
2. **The previous key serves the previous ticket only.** The key before it is kept only to open requests on the
   previous ticket, which ADR-0290 keeps accepting so that a lookup made just before a renewal still works. A request
   is opened with the key of the ticket it names, and its digest must be that key's.
3. **Wiped when its ticket ends.** When the previous ticket's end passes, Core drops that ticket and wipes its key.
   A key taken from the device therefore opens at most the requests of the last two tickets: about 14 to 17 days of
   requests, not the address's whole life.
4. **The Accept names the key that was used.** A pending request records the digest of the key it was sealed to, and
   accepting it binds that digest, so a request that arrived on the previous ticket completes after a renewal.
5. **Older records.** A record made before this change has no previous key; its previous ticket keeps using the
   current key, as before, until its next renewal.

## Consequences

The address and its intro key, the lookup, trust on first use and the wire are unchanged; a lookup simply finds the
newer key after a renewal. Requests that a device already opened are kept as before, so this protects only requests
not yet opened and copies held elsewhere. Core tests: `tickets_rotate_and_the_previous_one_still_works`
(`crates/om-core/tests/discovery.rs`) now checks that the key changes, that a request on the previous ticket is opened
and accepted through to an active contact, and that the previous key is wiped when its ticket ends.
