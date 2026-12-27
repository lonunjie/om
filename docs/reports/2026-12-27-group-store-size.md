# How large the group store gets by Room size, 2026-12-27

Measures what keeping two past epochs ([ADR-0121](../../decisions/ADR-0121-event-ordering-authorization-epoch-and-materialization.md)
rule 4, built in `bad8ec7`) costs in stored size, and what packing the engine snapshot (format 3) brought it down to.

Design sources read: every document and ADR of the `groups` and `crypto_1to1` domains, the summaries of the five
neighbouring domains, ADR-0187, ADR-0306 and the engine's own module note (`crates/om-core/src/groups/openmls.rs`). Not
read: the full originals of the neighbouring domains. The design says the record is OM-owned, tagged, hashed and refused
when newer; it says nothing about how the engine's values are laid out inside it.

## Numbers

One member's engine snapshot after joining and two more epochs, with a 3,400-byte leaf attestation of random bytes, as a
signature is.

| Profile | Devices | Format 2 (before) | Format 3 (now) | Format 3, no past epochs |
|---|---|---|---|---|
| 2 (classical, older Rooms) | 8 | 0.32 MB | 0.05 MB | 0.04 MB |
| 2 | 256 | 9.8 MB | 1.1 MB | 1.1 MB |
| 3 (new Rooms today) | 8 | 0.45 MB | 0.06 MB | 0.05 MB |
| 3 | 256 (the cap) | 13.1 MB | 1.46 MB | 1.37 MB |
| 4 (larger Rooms, off) | 512 | 26.1 MB | 2.9 MB | 2.7 MB |

The snapshot is stored as hex text (`GroupCryptoRec`), so it takes twice these sizes inside the state. One record holds
every Room of the profile.

The first version of this note said 9.0 MB at 256 devices. It filled the attestation with one repeated byte, which the
library's number lists write much shorter than a random one, so it measured too small.

Repeat with `cargo test --release -p om-core --features groups-openmls --test groups_store_size -- --ignored --nocapture`
(it prints format 3 only).

## What format 3 does

The stock library writes its values as JSON with byte strings spelled out as number lists, and each kept past epoch
repeats most of the tree. The snapshot now stores each list of eight numbers or more as raw bytes, once, and refers to it
by index. Unpacking gives back the library's values byte for byte; a test compares them.

- No key, secret or window changes: the past-epoch window stays at its default of 2.
- Nothing is compressed and no dependency is added.
- Formats 1 and 2 still load (the 0.9 fixtures in `groups_openmls_snapshot_compat.rs`).
- **One way:** a build from before format 3 refuses the record (`snapshot_too_new`) and does not overwrite it. After a
  release that carries format 3, going back to 0.4.1 would leave group chats unreadable until the app is updated again.

## Possible next step, not built

The record's hex text could be base64 (about a third smaller again). It is a `GroupCryptoRec` version change, and at
these sizes it matters much less than it did.
