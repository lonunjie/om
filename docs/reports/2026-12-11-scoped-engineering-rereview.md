# Design sources read

Scoped engineering re-review · 2026-12-11

### Read in full

- [AGENTS.md](../../AGENTS.md) and [CONSTITUTION_DIGEST.md](../constitution/CONSTITUTION_DIGEST.md)
- [2026-11-27-design-conformance-review.md](2026-11-27-design-conformance-review.md) (findings and recommended fixes)
- ADR-0268 to ADR-0280 in `decisions/`
- [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md](../architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md)
- [INTEROPERABILITY_BRIDGES_AND_FOREIGN_PROVENANCE.md](../architecture/ecosystem/INTEROPERABILITY_BRIDGES_AND_FOREIGN_PROVENANCE.md)
- [UI_CORE_PLATFORM_CONTRACT.md](../architecture/ux/UI_CORE_PLATFORM_CONTRACT.md)

### Required sources not read in full

The design gate for the changed paths maps eight domains: client_endpoint_distribution, crypto_1to1, discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability, time_ordering_events and ux_accessibility_personalization. Their other mapped documents were not read in full for this re-review. The changes here touch no wire object, key, relay or discovery path; they change only the scoped engineering reducers and host, which the documents above govern.

## Scope and method

Re-review of the fixes for the 2026-11-27 conformance review (ADR-0276, ADR-0277 and the commits after them), at `main` 7cf73be0 plus the README commit 85266965. Each of the 22 findings was checked against the current code. The scoped Room reducers and the engineering host were then read again against ADR-0270, ADR-0272, ADR-0274, ADR-0277, the immutable reduction incarnation rule and the UI outcome contract.

## Verification

- `cargo test --workspace` passed. `cargo test -p om-core -p om-wasm --features om-wasm/scope-engines` also passed. Before this change, `make verify` did not run the second command, so the Rust tests that prove the ADR-0276 and ADR-0277 fixes never ran in verification.
- All four Wasm variants built. The scope host tests (`vitest run src/host/scope`) passed: 57 before, 62 after.
- `make evidence` had failed since 2026-11-18 in [`verification/bounded/cross_wave_feasibility.py`](../../verification/bounded/cross_wave_feasibility.py): its hypothetical W1 group kinds used event kinds 15 to 18, which ADR-0207 registered for Room invitations, so the additive-overlay check saw them as changed. The overlay now takes the next unregistered numbers. The independent Rust extension codec also needed its crates fetched once before `--offline` builds.
- Every new test failed on the code before the fix and passes after it: five Rust tests in `crates/om-core/tests/service_offer.rs`, one in `crates/om-core/tests/bridge_room.rs`, and five host tests in `apps/web/src/host/scope/`.

## The 22 earlier findings

All 7 conflicts and 10 gaps are addressed in the current code. Two need a note.

- **11 (durable recovery):** the store and recovery path exist (`room-storage.ts`, ADR-0277) and are tested. No application entry composes the scope host, which is correct while it stays engineering-only (ADR-0268).
- **12 (another intent's outcome):** fixed, but the fix kept one operation ID per target. That ID made Core replay an old refusal to every later attempt (new finding N1).

## New findings

1. **N1 · Conflict · Medium — A refusal was replayed to every later attempt.** The host derived the operation ID from the profile, Room, intent kind and target alone. Core records each terminal result under its ID, so after one refusal (for example an unverified head before the Room observed it) every later attempt on that target got the same refusal from the receipt, until 64 newer operations pushed it out. The UI contract makes `Rejected` terminal for one operation instance only. Fixed by ADR-0283 item 3: a random nonce per attempt, kept in the pending record and reused by every retry of that attempt.
2. **N2 · Gap · Medium — A confirmed invocation held the Room forever.** A pending invocation was never cleared. Every later install or remove in that Room returned `conflict`, and the invocation stayed `PendingNetwork` after its review had expired. Fixed by ADR-0283 item 4: the record keeps the review's expiry, and at expiry the host clears it and reports `Rejected(expired)`.
3. **N3 · Conflict · Medium — Service Rooms did not retire instances or voided reviews.** ADR-0276 item 1 made bridge Rooms keep removed instances and voided review targets. The service Room kept only the last removed instance, did not void a target on replacement or withdrawal, and kept nothing when it removed an installation listed without an offer. So a stale removal could reach a re-created installation with the same instance, and re-proposing a replaced offer revived its earlier review. Fixed by ADR-0283 item 1.
4. **N4 · Gap · Low — The retirement sets had no bound below the snapshot limit.** Voided targets and retired instances grew without limit, and past 256 entries the Room could no longer be saved. Fixed for bridge and service Rooms by ADR-0283 item 2.
5. **N5 · Gap · Medium — Verification skipped the scoped Rust tests.** Fixed: `make core-check` now runs clippy and the tests with `scope-engines`.

## What is left

- Independent review of ADR-0268 to ADR-0283 is still required.
- The work continues with the 2026-11-23 build plans for the six scopes.
