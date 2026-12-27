# ADR-0413 — Bold, italic and strikethrough, typed with markers (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-27
- **Decided by:** features agent under the operator's delegation of 2026-12-11 and of 2026-12-14, on the parity gap list of [`2026-12-27-state-for-the-next-agent.md`](../docs/handoff/2026-12-27-state-for-the-next-agent.md).
- **Builds on:** [`RICH_TEXT_AND_CONTENT_SECURITY.md`](../docs/architecture/safety/RICH_TEXT_AND_CONTENT_SECURITY.md) "Paste/import" (the composer may parse Markdown-like syntax locally into RichTextV1), [`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) "RichTextV1".

## Decision

1. **How it is typed:** `*bold*`, `_italic_`, `~struck~`, as widely used messengers do. Ctrl or Cmd with B, I, or Shift+X puts the markers around the selected words. No toolbar.
2. **A marker counts** only when no letter or digit is outside it, no space is inside it, both are on one line and the pairs nest. Addresses and mentions are never read for markers.
3. **On the wire there are no markers.** Core sends marks 1, 2 and 4 on RichTextV1 text runs, in a frozen W0-valid body, so another app shows the words formatted or plain, never with symbols.
4. **On this device the words are kept as typed.** A received message is written back with the same markers, only when that reads back as the same marks; otherwise it shows plain. Editing therefore shows the markers. Copy keeps them; previews, lists and search use the words alone.
5. **Where:** messages, captions, replies, mentions and edits, in chats and groups. Channel posts, polls, statuses and cards stay plain.
6. **Not built:** lists, underline, spoiler and code.

## Where did authority go?

Nowhere. The sender chooses how their own words look.

## Consequences

- A person who types a pair of markers meaning the symbols gets formatting, as in other messengers.
