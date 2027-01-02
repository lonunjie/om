# ADR-0475 — GIF search, off until turned on, starting with Wikimedia Commons

- **Status:** Accepted by operator delegation (Majal, 2027-01-02: one picker with every provider the person turns on,
  the terms of each respected)
- **Date:** 2027-01-02
- **Amends:** [ADR-0399](ADR-0399-sending-gifs.md) point 3 and [ADR-0253](ADR-0253-expressive-media-delegated-product-boundaries.md)
  ruling 5, which left GIF search without a decision. This is the decision [ADR-0250](ADR-0250-authorize-expressive-media-engineering.md)
  decision 2 asks for.
- **Design sources read:** [`EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md`](../docs/architecture/ecosystem/EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md),
  ADR-0250, ADR-0253, ADR-0320, ADR-0327, ADR-0399, and the domains listed in ADR-0474.

## Decision

1. **Every provider is off** until the person turns it on, per device, from the picker, on a short screen saying who
   learns what. Nothing is requested from a provider before that. It can be turned off in the same place.
2. **A search runs only when the person presses Search**, straight from their device. No suggestions while typing, no
   trending list on opening, no analytics.
3. **A chosen GIF is sent as an ordinary sealed attachment** (ADR-0399), so the people who get it contact nobody. Where a
   provider's terms forbid keeping or sending a copy, OM does not send one.
4. **Credit travels with it:** the title, author, licence, licence address and source page go as the message's text.
   A file without a stated licence is not offered.
5. **Wikimedia Commons first.** It needs no key and allows reuse under each file's licence. OM names itself in the
   `Api-User-Agent` header as Wikimedia asks. The media hosts it may load from are fixed in code.
6. **No Beacon route yet.** Wikimedia's guidelines do not say a proxy is allowed and bar sublicensing; GIPHY forbids one
   and Klipy needs written approval. A Beacon that fetches third-party addresses also needs gate PR-007 (ADR-0320 point 5).
7. **Other providers are not built.** What their published terms say, read 2027-01-02:

| Provider | Proxy | Keep or send a copy | Other conditions |
|---|---|---|---|
| GIPHY ([developer docs](https://developers.giphy.com/docs/api/); the terms page could not be read) | Forbidden | Forbidden | Own grid only, never mixed; "Powered By GIPHY"; a key, 100 calls an hour until approved for production |
| Klipy (terms of 2026-11-26) | Needs written approval | Forbidden without written approval; terms and integration rules disagree about sending | Own result set only; a key |
| Tenor | — | — | Takes no new API clients since January 2026 |

A GIPHY GIF could therefore only travel as a reference the receiver loads from GIPHY. The operator has ruled how that must
look (a plain warning, "Show once" or "Always show", nothing contacted before the press). It needs a new message field, a
key whose supply does not tie every OM user to SeedLife's account, and the terms page read in full; a later ADR.

## Not yet

Animated previews in the results. Saved GIFs and what a receiver can keep are [ADR-0476](ADR-0476-saved-gifs-and-keeping-what-arrives.md).

## Privacy levels (operator ruling, 2027-01-02)

The identity's privacy level applies to every outside GIF or sticker service.

| Level | Turning a service on | A received GIF hosted by the provider |
|---|---|---|
| Recommended | Off until turned on | **Show once** or **Always show** |
| Hardened | Off until turned on, with a stronger warning | **Show once** only |
| Maximum | No outside service can be turned on or contacted; only saved GIFs, stickers and copies received directly | "<name> sent a GIPHY GIF. Blocked because you're on Maximum privacy.", with **Why?**, and no one-press way to lower the level |

Raising the level clears every **Always show** and turns off each service the new level forbids. A mix of settings counts
as Hardened, and a level that cannot be read as Maximum. The switch belongs to the identity, not the device (this
replaces "per device" in point 1). Commons sends copies, so only the first two columns apply to it today; the third binds
the GIPHY work when there is any.

## Where did authority go?

Nowhere. Wikimedia learns what a person searches for and from which address, and only after they turned it on.
