# ADR-0348 — Repack: one step to rewrite a history archive into the newest format and protection (crypto agility for files people keep; delegated, additive)

- **Status:** Accepted (by delegation, 2026-12-19, at the operator's direction of the same day: "One thing you may need to add in crypto agility is an easy way to repack an archive from old to new. So users can just process their archives easily."). Additive: no frozen wire object, header field, label, vector or registry row changes. On in release builds with the rest of import and export ([ADR-0342](ADR-0342-history-import-and-export-in-the-release-modules.md), [ADR-0347](ADR-0347-dev-stage-maturity-gates-belong-to-the-stability-phase.md)). No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-19
- **Builds on:** [ADR-0310](ADR-0310-adopt-oma-enc-1-encrypted-portable-archive.md) (OMA-ENC-1, key agility, the passphrase kept out of Core), [ADR-0344](ADR-0344-archive-encryption-reviewed-by-ai.md) F1 (a salt protects one archive), [`OM_ARCHIVE_V1_SPEC.md`](../verification/prototypes/v014-archive/OM_ARCHIVE_V1_SPEC.md) sections 4, 5, 7 and 9.
- **Design sources read:** the archive specification sections 4, 5, 6 (header), 7 and 9; [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../docs/architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md) sections 4, 8, 19 and 20; ADR-0256, ADR-0310, ADR-0342 and ADR-0344 in full; the reader, writer, Core command, host and screen code it changes. **Not read in full:** [`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) and the client, crypto, discovery, identity and metadata documents `design_gate.py needs` lists for `crates/om-wasm`, `packages/om-ui` and `apps/web`. Repack adds no authority, key type, stored field or wire object.

## Context

People keep exported archives on drives and in mail for years. Crypto agility in the format (new recipient types are additive, a major change gets a new format string, ADR-0310 rules 2 and 3, spec section 9) only helps them if moving an old file to the newest format is one easy step. Without it an old archive stays under old protection until someone exports again from a device that may no longer hold that history.

## Decision

1. **What repack does.** It reads an archive this version opens (every format and profile it reads), verifies it in full exactly as import does (all or nothing: container, manifest, integrity root, every entry and, when protected, the header MAC and every chunk), and writes a **new** archive with the newest container and profile this version writes: today `om-archive-v1` with OMA-ENC-1 at the product cost, or plain. Later profiles slot in the same way: readers keep reading old profiles, repack writes the newest.
2. **What it keeps and what changes.** The manifest content is kept exactly (export scope, hints, provenance profiles, the three inventories, extensions and their canonical bytes) and every payload item's bytes are kept exactly, so canonical objects stay verifiable (spec section 5; design section 19 item 3). Only `archive_id` (fresh and random, as the spec requires per archive), `encryption_profile` and `integrity_root` (recomputed over the unchanged inventories) change. A protected output gets a fresh archive key, the salt Core issued through `protect_plan` (taken once, ADR-0344 F1) and, if asked, a fresh recovery key.
3. **Protection never goes down.** A protected archive is repacked only with protection; asking for a plain copy of it is refused (`weak_protection`). A plain archive may stay plain or gain a passphrase.
4. **Verify before handing over.** The new archive is read back with each of its keys and must give the same items, in the same order, with the same bytes and types and the same omitted blobs; otherwise nothing is returned (`integrity_failure`).
5. **The passphrase stays out of Core** (ADR-0310 rule 4). The host derives the old key as for import and the new key from a fresh `protect_plan`, hands Core only the 32-byte keys and wipes them.
6. **The original file is never touched.** Core works on bytes and returns new bytes; the app saves a new file named after the original with `-updated`. Nothing deletes or overwrites the old one.
7. **Where it lives.** `om_archive_reader::repack` (library), the Core command `portability` op `repack` (both release modules carry it, ADR-0342), `PortabilityEngine.repack` in the TypeScript binding, `repackImportSource` in the web host, and an "Update this archive" form under Settings > Import and export, shown once an archive is chosen and opened. The Core command is also the scripting entry point for tools that call the module.

## Where did authority go?

Nowhere. A repacked archive is the same person's copy of the same data; import still grants nothing (ADR-0256 point 6). Repack cannot lower protection and cannot run without the old archive's key.

## Consequences

- Tests: `crates/om-archive-reader/tests/repack.rs` (the plain vector repacked under the vectors' keys is the encrypted vector byte for byte; an old protected vector moved to a raw key is the raw-key vector byte for byte; omitted blobs kept; protection never removed; a tampered, locked or wrong-key input refused; a weak new cost refused), `crates/om-wasm/tests/portability.rs` (the Core command, fresh archive ID, new keys only, salt taken once), `packages/om-core-wasm/src/portability-release.test.ts` (both release modules at the product cost), the host and screen tests.
- When a new profile or format arrives, its ADR adds the writer and keeps the reader; repack then moves people's files with no new screen.

Design-Departures: none.
