# ADR-0306 — Hybrid post-quantum groups now, on the draft MLS suite, with an easy move to the final code point (operator decision; departures)

- **Status:** Operator decision, recorded by delegation. Built in stages (see "Built").
- **Date:** 2026-12-12
- **Decided by:** the operator, 2026-12-12: "PQ group chats: when will standards be finalized? Can we use what's best now and just plug crypto agility to it so when it's time to upgrade, it's easy to move?", "Humans are now out of the question for crypto review", and "You can start the AI review. It's OK." The details below were chosen by the design agent under the operator's delegation ("install all that's needed and minimize questions. Handle them yourself. Decide well.").
- **Departs from:** ADR-0187 rule 1 (the `openmls` 0.9.0 pin), ADR-0281 rule 3 (no production profile on a draft code point), ADR-0284 rule 6 and the V-019 pre-release criterion (a second interoperable implementation), and the specialist-review basis of ADR-0177 point 1. Each departure is named where it applies.
- **Builds on:** ADR-0281 (the suite and the generation rule), ADR-0284 (256 leaves), ADR-0286 (the migration record), ADR-0175 (migration as an authenticated transition), ADR-0301 (Rooms stay out of signed releases until released).

## Design sources read

Read in full: ADR-0187's decision, ADR-0281's decision, ADR-0284's decision, ADR-0177, the `om-crypto-profiles` registry, `crypto/profile.rs`, `groups/openmls.rs`, `groups/mls.rs` and the group-creation and invitation paths of `groups/flow.rs`; the 2026-12-11 bandwidth review's ReInit section. Read in part: `groups/migration.rs` (the `om.group_profile` extension and ReInit rule 4) and [`CRYPTOGRAPHY_AND_AGILITY.md`](../docs/architecture/crypto/CRYPTOGRAPHY_AND_AGILITY.md) (downgrade floor and the group migration rule). Not read for this decision: the other documents the design gate maps to the crypto_1to1, discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability and time_ordering_events domains; this decision changes group cryptography only.

## Context

ML-KEM is final (FIPS 203). The MLS suite that pairs it with X25519 is still an IETF draft (draft-ietf-mls-pq-ciphersuites, version 06, July 2026), with draft code point 0x0010 and no date for an RFC. OpenMLS ships that suite behind its `draft-ietf-mls-pq-ciphersuites` feature only in 0.10.0 release candidates (0.10.0-rc.2, 2026-12-08); 0.9.x has no post-quantum suite and no ReInit. Rooms have not reached anyone (ADR-0301), so new groups can start post-quantum before the first person makes one.

## Decision

1. **Engine.** The group engine moves to `openmls =0.10.0-rc.2` (features `fork-resolution`, `draft-ietf-mls-pq-ciphersuites`; `js` on wasm32) with `openmls_rust_crypto`, `openmls_basic_credential` and `openmls_traits` at `=0.7.0-rc.2`. Everything else in ADR-0187 holds: no fork, the two plumbing shims, the wasm import allow-list (the module still imports only `om_host`), `--locked`. *Departure from ADR-0187 rule 1:* a release candidate of a cryptographic library, chosen because it is the only OpenMLS that has the suite and ReInit. Moving to 0.10.0 final is a pin change with the same tests. Snapshots written by the 0.9 engine restore and keep working (fixture test), so the engine tag stays `openmls-0.9`.
2. **Profile 3.** The registry gains profile 3, `OM-Group-HybridPQ-Draft-v1`: group generation 2, MLS suite `MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519` at the draft code point 0x0010, composite Ed25519 + ML-DSA-65 commit binding and leaf attestation as profile 2, `max_group_members: 256` (ADR-0284), status `experimental`. *Departure from ADR-0281 rule 3:* the profile is allocated now, on the draft code point, outside the test range.
3. **The code point.** The MLS wire carries 0x0010, not a private-use MLS code point, because OpenMLS can only put the suites it implements on the wire. The OM profile id is the private allocation: what profile 3 means is fixed by the registry entry and never changes. If the final RFC keeps the construction and 0x0010, a later profile names the RFC; if it changes either, a new profile carries the final suite. Either way profile 3 then becomes `deprecated`, and groups move by the ADR-0286 migration (an equal-generation move away from a deprecated profile is allowed by ADR-0281 rule 4). A group never reinterprets its profile silently.
4. **New groups.** A group created by this build starts on profile 3 and states it in the `om.group_profile` GroupContext extension. Invitations name the group's profile, and each device's KeyPackage is made for that profile's suite. A classical group (profile 2) stays as it is until it migrates.
5. **Hybrid keeps the classical half.** Confidentiality rests on X25519 and ML-KEM-768 together, and group authority on the composite binding, so nothing becomes weaker than profile 2. MLS per-message sender authentication stays Ed25519; no surface claims post-quantum sender authentication.
6. **Evidence in place of a second implementation.** *Departure from V-019's pre-release criterion and ADR-0284 rule 6:* instead of a second independent implementation, the build carries interoperability tests between OpenMLS' two crypto providers where both offer the suite, and against the draft's test vectors where they exist. The tests are named in "Built" when they land. They show agreement between two providers of one library, not independence.
7. **Review.** AI review replaces specialist human review for this profile, at the operator's direction. Public wording stays "not independently audited; no security claims". Profile-3 groups may be described as using a post-quantum key exchange from a draft standard, and only once Rooms are released (ADR-0301).

## Consequences

- The wasm groups module grows (measured in "Built").
- When OpenMLS 0.10.0 final or the RFC arrives, the work is a pin change and, if the suite or code point changes, one new profile and an automatic migration.
- Rooms stay hidden in signed releases until `ROOMS_IN_RELEASE` is flipped by its own ADR.

## Built

- Stage 1, 2026-12-12: the engine move of rule 1. 953 Core tests pass with the engine; the 0.9 snapshot fixtures restore and carry on; `om_wasm_groups.wasm` builds `--locked` with only `om_host` imports and grows from 10,403,095 to 10,889,365 bytes (+4.7%).
