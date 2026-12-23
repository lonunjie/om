# Recovery extension v5 verification notes: RK2-02 and RK2-04

Offline evidence for the two vectors of ADR-0230 that were still missing. `RK2-01` and `RK2-03` are in [`recovery-extension-v1.json`](recovery-extension-v1.json). Nothing here enables the design, changes a CDDL or registry, or records a specialist sign-off.

## Design sources read

Read in full: ADR-0225, ADR-0230, ADR-0238, ADR-0242 and ADR-0249, and the existing v1, v2 and v3 fixtures these vectors build on. Read in part: ADR-0199 (the carried evidence and section 4), the v4 fixtures, and the Core recovery sheet, recovery record and record floor code. The design gate returned no mapped code paths for this offline work.

## How the two codecs relate

Python writes and reads the CBOR, sheets, hashes, HKDF and AES-256-GCM-SIV by itself. Rust rebuilds the same bytes with the Core primitives. Each reaches every outcome with its own reader, and the test compares them. As in v2 to v4, the two share the hybrid signature primitive: Python asks the fixture helper to sign and to check raw signatures. All keys are synthetic. Both sides were written in the same job from the same texts, so they can share a misreading of the ADR.

- **RK2-02.** The relationship key differs from the root and from every value Core derives from it, stands unchanged in its own code, and does not change with another root. All 65,536 version and kind pairs over each of three valid layouts, with a correct final check, are submitted to an entry with a counted cipher. Scope, port, host and checkpoint mismatches stop before the cipher.
- **RK2-04.** The anchor is state 7 and the head state 17, with real hybrid signatures. The signed states before the anchor are not carried. `reason` is a label of this fixture, not a product status. Mutated evidence is given by size and SHA-256, because both sides rebuild it.
- **Floors.** Both sides are fixture models of ADR-0225 section 3. The product's own table is private to Core and is not run here.

## Open questions for the specialist

The vectors record one reading for each. None of these is settled by them.

- **Q1. A recovery after the anchor.** ADR-0230 asks for `saved_sheet_older_than_recovery` as an outcome distinct from `needs_evidence`. ADR-0249 later made `needs_evidence` permanent for a reader with only a sheet and a record. The case `recovery_link` follows ADR-0249 and carries ADR-0230's outcome beside it as `adr_0230_outcome`. The two situations differ only in `reason`. ADR-0230's wording needs a decision or a pointer to ADR-0249.
- **Q2. A changed anchor hash.** ADR-0230 section 6 gives `needs_evidence` when the chain lacks the checkpoint. ADR-0238 calls a conflicting checkpoint an integrity failure. The vectors use `integrity_failure` for a different state at the checkpoint's generation, and `needs_evidence` when no state has that generation.
- **Q3. Gaps in the older fields.** ADR-0199 section 4 refuses a whole record with a broken tail link or a missing credential, and the Core reader does so. ADR-0230 section 6 and ADR-0242 give `needs_evidence` for missing evidence. The vectors use `needs_evidence`. Both stay restricted.
- **Q4. A repeated state.** No ADR names the outcome. The vectors use `integrity_failure`, as ADR-0242 does for an extra policy entry. The v2 and v3 fixture readers have no such check and would report a repeated state as a gap, `needs_evidence`.
- **Q5. "Epoch".** ADR-0230 does not say which epoch is mutated. The vectors cover the recovery epoch of the head policy, the recovery epoch in the signed request, and a device key epoch in an interior state.
- **Q6. "Unequal".** The vectors show that the drawn key differs from the root. ADR-0230 does not say whether a reader must refuse a relationship code whose key equals the root. Such a code has valid kind `0x03`, so it reaches the cipher once and fails to open there: the pair `[2, 3]` in the `v2_root` sweep.
- **Q7. More than 65 states.** `needs_new_safety_code` is a status of the writer in ADR-0230 section 6 and ADR-0225 section 2. The vectors put it there. The writer leaves the segment out, a reader of that record gets `needs_evidence`, and a record that carries 66 states is refused.
- **Q8. Policy changes.** The chain keeps one recovery policy until the recovery. ADR-0242 requires its key 6 for a positive sheet-only result, and ADR-0230 does not have it. The positive cases show the ADR-0230 chain only, not a result an enabled reader may give.

## Regeneration

```sh
cargo build --offline --locked --manifest-path verification/prototypes/recovery-extension-wire/Cargo.toml --bin fixture-crypto
python3 verification/prototypes/recovery-extension-wire/generate_v5.py verification/prototypes/recovery-extension-wire/target/debug/fixture-crypto > verification/vectors/recovery-extension-v5.json
cargo test --offline --locked --manifest-path verification/prototypes/recovery-extension-wire/Cargo.toml
```
