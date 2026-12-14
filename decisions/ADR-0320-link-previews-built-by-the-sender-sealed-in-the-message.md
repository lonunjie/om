# ADR-0320 — Link previews: built by the sender, sealed in the message, never fetched by a receiver (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims". Public release gate PR-007 (link-preview security) stays open and still applies to any fetcher.
- **Date:** 2026-12-14
- **Decided by:** features agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) (link preview row: optional, privacy-preserving provider/client boundary, failure never blocks delivery), [`RICH_TEXT_AND_CONTENT_SECURITY.md`](../docs/architecture/safety/RICH_TEXT_AND_CONTENT_SECURITY.md) ("Link previews", the 2026-09-22 SSRF boundary and the 2026-09-23 resolution), [`ARCHITECTURE_MANDATED_V1_SURFACES.md`](../docs/ux-design/specs/ARCHITECTURE_MANDATED_V1_SURFACES.md) section 9, Q-046, Q-059, R-096, T-017, ADR-0148, ADR-0149, ADR-0155 (non-critical presentation extensions), ADR-0252 (registering a W1 non-critical extension), ADR-0318.

## Context

The design asks for previews that never leak who reads a link: automatic direct fetching discloses the recipient's IP and activity (threat "link-preview beacon"), a fetcher is SSRF-sensitive infrastructure (R-096, PR-007), and Maximum Privacy performs no automatic fetch. It does not fix where a preview's content travels. OM had no preview code.

## Decision

1. **The sender builds, the receiver never fetches.** Only the sending device may produce a preview, through a `LinkPreviewProvider` it chose. The preview (URL, title, optional description, optional picture) travels inside the end-to-end encrypted `message.create`, so the site learns at most that the sender looked, which it already did when the sender opened the page. No receiver, and no OM-run service, ever requests the URL to draw the card.
2. **Wire.** A new non-critical key-23 extension `om.link-preview.v1` on `ConversationEvent` (`LinkPreviewV1Extension`): `0` url (tstr 1..2048, http or https with a host), `1` title (tstr 1..256), `2` description (tstr 1..512, optional), `3` image_attachment_index (uint 0..31, optional; an `image/*` attachment of the same create). Registered in `om-numeric-fields.json` and mirrored in [`om-cbor-profile.json`](../spec/registries/om-cbor-profile.json), wave W1, like ADR-0252. Per ADR-0155 it is meaningful only on `message.create`, a schema failure ignores the card and never the event, and a W0 client shows the plain text with the link.
3. **The card follows the text.** A receiver shows the card only while the message's current text carries the URL as a whole word, so an edit that removes the link removes the card, and a deleted message shows none. Every field is untrusted sender text drawn as inert text (control characters dropped, trimmed, bounded). The card shows the host read from the URL itself, apart from the title, so a misleading title cannot pass for the site. The card is not a second link; the link in the text keeps its existing safety handling.
4. **Sending.** Core takes a preview only through `SendMessageWithLinkPreview`, and refuses it (`Invalid`, nothing sent) when the text does not carry the URL as a word, when the URL is not http(s) with a host, when the title is empty after cleaning, and in a chat with a disappearing timer on. A disappearing chat sends no previews, which keeps those chats to the least content and the fewest fetches.
5. **No fetcher in the web build.** A browser cannot read another site's page without that site's permission, and OM will not route the URL through a server it runs. So the reference web client ships no provider yet and builds no previews; it shows the cards other clients send. A provider comes later and must pass PR-007 (scheme allowlist, private and metadata address blocking, DNS and redirect revalidation, rebinding resistance, time, byte, decompression and image bounds) before any distribution offers it. The first candidates are a native client fetching directly, and the person's own Home Worker when the Home is theirs, never the default beta Home.
6. **The setting.** With the first provider, Settings gets "Link previews" (on under Recommended, off under Maximum Privacy, and the sender can always remove a preview before sending). There is nothing to turn off before then: receiving a card never fetches anything.

## Consequences

- No receiver ever reveals it opened a chat that holds a link.
- The web build cannot send previews until a provider exists. That is the cost of not running a URL-seeing service.
- The picture (key 3) is registered now so adding pictures later does not make older clients drop the whole card; no client sets it yet.
- Not yet: the provider, the composer chip that offers and removes a preview, the Settings row, previews in Rooms, and conformance vectors for `om.link-preview.v1` (to join the ADR-0148 extension corpus with the batched pre-release run).
- Tests: `crates/om-core/tests/chat_link_preview.rs`, `crates/om-core/src/present.rs` (`link_previews_follow_adr_0320`), `packages/om-ui/src/conversations/linkPreview.test.tsx`.
