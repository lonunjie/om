# ADR-0281 — First post-quantum group profile: hybrid KEM suite, group generations and equal-generation replacement (delegated; additive)

- **Status:** Delegated design decision (additive). Independent review remains required, including a human cryptographer before the profile ships.
- **Date:** 2026-12-11
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.")
- **Scope:** which MLS suite OM's first hybrid post-quantum group profile uses, the meaning of group `security_generation`, and V-019 open item G-V19-8. No wire, registry or audited text changes. The ADR-0107 adoption triggers are unchanged.
- **Source:** [`docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md`](../docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md) sections 4, 6 and 9; [`verification/prototypes/v019-hybrid-pq-migration/README.md`](../verification/prototypes/v019-hybrid-pq-migration/README.md) G-V19-8.

## Context

v1 groups are classically confidential (ADR-0107, R-173). Group messages that an adversary records today can be decrypted later by a quantum computer; one-to-one messages cannot, because PQXDH is hybrid. ADR-0107 makes a hybrid group profile the default once four triggers hold: an IETF suite with assigned code points, two interoperable implementations, OM's bandwidth review and a new immutable profile entry. On 2026-12-11 `draft-ietf-mls-pq-ciphersuites` is with the IESG and IANA has not assigned code points; OpenMLS adopts the draft's code points in 0.10.0.

The draft offers two kinds of suite. Hybrid-KEM suites such as `MLKEM768X25519_AES128GCM_SHA256_Ed25519` (0x0010 in drafts -07 and -08) keep Ed25519 signatures. Suites such as 0x0020 to 0x0022 sign with ML-DSA alone. V-019 also left G-V19-8 open: its floor check was strictly increasing, so a group could not move to a replacement profile of the same `security_generation`.

## Decision

1. **Suite.** OM's first hybrid post-quantum group profile uses the MLS suite `MLKEM768X25519_AES128GCM_SHA256_Ed25519` under the code point IANA finally assigns to it. The reasons, in order:
   1. It closes harvest-now-decrypt-later for group content, which is the post-quantum gap that matters today.
   2. Its KEM is the X25519 + ML-KEM-768 hybrid (HPKE KEM 0x647a) that OM already uses for MessageRequest and sealed delivery (ADR-0131, ADR-0142). One hybrid KEM across the product is less to review and less to go wrong.
   3. It rests confidentiality on two families of mathematics, as [`CRYPTOGRAPHY_AND_AGILITY.md`](../docs/architecture/crypto/CRYPTOGRAPHY_AND_AGILITY.md) "PQ-first, hybrid-secure default" asks.
   4. It is the smaller choice: about 2.7 KB per KeyPackage and 2.6 MB of tree for a 1000-member joiner, against about 8.7 KB and 6.2 MB for the ML-DSA suites (report section 6, calculated, not measured).
2. **Group authority stays on two families.** The suite's MLS signatures are Ed25519 only. OM's commit binding and each leaf's credential attestation stay composite Ed25519 + ML-DSA-65 and stay mandatory, so who may change a group is not decided by one family. Per-message sender authentication inside MLS remains Ed25519; no surface may claim post-quantum sender authentication for groups. Suites that sign with ML-DSA alone are not the first profile: they put MLS-layer authentication on one family and cost about three times more per KeyPackage. They may be considered for a later generation by a new ADR.
3. **No profile for a draft code point.** The registry entry is allocated only when all ADR-0107 triggers hold, and only under the final code point. Draft code points (0x0010 of the draft, or V-019's provisional X-Wing 0x004F) are used only under the registry's test range 65280..65535, which no production build accepts. The bandwidth review of trigger 3 measures the real library with OM's real credential and sets a size limit for post-quantum groups.
4. **Generation means strength, not version (G-V19-8).** The classical v1 group suite is group generation 1, and the profile of rule 1 is group generation 2. A floor admits a profile whose generation is equal to or higher than the floor ([`CRYPTOGRAPHY_AND_AGILITY.md`](../docs/architecture/crypto/CRYPTOGRAPHY_AND_AGILITY.md) "Downgrade floor"); V-019's strictly-greater check is stricter than the design and is not normative. A migration (a group migration transition under ADR-0175, or a new 1:1 session profile) is judged as follows:
   - a target of higher generation is an upgrade and is allowed;
   - a target of lower generation is refused;
   - a target of equal generation is a replacement and is allowed only when the current profile is deprecated, registry-forbidden or forbidden by a validated SecurityAdvisory, and the target itself is not deprecated. A lateral move between two healthy profiles is refused, so an authorized device cannot churn a group between equal profiles.

   A generation is never raised to make a replacement legal, and the frozen registry gains no `successor_of` edge. The floor does not move in a replacement, so the registry rule that the floor moves without increasing only under a SecurityAdvisory still holds. [`crates/om-core/src/crypto/profile.rs`](../crates/om-core/src/crypto/profile.rs) `Registry::migration_allowed` implements this rule, with tests over a synthetic table.
5. **The classical group profile entry is allocated with the migration wire.** No registry profile has a group generation today, so a group floor cannot be written down. A v1 group's profile is implicit and its floor is generation 1 by construction. The classical group entry (group generation 1, MLS suite 0x0001 with OM's composite commit binding) is allocated in the same change as the group migration transition (ADR-0175 rule 5, object type 32), because that is the first object that names a group profile. G-V19-4 (where the group floor lives relative to the hashed state) is decided there.
6. **Claims do not change.** Until the profile of rule 1 ships, groups and group calls are classically confidential and every surface says so (R-173, R-276).

## Consequences

- G-V19-8 is closed. V-019 must replace its strictly-greater check with rule 4 when it moves to the final code point.
- Report section 9 questions 3 and 5 are answered.
- Work that may start now, because it is reversible and ships nothing: the trigger-3 measurement on OpenMLS 0.10.0 under a test-range id, and the classical group entry with the migration wire.
- Still open: the final code point, interoperability between two implementations, the migration wire encoding, G-V19-4, and independent review.
