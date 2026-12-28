# ADR-0416 — A received file asked for from your own device

- **Status:** Accepted. The operator (Majal, 2026-12-28) said yes to option 1 of [`2026-12-27-files-others-sent-on-a-second-device.md`](../docs/reports/completed/2026-12-27-files-others-sent-on-a-second-device.md), told that devices would keep copies and use more space. The details, the space limit included, are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them.
- **Date:** 2026-12-28
- **Class:** local behaviour between one account's own devices. No wire format another person or a Beacon reads changes.
- **Amends:** [ADR-0407](ADR-0407-a-file-asked-for-again-from-your-own-device.md) (its first "Not covered" item; its sealed copy is now also opened on the device that keeps it). **Builds on:** ADR-0156 (kind 14 records with their own codec), the "upload the same ciphertext" of [`STORAGE_AND_BLOB_ARCHITECTURE.md`](../docs/architecture/storage/STORAGE_AND_BLOB_ARCHITECTURE.md), the self-sync repair path of [`REACHABILITY_AND_OBJECT_REPAIR.md`](../docs/architecture/delivery/REACHABILITY_AND_OBJECT_REPAIR.md) §5 and the deletion closure of [`LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS.md`](../docs/architecture/storage/LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS.md) §2.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `crypto_1to1`, `identity_control_recovery`, `metadata_privacy` and `storage_retention`; the summaries of `client_endpoint_distribution`, `discovery_first_contact`, `relay_reachability` and `time_ordering_events`.

## Context

A friend's photo opened on the phone could not be opened on the laptop once the friend's Beacon had dropped it. The laptop
holds the message, its key and its digest. The friend's Beacon is not ours to write to, and putting the bytes anywhere else
needs a new read capability, for which the frozen `attachment-ref` cannot be rewritten and the frozen
`BlobLocationRecord` has no field.

## Decision

1. **Keep what was opened.** When a device with other devices on the account opens a file received from someone else, it
   keeps the sealed bytes (never the plain file).
2. **Only on a tap.** When a device cannot get such a file because it is gone, it asks the account's other devices, with
   the ask of ADR-0407. Nothing is asked for or uploaded on its own.
3. **The answer** puts the same sealed bytes on the person's own Beacon, under an owner capability made for this copy. A
   repeat uses the same capability, so it is the same object in the same place.
4. **Where it is** is told only to the account's own devices, in a second kind 14 record with its own codec,
   `{0: 14, 1: codec, 2: 1, 3: account_id, 4: blob_id, 5: location, 6: read capability}`. A device takes it only from an
   eligible device of the account, only for a file it asked for and still shows. It then fetches from there; the digest the
   message committed to still decides. The message, its BlobID and the sender's state do not change.
5. **Space.** Received copies have their own store of at most **64 MiB and 256 files** for each profile, the oldest giving
   way. Sent copies keep ADR-0407's 64 MiB and 64 files. So a phone gives at most **128 MiB** to kept files, received files
   never push out sent ones (only the sending device can restore those), and a person with one device keeps nothing.
6. **What is never put on our Beacon:** a file of a deleted or moderator-removed message, one past its disappearing time, a
   view-once file, a file from someone the person blocked, and a file sent straight device to device.
7. **Deletion closure.** When a message is deleted or disappears, the device drops its kept copy and deletes the copy it
   put on its Beacon, at its next sync.
8. **The keeping device uses its own copy.** Opening or forwarding a file it keeps a copy of fetches nothing.

`BlobLocationRecord` is not used. It tells the people in a conversation where an object now is, and carries no read
capability. Here nobody else is told, and the record travels only between the account's own authenticated sessions. The
read capability is the same object-scoped kind a message's attachment reference already carries; no provider or deployment
credential is sent.

## What others can learn

- The person's Beacon sees the owner upload an object and then a fetch of it, so that one of the account's devices wanted a
  file, when, and its size.
- The bytes are the same as on the sender's Beacon, as the design has it for a copy. A party that sees both (the same
  operator or hosting company) can tell that this account holds a file that account uploaded. A second layer of encryption
  for the copy would prevent that; it was not asked for and the design does not have it
  ([`METADATA_THREAT_MODEL.md`](../docs/threat-model/METADATA_THREAT_MODEL.md) §14 leaves it to stronger profiles).
- The sender learns nothing.
- The copy runs out on the Beacon like any other (a week by default) and counts against its file store.

## Not covered

- A file that none of the person's devices opened, or whose kept copy gave way: only the sender can send it again. The
  asking device cannot tell, and says each time that it asked.
- A person on someone else's Beacon (a guest) has no file store there, so nothing is put back.
- A sender's Beacon that cannot be reached at all is treated as a fault that may pass, not as a file that is gone.
- Two other devices that both keep the file may each upload a copy. Either one serves.
