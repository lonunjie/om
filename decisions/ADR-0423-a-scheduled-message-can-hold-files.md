# ADR-0423 — A scheduled message can hold files

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** operator instruction 2026-12-28 ("build all the unbuilt items"). Client behaviour only.
- **Scope:** `reference_client_ui`, `groups`. No wire object, registry, CDDL or Core change.
- **Amends:** ADR-0418 point 5 and ADR-0224 point 1 (a queued item may hold files), and ADR-0224 point 6 (a bound on their size).
  Follows ADR-0157 §3: staged attachment bytes may stay on the device, and eligibility is checked again before upload.

## Decision

1. **What can wait.** The files, photos, voice notes and video messages in the writing box, with or without words, in a chat or a
   group. Not a view-once item, and not a file too big for the delivery service (it goes only while the other person is online).
2. **Where the bytes are.** In the identity's sealed private store on this device, one value per file, beside the queue and never
   inside it. Nothing is uploaded or sealed for a recipient until the time comes. They are not synced, backed up or exported.
3. **When the time comes** each file is prepared and sent as a send of that moment would be (`SendAttachments`, with the queued
   operation id, so a repeat after a crash makes one message). Names typed with @ in a caption stay plain, as for a send now.
4. **Deletion.** The bytes go when the item is sent, dropped or cancelled. Bytes left by a page closed half way are deleted at the
   next start. Taking the item back to edit puts the files back in the box, which must be empty of files.
5. **Bound.** 100 MB for all waiting files together. If the files cannot be kept (no room, locked), nothing is queued and the form
   says so.

## Where did authority go?

Nowhere new. The sending device checks what the person may send at the moment of release, and every receiver checks it as for any
message.
