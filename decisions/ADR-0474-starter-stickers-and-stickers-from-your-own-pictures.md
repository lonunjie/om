# ADR-0474 — OM ships starter stickers, and a person makes stickers from their own pictures

- **Status:** Accepted. The operator asked for both (2027-01-02: starter stickers to be built, stickers from a person's
  own pictures or AI-made images). The constructions below are by delegation. No release and no security claim.
- **Date:** 2027-01-02
- **Class:** behaviour, Core and reference client. No change to the wire, a registry, a cryptographic floor or a default
  of what leaves the device.
- **Amends:** [ADR-0253](ADR-0253-expressive-media-delegated-product-boundaries.md) ruling 5, "local normalization of the
  person's own images waits for a later ADR that selects an encoder". This is that record. Nothing else in ruling 5
  changes: no GIF, APNG, AVIF or WebM import, no catalog and no search.
- **Design sources read:** [`MEDIA_ASSET_PACKS.md`](../docs/ux-design/specs/MEDIA_ASSET_PACKS.md),
  [`EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md`](../docs/architecture/ecosystem/EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md),
  ADR-0089, ADR-0250 to ADR-0255, ADR-0341; in full, the documents of the crypto_1to1, identity_control_recovery,
  metadata_privacy, ux_accessibility_personalization and client_endpoint_distribution domains; as summaries,
  discovery_first_contact, relay_reachability and time_ordering_events. The full domain reading was done after the code
  was written and before it was committed.

## Decision

1. **Encoder.** The browser's own WebP encoder (a canvas). No codec or dependency is added. A browser that cannot write
   WebP (Safari on Apple devices, as far as known; the Linux WebKit the tests use can) says so and saves nothing.
2. **Making a sticker.** A person picks a picture, places and sizes it in a square, may make a plain background
   transparent, names it and saves it. It is static, at most 512 by 512 pixels and 150 KiB. All of it happens on the
   device. Drawing it again drops the source file's metadata, and Core removes any colour profile, EXIF and XMP chunk
   that is left.
3. **"My stickers"** is one unsigned pack this device writes, at most 48 stickers, kept per device like every pack
   (ADR-0253 ruling 3). Core rebuilds it on each change. An imported pack can never become it, whatever its title.
4. **Starter stickers.** Twenty original static stickers travel inside the app's own code as one unsigned `.ompack`.
   They are added only when the person asks, through the ordinary review and Install step (ADR-0253 ruling 4). It is not a
   catalog: nothing is fetched and no address is compiled in.
5. **Sharing.** An unsigned first release can be sent in a chat as the ordinary attachment of ADR-0254 ruling 3.
   "My stickers" leaves under a pack ID made from its contents, so a later version arrives as another pack instead of an
   unsigned update, which installing refuses. A signed pack cannot be re-sent this way: Core keeps its control state, not
   the signed envelope.
6. **Accessible names.** Each sticker's name is its label, alternative text and fallback text.
7. **Removing.** Removing "My stickers" deletes the stickers the person made, and the confirmation says so.

## Limits

- Sharing "My stickers" again after a change gives the receiver a second pack with the same name.
- Names of starter stickers are in English in every language.
- Background removal only suits one flat colour that reaches the edge.

## Where did authority go?

Nowhere new. A sticker is the person's own data; an unsigned pack claims no provenance and the receiver is told it is
unsigned.
