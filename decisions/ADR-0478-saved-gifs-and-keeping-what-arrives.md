# ADR-0478 — Saved GIFs, and keeping what arrives

- **Status:** Accepted by operator delegation (Majal, 2027-01-02: one picker with one's own GIFs; a received GIF or sticker
  can be kept, and its service turned on)
- **Date:** 2027-01-02
- **Amends:** [ADR-0475](ADR-0475-gif-search-off-until-turned-on-starting-with-wikimedia-commons.md), "Not yet"
- **Design sources read:** as ADR-0474 and ADR-0475.

## Decision

1. **Saved GIFs are local.** At most 24, of 4 MiB each. Core seals each under a fresh key like a pack item; the host keeps
   the sealed bytes and the key stays in the pack inventory record. They are not synced, and no wire object, field or
   registry row is added.
2. **A saved GIF keeps its credit** and sends it again, so a licence's attribution is not lost. Sending one asks no provider.
3. **On a GIF or sticker in a chat:** **Save GIF** keeps it; **Save to my stickers** adds a static sticker of at most
   150 KiB (ADR-0474). Nothing is fetched before the press.
4. **The same service.** Where a message carries a Commons credit and Commons search is off, a button opens the picker on
   GIFs, which shows ADR-0475's notice first. The credit text is only what the sender wrote: it opens a notice, nothing else.
5. **No route through a person's Beacon.** It needs a new endpoint in the Beacon's HTTP interface (a wire change), every
   Beacon updated before the choice works, and a Beacon that fetches from a third party, which falls under gate PR-007.
   Wikimedia's guidelines do not say a proxy is allowed and bar sublicensing. It would hide the person's address from
   Wikimedia, not the search words, and Wikimedia would see Cloudflare's address instead. Not built.

## Limits

An animated sticker, or one over 150 KiB, cannot be added to "My stickers". A GIF sent by another app with no credit is
saved with none.

## Where did authority go?

Nowhere new.
