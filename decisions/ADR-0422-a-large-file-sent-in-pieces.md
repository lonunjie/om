# ADR-0422 — A large file sent in pieces

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** operator delegation (Majal, 2026-12-28: "Let's prioritize groups over 512 devices, and storage pool";
  videos are large).
- **Scope:** `core_kernel`, `reference_client_ui`. One non-critical message extension; no change to `attachment-ref`, the
  encryption of an object, or the Home API.
- **Builds on:** ADR-0035 (large objects go directly between devices or through a BlobStore the person enables; the
  Beacon spool is for small ones), ADR-0150, ADR-0155 (extensions).

## Problem

One object holds at most 16 MiB and the Beacon's spool takes 4 MiB per object, so a phone video cannot be sent.

## Decision

1. **A large file is several ordinary attachments.** Each piece is sealed, stored or offered, checked and fetched exactly
   as an attachment is today, each with its own BlobID, key and digest. The pieces are the message's attachments, in order,
   and share one media type and file name. A message with a large file carries no other file.
2. **`om.file-pieces.v1`** (non-critical), value `{0: total_size}`, says that the attachments are one file. It is honored
   only when there are at least two, they share a media type and name, and their sizes add up to `total_size`; otherwise it
   is ignored and they show as separate files. An app from before this shows separate files.
3. **A piece is 16 MiB less the 16-byte seal** (the last one smaller), and a message has at most 32 attachments, so a file
   is at most 512 MiB.
4. **Where the pieces go.** Through the delivery service only when it takes objects of the full piece size, which means a
   store the person added (the free spool takes 4 MiB and is not filled with video). Without one, a file too big for one
   object is offered or refused as before. Sending the pieces straight to the other person is allowed by this format but
   not built: the receiving screen does not handle a direct download yet. The first build also holds the
   whole file in memory while the receiver saves it.
   On the reference Beacon that store is the owner's own R2 bucket, bound as `OM_STORE` (ADR-0419 decision 8). With it the
   Beacon takes 16 MiB objects, up to 2 GiB (ADR-0425; it was 8 GiB) and 4096 in all (below R2's free 10 GB), kept no longer than any spooled object
   (14 days at most). No release binds it, because enabling R2 may need a payment card. An update from the app keeps it.
5. The bridge between the app and Core accepts a command large enough for one full piece. Before this, a file over about
   8 MiB failed to send although the design allows 16 MiB.

## Where did authority go?

Nowhere. A store or a direct channel sees sealed pieces, their sizes and times, as for any attachment.

## Amendment 2026-12-30: direct download and saving

Replaces the last two sentences of decision 4's first paragraph.

- The receiving screen offers Download for a file offered straight from the sender's device, where this device has a direct
  channel. It is fetched only on the press, piece by piece, and a piece already received is opened from the local copy.
- Saving does not join the pieces. A browser is handed one Blob per piece, which it may keep on disk. The Android app
  streams the pieces to the system file saver, but still holds them in memory until the file is saved.
- The sending screen still does not offer a file in pieces straight to the other person. Core's limit of 16 live direct
  offers was not set for a file of up to 32 pieces, so that needs its own decision.
