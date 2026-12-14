# ADR-0327 — Link previews sent from the web without a fetcher: a pasted page title or a typed one (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims". Public release gate PR-007 stays open; this ADR is part of its "LinkPreviewProvider privacy design" and does not close it.
- **Date:** 2026-12-14
- **Decided by:** features agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** ADR-0320 (sender builds, receiver never fetches, `om.link-preview.v1`), [`RICH_TEXT_AND_CONTENT_SECURITY.md`](../docs/architecture/safety/RICH_TEXT_AND_CONTENT_SECURITY.md) ("Link previews" and the 2026-09-22 and 2026-09-23 LinkPreviewProvider sections), [`ARCHITECTURE_MANDATED_V1_SURFACES.md`](../docs/ux-design/specs/ARCHITECTURE_MANDATED_V1_SURFACES.md) sections 1 and 9, [`ACTION_TO_CORE_INTENT_MAP.md`](../docs/architecture/ux/ACTION_TO_CORE_INTENT_MAP.md) (`create-link-preview`: privacy-policy-gated, failure-neutral), R-096, T-017, PR-007.

## Context

ADR-0320 let the web client show the cards other clients send, but not make any: it named no provider that a browser can use without OM seeing the person's links, and left the composer chip and the Settings row for the first provider. The question here is whether any fetcher in the web build can pass PR-007 without weakening privacy.

## Options

1. **An OM-run fetch service.** Rejected: OM would see every link a person shares, which ADR-0320 rules out, and it is the SSRF-sensitive server R-096 describes.
2. **The browser fetching the page itself.** Rejected for now: a page cannot be read without the site's permission (CORS), so it would work only for the few sites that allow it; it tells the site the sender's address even when the sender never opened the link; and a fetcher still needs the PR-007 sandbox tests by an independent tool, which no job here can supply.
3. **The person's own Home Worker.** Still the later route for a Home the person owns (ADR-0320 section 5), never the default beta Home. It is a server-side fetcher, so it needs the full R-096 sandbox and PR-007 before any distribution offers it. Not built here.
4. **No fetch at all.** The card is built only from what the sending device already holds: the page title a browser puts in the clipboard beside a copied address, or a title the person types. Chosen.

No fetcher was found that passes PR-007 in the web build without weakening privacy, so none is built. Option 4 has no fetcher, so the SSRF, rebinding, redirect and resource-exhaustion surface PR-007 tests does not exist on this path.

## Decision

1. **The web provider fetches nothing.** When a paste carries an http(s) address as a word and the clipboard's markup links that same address, the link's words (scripts, styles and the like removed, control and direction characters dropped, white space folded, cut to Core's 256-byte bound) become the offered title. The markup is read with an inert parser (`DOMParser`): nothing in it runs or loads, and markup over 64 KB is not read. Otherwise the composer offers "Add link preview" for the draft's first link and the person types the title. No URL is requested by this device or any OM service.
2. **The composer chip.** The card shows the host read from the address, apart from an editable title, and a Remove button. It is shown and sent only while the draft carries its link as a whole word, only with a non-empty title, and only on a text-only message. The send goes through the `send-message` action's new `linkPreview` parameter (`url`, `title`, nothing else) to `SendMessageWithLinkPreview`; the Action Registry refuses a card whose link is not a word of the text, is not http(s) with a host, or has no title. Core checks it again (ADR-0320 section 4).
3. **Disappearing chats send none.** The web host hides the chip in a chat with a timer on; Core and the harness refuse a card there too.
4. **The Settings switch.** "Link previews" sits under Protection, is per device (this browser's storage, as Display and Lock are) and is **off until the person turns it on**, under every privacy level. ADR-0320 section 6 asked for on under Recommended; that default waits until PR-007 is closed, because the gate is still open and the beta makes no preview claim. Under Maximum Privacy turning it on is allowed: it starts no automatic fetch, which is what that level forbids.

## Consequences

- People can send previews from the web with nothing about their links visible to any OM server or to the linked site.
- A card is only as good as the copied or typed title; there is no description or picture from the web yet.
- Not yet: the share-sheet title (Web Share Target) as a second zero-fetch source, a Home Worker fetcher with the R-096 sandbox, previews in Rooms, the ADR-0148 extension vectors (with the batched pre-release run), and turning the default on under Recommended once PR-007 is closed.
- Tests: `packages/om-ui/src/conversations/linkPreviewComposer.test.tsx`, `apps/web/src/core/linkPreviewPrefs.test.ts`.
