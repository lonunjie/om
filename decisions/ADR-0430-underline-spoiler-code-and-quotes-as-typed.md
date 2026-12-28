# ADR-0430 — Underline, spoiler, code and quotes, typed with markers

- **Status:** Accepted. Asked by the operator ("Build all the unbuilt items", Majal, 2026-12-28); the choices below are by
  the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently
  audited; no security claims".
- **Date:** 2026-12-28
- **Class:** additive. No wire format changes: marks 3, 5 and 6 and block types 2 and 3 are already in the frozen W0 grammar.
- **Builds on:** [`ADR-0413`](ADR-0413-bold-and-italic-as-typed.md) (which left these out),
  [`RICH_TEXT_AND_CONTENT_SECURITY.md`](../docs/architecture/safety/RICH_TEXT_AND_CONTENT_SECURITY.md) "RichTextV1",
  "Code and quotes", "Spoilers" and "Paste/import".
- **Design sources read:** in full, the rich text document and the documents and ADRs the design gate lists for
  `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy`, `time_ordering_events` and
  `ux_accessibility_personalization`; the summaries of `client_endpoint_distribution`, `discovery_first_contact` and
  `relay_reachability`; the UI brief. Not read: the constitution beyond what those documents hold.

## Decision

1. **How it is typed**, as widely used messengers do: `__underlined__`, `||spoiler||`, `` `code` ``, a line starting `> `
   for a quote, and lines between two ```` ``` ```` lines for a code block (a language name may follow the first). Ctrl or
   Cmd with U, Shift+M or Shift+P puts underline, code or spoiler around the selected words. No toolbar.
2. **A marker counts** by ADR-0413's rules. Nothing inside code is read as a marker or made into a link. An unclosed fence,
   a bare `> ` and a code block that would hold a mention stay as typed.
3. **On the wire there are no markers:** marks 3, 5 and 6, a Quote block and a CodeBlock. List items stay paragraph blocks.
4. **Hidden words** are covered until the person presses them, and a screen reader does not read them until then. Reply
   quotes, the chat list, pinned and starred messages show `•••` in their place; search does not index them; no link card is
   offered for a hidden address. Core cuts a reply preview from the words without markers, so a cut cannot uncover them.
   Copy and edit keep the markers. A spoiler is not access control: the words are in the message.
5. **Another app's marks that markers cannot say** show plain, except that hidden words stay hidden where that can be said.
6. **Where:** messages, captions, replies, mentions and edits, in chats and groups, as ADR-0413.

## Where did authority go?

Nowhere. The sender chooses how their own words look, and the reader chooses when to uncover them.

## Consequences

- Version 0.4.2 and earlier show these words with no formatting: **hidden words are visible there**. A release note must
  say so.
- A typed pair of markers meant as symbols becomes formatting (`__init__` shows underlined; `` `__init__` `` does not).
- A list item that is also a quote is not offered.
