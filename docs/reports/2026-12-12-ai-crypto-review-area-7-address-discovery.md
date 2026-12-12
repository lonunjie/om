# AI crypto review, area 7: finding people by name@domain

AI crypto review · 2026-12-12 · area 7 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit. The beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

- Read in full: ADR-0290; [`INVITES_INTROGATE_AND_SPAM.md`](../architecture/discovery/INVITES_INTROGATE_AND_SPAM.md) section 5.1 and [`DISCOVERY_FABRIC.md`](../architecture/discovery/DISCOVERY_FABRIC.md) section 7 (the
  MessageRequest objects and the IntroIdentityBinding); for area 1, the same day, the six domains the design gate names
  for `flows.rs`.
- Not read in full: the rest of [`DISCOVERY_FABRIC.md`](../architecture/discovery/DISCOVERY_FABRIC.md) and [`INVITES_INTROGATE_AND_SPAM.md`](../architecture/discovery/INVITES_INTROGATE_AND_SPAM.md),
  [`IDENTIFIER_SPOOFING_AND_DISPLAY.md`](../architecture/identity/IDENTIFIER_SPOOFING_AND_DISPLAY.md), ADR-0019, ADR-0020, ADR-0021, ADR-0040 and ADR-0130. No code changed.

## Code reviewed

- `discovery.rs` in full: address normalization (NFKC, case folding, UTS #39 identifier set and restriction level),
  domain and directory checks, the alias id, the well-known document and the look-alike skeletons.
- `flows/address.rs` in full: publishing, ticket rotation, lookup, verification of the record, pinning and the request.
- `flows.rs`: the intro signer derivation, and the address paths of MessageRequest acceptance (ticket counting, one
  request per requester, blocked requesters).
- `packages/om-provider-http`: how the well-known document and the descriptor are fetched (no credentials, no
  redirects, no referrer, size limits).

## Findings

No security flaw found. What a lookup checks before the person sees anything holds up: descriptor and ticket signed by
one intro key, both naming exactly this address and its id, the same request key in both, the ticket routed to the
address and unexpired, and the strict registry check of both bodies. The intro key is derived from a per-profile secret
and the alias id, so it never comes from public data alone. Four notes:

- **N7-1 (low): an address's request key never changes.** The HPKE key that seals contact requests to an address is
  made when the address is published and kept until it is removed; ticket rotation re-signs the same key. Someone who
  records requests at the Home and later takes the device can open every request ever sent to that address (the
  requester's descriptor and greeting). One-time invites do not have this exposure, because each has its own key.
  Recommended: a new request key with each ticket (about every 11 days), keeping the previous one only while the
  previous ticket is still accepted. The design permits either; this is a later improvement, not a fix.
- **N7-2 (note, accepted by ADR-0290): the first lookup trusts the domain and the directory.** Whoever runs the domain
  or the directory can answer the first lookup with their own key. The IntroIdentityBinding then binds the contact to
  whichever account accepted, so it does not reveal the swap. ADR-0290 states this as trust on first use; later
  changes are flagged. Key transparency for addresses (left open by ADR-0290) is what would close it; until then,
  comparing safety numbers is the check.
- **N7-3 (note): two addresses of one person can be linked.** Each address has its own intro and request keys, but the
  public descriptor of each names the same introduction service (the person's Home) and carries the same display
  label, so anyone who looks both up can tell they belong together. [`DISCOVERY_FABRIC.md`](../architecture/discovery/DISCOVERY_FABRIC.md) aims to reduce passive
  correlation between one person's aliases. Worth one line in the "Your address" screen, or a per-address label.
- **N7-4 (note): a hostile domain chooses where the browser goes next.** The well-known document can name any https
  host name as the directory, including one that resolves to a private network address. The fetch sends no
  credentials, follows no redirects and reads nothing without CORS, and browsers increasingly block public pages from
  reaching private addresses, so the exposure is a blind GET. No change suggested.

## Summary

No flaw. The one improvement worth queuing is a fresh request key per ticket, so a stolen device cannot open past
contact requests to a published address.
