# ADR-0407 — A file asked for again from your own device

- **Status:** Accepted. Asked for by the operator (Majal, 2026-12-27: "Is there a way for devices of the same account to auto sync files? Or when needed?"); the details are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them.
- **Date:** 2026-12-27
- **Class:** local behaviour between one account's own devices. No wire format another person or a Beacon reads changes.
- **Amends:** nothing. **Builds on:** ADR-0156 (kind 14 records with their own codec), ADR-0150, the bounded repair over self-sync of [`REACHABILITY_AND_OBJECT_REPAIR.md`](../docs/architecture/delivery/REACHABILITY_AND_OBJECT_REPAIR.md) §5, and "upload the same ciphertext" of [`STORAGE_AND_BLOB_ARCHITECTURE.md`](../docs/architecture/storage/STORAGE_AND_BLOB_ARCHITECTURE.md).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`; [`REACHABILITY_AND_OBJECT_REPAIR.md`](../docs/architecture/delivery/REACHABILITY_AND_OBJECT_REPAIR.md) §5 to §7; the constitution digest; the summaries of `discovery_first_contact`, `relay_reachability` and `time_ordering_events`.

## Context

A photo, file or voice message sent from one of a person's devices already reaches their other devices: the copy of the
message carries the same file reference, and each device fetches it when the person asks. The Beacon keeps a file for a
week by default. After that the other device could not get it, though the device that sent it could still supply it.

## Decision

1. **Only on a tap.** When a person opens a file they sent from another device and the Beacon no longer holds it, their
   device asks their other devices for it, and says so: open OM there, then try again. Nothing is fetched or asked for on
   its own.
2. **The ask** is a kind 14 record with its own codec, `{0: 14, 1: codec, 2: 1, 3: account_id, 4: blob_id}`, sent only on
   the account's own device sessions. A client that does not know it consumes and ignores it. Both ends must be eligible
   devices under the verified account state. The same file is asked for at most once a minute.
3. **The answer** comes from the device that sent the file, the next time it syncs. It puts the same sealed bytes back
   with the same owner capability, so they return to the same place under the same read capability. No message is edited
   and no new key, locator or record is made.
4. **The kept copy.** After an upload, a device with other devices on the account keeps the sealed bytes (never the plain
   file): at most 64 files and 64 MiB, the oldest giving way. Core checks a copy against the digest the message committed
   to before anything is sent.
5. **What is never put back:** a deleted message, one past its disappearing time, a view-once file, a file in a chat with
   someone the person blocked, and a file sent straight device to device. AT-04 ("expired/deleted attachment") is read as
   being about the message's own expiry and deletion; the Beacon's week is how long one copy is held.

## What others can learn

- The Beacon sees the owner upload, again, bytes it held before (same digest, same place), and then a fetch of them. So
  it can tell that one of the account's devices wanted an old file, and when.
- A file that is put back can again be fetched by anyone who was sent the message, for as long as the Beacon keeps it.
  They were already given it.

## Not covered

- A file **received** from someone else and then expired. Their Beacon held it; putting it elsewhere needs a new read
  capability, and the frozen `BlobLocationRecord` has no field for one. Open question for the operator.
- Files from before a device was linked. The history a new device is given holds words only.
- Sending straight between a person's own devices on the same network. The local route is chosen per contact
  (ADR-0158) and none is designed between own devices.
- A file sent before this change, or one whose kept copy gave way: the other device has nothing to put back.
