# ADR-0282 — OM-Crypto-v2: when it ships and what it must contain (delegated; additive)

- **Status:** Delegated design decision (additive). Independent review remains required, including a human cryptographer before OM-Crypto-v2 ships.
- **Date:** 2026-12-11
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.")
- **Scope:** the order of OM's post-quantum work, the conditions before OM-Crypto-v2 may ship, and its content. No wire, registry or audited text changes. OM-Crypto-v1 is unchanged.
- **Builds on:** ADR-0107, ADR-0118 §2, ADR-0120, ADR-0165, ADR-0182, ADR-0281; [`PRODUCTION_CRYPTO_INTEGRATION_GATE.md`](../docs/architecture/crypto/PRODUCTION_CRYPTO_INTEGRATION_GATE.md).
- **Source:** [`docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md`](../docs/reports/2026-12-11-crypto-agility-and-pq-readiness.md) sections 3, 4, 7 and 9.

## Context

ADR-0118 shipped OM-Crypto-v1 as PQXDH (X25519 + ML-KEM-768) plus the classical Double Ratchet, and named OM-Crypto-v2 as the profile that adds SPQR / ML-KEM Braid from a clean-room implementation. v1 already protects every 1:1 session against harvest-now-decrypt-later, because every ratchet key descends from the hybrid PQXDH secret. What v1 lacks is post-quantum healing after a device's state is stolen, and PQXDH revision 3 authenticates the two parties with classical assumptions only.

In December 2026 the NSA, ONCD, CISA and NIST called for faster post-quantum migration without naming any algorithm change, and new lattice papers did not break ML-KEM or ML-DSA (report section 3). OM's beta has no independent human cryptographic review yet; release gates PR-002 to PR-004 are open.

## Decision

1. **Order of work.** OM's post-quantum work goes in this order:
   1. the release-root post-quantum epoch at the delegation renewal due before 2027-01-26 (ADR-0182), because a forged update would defeat every other protection;
   2. the hybrid group profile (ADR-0281), because group content recorded today is classically protected;
   3. OM-Crypto-v2, because it protects only against an attacker who both steals a device's state and holds a cryptographically relevant quantum computer, and a fresh PQXDH session already restores post-quantum secrecy after a compromise.
2. **Not before v1 is reviewed.** OM-Crypto-v2 is not released before OM-Crypto-v1 has completed its independent human cryptographic review and PR-002 to PR-004 are closed. v2 adds a new high-risk component; review should settle the base it builds on first.
3. **Content: one profile, one migration.** OM-Crypto-v2 is a single new immutable profile with `security_generation.one_to_one = 2`, and it contains:
   1. SPQR / ML-KEM Braid as a clean-room OM implementation of Signal's published specifications, with Signal's `spqr` used only as a test oracle in a separate, non-distributed harness (ADR-0118 §2(b));
   2. the SCKA wire format written in an OM spec with vectors in two codecs;
   3. post-quantum authentication of the session's parties. v2 must not ship with PQXDH's classical-only mutual authentication unchanged. The construction is chosen in the v2 profile ADR from a published, reviewed design; OM does not invent one (PRODUCTION_CRYPTO_INTEGRATION_GATE §2 forbids ad-hoc transcript authentication).

   Splitting these into two profiles would cost two migrations and two reviews for one user-visible gain.
4. **Code that must exist before v2 ships.** With only v1 these change nothing a user can see, so they land with the v2 work rather than now:
   1. per-peer 1:1 floor records, persisted, kept in backups and combined with the ACS `minimum_crypto_profile` on restore (ADR-0120 K3);
   2. the authenticated reject naming the message, which the sender treats as a reset and retries at the floor (ADR-0120 K3, K4);
   3. the supported-profile set in each device's authenticated capabilities, and profile choice by ADR-0165 selection;
   4. the migration rule of ADR-0281 rule 4 for the v1-to-v2 move.

   The selection, floor, restore and migration rules are already implemented and tested in [`crates/om-core/src/crypto/profile.rs`](../crates/om-core/src/crypto/profile.rs), so this work wires them in rather than designing them.
5. **What may start now.** The SCKA spec and the clean-room implementation may start at any time under a test-range profile id (65280..65535), which no production build accepts. That work is reversible and ships nothing.
6. **Nothing changes in v1.** Surfaces keep saying that v1 has no post-quantum post-compromise healing. After a device compromise, starting a new session remains the post-quantum recovery.

## Consequences

- Report section 9 question 4 is answered: start the spec and implementation work when capacity allows; ship only after rule 2 holds; build the groups profile first.
- The "Triple Ratchet"/SPQR claim ban for v1 (R-276) stays.
- Not decided here: whether a future profile must add a second post-quantum family (SLH-DSA, HQC) so that no profile rests on lattices alone (report section 9 question 6). It does not block any item above.
