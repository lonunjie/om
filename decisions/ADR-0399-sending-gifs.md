# ADR-0399 — Sending GIFs

- **Status:** Accepted by operator delegation (Majal, 2026-12-22: the first release has what people expect from other apps)
- **Date:** 2026-12-26

## Decision

1. A GIF is sent as an ordinary attachment, picked as a file or pasted into the message box of a one-to-one chat (which also takes other
   pictures and files from the clipboard or a phone keyboard that pastes them). It is sealed like any file.
2. A received or sent GIF has a Play button and moves in the chat only after a press; Stop takes it away. Nothing is
   fetched before the press, because fetching tells the sender's Beacon when and from where it was opened.
3. There is no GIF search. A third-party GIF service would learn what a person types and their address, and
   [ADR-0250](ADR-0250-authorize-expressive-media-engineering.md) decision 2 leaves GIF search out until it has its own decision.
4. It is not turned into the animated WebP `loop-animation.v1` profile: a browser cannot write animated WebP without a
   new codec dependency, and
   [`EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md`](../docs/architecture/ecosystem/EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md)
   says an input that cannot be normalized is sent as an ordinary attachment.

## Consequences

The file size limit of attachments applies. Pasting into a group message box follows the same rule, for a member who may send files. A GIF keyboard that only inserts into a rich text box does not reach the
message box. GIF search stays an open choice for the operator.

## Where did authority go

Nowhere. No new service and nothing new leaves the device.
