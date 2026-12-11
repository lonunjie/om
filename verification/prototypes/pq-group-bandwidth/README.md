# Post-quantum group bandwidth probe (ADR-0107 trigger 3)

Measurement prototype for the bandwidth and commit-size review that [ADR-0107](../../../decisions/ADR-0107-per-conversation-pq-status-and-group-pq-transition.md) requires before a hybrid post-quantum group profile can be adopted, and that [ADR-0281](../../../decisions/ADR-0281-first-pq-group-profile-and-equal-generation-replacement.md) rule 3 says must use the real library with OM's real credential. Evidence only: not product code, not for production. It uses the draft code points of `draft-ietf-mls-pq-ciphersuites`; no OM registry profile exists for them (ADR-0281 rule 3).

## What it runs

Stock OpenMLS 0.10.0-rc.2 (the first release with the draft's code points and with RFC 9420 ReInit), with OM's group credential exactly as [`groups/openmls.rs`](../../../crates/om-core/src/groups/openmls.rs) builds it: a `BasicCredential` whose identity is one length byte, the 16-byte DeviceID, then Core's composite Ed25519 + ML-DSA-65 attestation of the MLS leaf key ([`endpoint::attest_leaf`](../../../crates/om-core/src/groups/endpoint.rs), called from `om-core` itself).

Suites: `0x0001` (today's classical suite), `0x0010` (MLKEM768X25519 + Ed25519, ADR-0281's choice) and `0x0020` (MLKEM768X25519 + ML-DSA-44, for comparison). Group sizes N = 2, 8, 64, 256, 1000.

For each suite and N it records the KeyPackage, the commit and Welcome that add N-1 members at once (with and without the ratchet tree in the Welcome), the ratchet tree, three self-update commits, and a 200-byte application message:

- **after the batch add:** every parent node is blank, so the UpdatePath encrypts to every other leaf (the worst case);
- **blank-heavy:** after every other member has left, about N/2 encryptions;
- **populated:** every parent node filled, one encryption per level (the best case). This needs every member's own state, so it runs for N = 8 and 64 only.

A member that joined from the Welcome checks every leaf's OM attestation with `leaf_attested`, applies every commit and decrypts the message, so each size belongs to a working group.

It also probes ReInit with OM's credential: a classical group of three is reinitialized into `0x0010` (all merge, the old group refuses new messages, a stand-in for OM's migration binding in the ReInit proposal arrives in every member's new GroupContext, the successor's tags agree, a message decrypts; a successor without one member is refused), and into `0x0020`, where the leaf signature changes. And it checks that a creator on the RustCrypto backend and a joiner on the libcrux backend agree. That is two crypto backends of one library, not the ADR-0107 interoperability trigger.

## Run

```bash
verification/prototypes/pq-group-bandwidth/run.sh           # full run, writes the results file
verification/prototypes/pq-group-bandwidth/run.sh --quick   # N <= 64, prints only
```

Toolchain pinned to rustc 1.98.1, `Cargo.lock` checked in, `--locked`. The script exits non-zero on any failed check and then leaves the previous results file untouched. Output: [`verification/results/pq-group-bandwidth-latest.json`](../../results/pq-group-bandwidth-latest.json). The full run takes about 1.5 minutes on one core once built. Sizes are exact for this library version; timings depend on the host.

## Results (59 checks, all pass)

Bytes as sent (`MlsMessageOut`), 2026-12-11.

| Suite | N | KeyPackage | Joiner download (Welcome + tree) | Update, populated | Update, blank-heavy | Update after batch add | Message (200 B) |
|---|---|---|---|---|---|---|---|
| 0x0001 | 8 | 3,663 | 29,957 | 4,104 | 4,186 | 4,432 | 346 |
| 0x0001 | 64 | 3,663 | 237,921 | 4,455 | 6,587 | 9,129 | 346 |
| 0x0001 | 256 | 3,663 | 950,379 | | 14,529 | 24,947 | 346 |
| 0x0001 | 1000 | 3,663 | 3,710,755 | | 45,109 | 86,029 | 346 |
| 0x0010 | 8 | 6,033 | 50,615 | 12,111 | 13,282 | 16,797 | 346 |
| 0x0010 | 64 | 6,033 | 389,480 | 19,286 | 49,736 | 86,039 | 346 |
| 0x0010 | 256 | 6,033 | 1,540,914 | | 164,596 | 313,315 | 346 |
| 0x0010 | 1000 | 6,033 | 5,995,516 | | 602,652 | 1,186,983 | 346 |
| 0x0020 | 8 | 12,026 | 82,499 | 18,189 | 19,377 | 22,941 | 2,702 |
| 0x0020 | 64 | 12,026 | 627,772 | 25,413 | 56,305 | 93,135 | 2,702 |
| 0x0020 | 256 | 12,026 | 2,486,758 | | 172,797 | 323,675 | 2,702 |
| 0x0020 | 1000 | 12,026 | 9,683,032 | | 617,177 | 1,209,991 | 2,702 |

The results file also has the add commit, the Welcome without the tree, the tree alone, the removal commit and timings. What these numbers mean for OM is in [the review report](../../../docs/reports/2026-12-11-pq-group-bandwidth-review.md).
