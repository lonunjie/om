# ADR-0337 — A large group frame body travels as up to 16 sealed pieces, each its own blob, so one body can reach 32 MiB while every piece fits a free Home spool object (delegated; additive)

- **Status:** Accepted (delegated, 2026-12-18). Changes the `frame-body-large` pointer (new optional field 7), the bridge (one new command), the web driver and Core. Engineering only: the 512-device and 2,000-device Room switches stay as [ADR-0335](ADR-0335-rooms-in-signed-releases.md) left them. No release. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-18
- **Decided by:** a thread session under the operator's delegation of 2026-12-14 ("You decide each time. If you're confident, no need to ask me. Just decide according the constitution if necessary.").
- **Builds on:** [ADR-0317](ADR-0317-large-room-welcomes-and-commits-through-a-blobstore.md) (large frames by blob), [ADR-0322](ADR-0322-large-migration-frames-through-a-blobstore.md) (large migration frames), [ADR-0332](ADR-0332-home-fan-out-for-larger-rooms.md) (Home fan-out, which named this limit).

## Design sources read

Read in full: ADR-0332, [`docs/handoff/2026-12-15-prerelease-batch-2.md`](../docs/handoff/2026-12-15-prerelease-batch-2.md). Read in part: ADR-0317 (its commit and decision), [`docs/handoff/2026-12-12-crypto.md`](../docs/handoff/2026-12-12-crypto.md) (the large-frame passage), `docs/STORAGE_AND_BLOB_ARCHITECTURE.md` (blob model, zero-payment bootstrap, BlobID and digest sections), `infra/cloudflare-home/src/limits.ts`, the WASM ABI's input buffer. Not read for this change: the other documents the design gate lists for `crypto_1to1`, `discovery_first_contact`, `identity_control_recovery`, `metadata_privacy` and `provider_deployment_supply_chain`. The change reuses the attachment seal unchanged and adds no new key, identity, discovery or provider surface; it only lets one pointer name more than one sealed blob.

## Context

ADR-0332 found that one large frame body was capped twice. The WASM bridge takes at most 16 MiB of input per command, and a blob passed as hex therefore stopped a received body near 8 MB. The reference free Home spools at most 4 MiB per object and 32 MiB in all. A Welcome for a 2,000-device Room is about 12 MB, so Rooms past roughly 650 devices could not be joined.

## Decision

1. **Pieces.** A large body is split into pieces. Each piece is sealed exactly as an attachment today: a fresh random key and BlobID, AEAD associated data binding that BlobID and the piece's length, and its own `OM-BLOB-CIPHERTEXT-HASH-v1` digest. The first piece keeps fields 1 and 3–6 of `frame-body-large`; field 2 becomes the whole body's length; further pieces go in the new optional field 7, `[1*15 frame-large-piece]`, in order.
2. **One split rule.** Either one piece of at most 16,777,200 bytes, or 2 to 16 pieces where all but the last have the same size S ≤ 16,777,200 and the last has 1..=S bytes; the total is at most 32 MiB. A receiver drops a pointer whose sizes break the rule (`frame_body_invalid`) before fetching anything.
3. **Integrity.** The per-device sealed pointer fixes the order, the count, every BlobID, length, digest and key. A missing, extra, reordered or altered piece fails its own AEAD or the total-length check (`large_frame_integrity`) and the frame is not decoded. Crypto agility is unchanged: pieces use the attachment scheme and its suite.
4. **Sender size.** Senders cut 2 MiB pieces. This is an implementation parameter, not a protocol constant: it fits the free Home's 4 MiB object, and its hex fits one 16 MiB bridge command.
5. **Bridge.** `group_large_prepare` returns every piece; a new `group_large_stage {piece}` command holds received pieces in the Bridge (at most 16, at most the largest legal body, cleared on overflow and after every receive); `group_frame_receive_large` without `blob` opens the staged pieces. The web driver uploads, receipts and fetches piece by piece.
6. **Migration Welcomes** (frame kind 8 tree blob) stay one blob of at most 16,777,200 bytes; a pointer with extra pieces there is refused.

## Where did authority go?

Nowhere new. The sender still decides what the Room receives, the Home still stores opaque blobs it cannot read, and each device still opens only what its own sealed pointer names.

## Consequences

- One large body can now be 32 MiB. A 2,000-device Welcome (about 12 MB) travels as six pieces of at most 2 MiB each, each within the free Home's 4 MiB object.
- The free Home's 32 MiB spool total still holds only about two such Welcomes at once; busier Homes need a larger spool or retention tuning.
- If an upload stops part way, preparing again reseals every piece; already-uploaded pieces become orphans that expire with spool retention.
- `group_large_prepare` still returns all pieces as hex in one response (bridge output is not capped).
- Not run here, owed to the next batch: the real-wasm-Core driver suite, the CDDL tool runs, and a 2,000-device phone measurement. Home fan-out itself is still design only.
