# How large the group store gets by Room size, 2026-12-27

Measures what keeping two past epochs ([ADR-0121](../../decisions/ADR-0121-event-ordering-authorization-epoch-and-materialization.md)
rule 4, built in `bad8ec7`) costs in stored size. Nothing is changed.

Design sources read: ADR-0121 rule 4 and the engine's own module note (`crates/om-core/src/groups/openmls.rs`). The other
group and storage documents were not read: no behaviour changes.

## Numbers

One member's engine snapshot after joining and two more epochs, with a 3,400-byte leaf attestation (a real one is 3,373).

| Profile | Devices | Two past epochs | None |
|---|---|---|---|
| 2 (classical, older Rooms) | 8 | 0.19 MB | 0.07 MB |
| 2 | 256 | 5.7 MB | 2.0 MB |
| 3 (new Rooms today) | 8 | 0.32 MB | 0.14 MB |
| 3 | 256 (the cap) | 9.0 MB | 3.2 MB |
| 4 (larger Rooms, off) | 512 | 17.9 MB | 6.2 MB |

Repeat with `cargo test --release -p om-core --features groups-openmls --test groups_store_size -- --ignored --nocapture`.

## What it means

- Each kept epoch adds about as much as the Room itself, so the window of 2 makes the snapshot close to three times
  larger. This is not only a larger-Rooms matter: a profile 3 Room at its cap of 256 devices goes from 3.2 to 9.0 MB.
- The snapshot is stored as hex text (`GroupCryptoRec`), so it takes twice these sizes inside the state.
- One record holds every Room of the profile.
- Small Rooms are unaffected in practice.

## Possible next step, not built

The stock library writes its values as JSON with byte strings spelled out as number lists, which is a large part of the size. OM
already owns the snapshot format, so it could store those values packed. That changes the stored format (an older build
could not open it), so it needs its own job and a compatibility test like `groups_openmls_snapshot_compat.rs`. Lowering
`past_epoch_window` for large Rooms is the other lever; it is a group setting the design already allows.
