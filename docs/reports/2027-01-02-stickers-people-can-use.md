# Stickers people can use (2027-01-02)

Branch `work/om-stickers`. Not merged, not released. Decision record: [ADR-0474](../../decisions/ADR-0474-starter-stickers-and-stickers-from-your-own-pictures.md).

## Design sources read

Before building: [`MEDIA_ASSET_PACKS.md`](../ux-design/specs/MEDIA_ASSET_PACKS.md), ADR-0089, ADR-0250 to ADR-0255 and ADR-0341.
After building and before committing, because the Core changes map to them: the documents of crypto_1to1,
identity_control_recovery, metadata_privacy, ux_accessibility_personalization and client_endpoint_distribution in full,
[`EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md`](../architecture/ecosystem/EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md),
and the summaries of discovery_first_contact, relay_reachability and time_ordering_events. That reading led to two
additions: removing "My stickers" now says the stickers are deleted, and the action-to-Core map lists the sticker actions.

## Built

- **Starter pack:** 20 original static stickers (a seed character, drawn in [`apps/web/build/starter-stickers.mjs`](../../apps/web/build/starter-stickers.mjs)), 270 KB,
  inside the app's code. Added through the ordinary review and Install step.
- **Make a sticker:** from any picture the browser can open; crop and size in a square, optional plain-background removal,
  name; metadata removed; on the device only. At most 48 stickers of 150 KiB each.
- **Send a pack:** from an unsigned pack, as an ordinary attachment.
- **Picker:** stickers show as pictures; favourites, previews and delete sit under Edit.

## Gaps

- **Safari and iPhone cannot make stickers** (no WebP encoder). They can still use and receive them. Fixing it needs an
  encoder of our own or a dependency: a separate decision.
- Sharing "My stickers" again after a change gives the receiver a second pack with the same name.
- Signed packs cannot be re-sent from the picker.
- Starter sticker names are English only. Own stickers cannot be used as reactions.
- **In the chat a sticker still shows its name and "Show image"** until tapped, as before. `work/om-screens` adds a
  setting to show photos without a tap; stickers should follow the same setting once that has landed.
- The old pack browser test had been skipped everywhere and no longer matched the app; the setup test bundle now turns
  stickers on, as release builds do, so both sticker tests run.
- Not tried on a real phone.

## Sticker store: a proposal for the operator (nothing built)

ADR-0254 ships no catalog or link resolver, and ADR-0250 point 5 says the project hosts no catalog or marketplace.

| Option | What it is | Who learns what | Cost |
|---|---|---|---|
| A. Person to person (now) | Packs travel as files in chats. | Only the people you send to. | None. |
| B. Packs on ordinary websites | Anyone publishes `.ompack` files; you download one and add it from a file. | The website sees your address and what you download. OM fetches nothing. | No code. Not hosted by SeedLife. |
| C. Packs posted in OM channels | A maker posts packs in a channel; followers tap Review. | The maker's Beacon sees that your address reads the channel, as for any channel. | Check first that channel posts can carry the file; small UI work. |
| D. A catalog inside OM | You add a catalog address and browse in the app. | The catalog sees your address, when you browse and what you pick. | New ADR and resolver design. A catalog hosted by SeedLife would also go against ADR-0250 point 5. |

**Recommendation:** stay with A. If you want browsing later, C: it reuses channels and adds no new party. Neither B nor C
lets anyone vouch that a pack is safe to use under its licence.

## GIF search (added the same day, [ADR-0475](../../decisions/ADR-0475-gif-search-off-until-turned-on-starting-with-wikimedia-commons.md))

Built: **GIFs** in the sticker picker, from Wikimedia Commons. Off until turned on from the picker, on a screen saying what
Wikimedia sees; a search only on **Search**; the chosen GIF is sent as a sealed attachment with title, author, licence and
source as its text, so the receiver contacts nobody. No key, no policy (CSP) change.

What the providers allow (read 2027-01-02; the table is in ADR-0475):

- **GIPHY:** no proxy, no caching, no copies. Its terms and privacy pages refused to load, so only the developer docs were
  read. Not built.
- **Klipy:** no proxy and no copies without its written approval. Not built.
- **Tenor:** takes no new API clients.
- **Commons:** reuse under each file's licence. A proxy is not addressed, so there is no Beacon route.

**Added after that ([ADR-0478](../../decisions/ADR-0478-saved-gifs-and-keeping-what-arrives.md)):** saved GIFs in the picker; on a received GIF or sticker, save
it; on a Commons GIF, turn the same search on after its notice. Live Commons search was tried once from a local build of
the app (Chromium): results, thumbnails and sending worked.

**Not built:** GIPHY and its "Show once / Always show". The route through the person's Beacon: it needs a new endpoint in
the Beacon's interface (a wire change), every Beacon updated, and gate PR-007 for a fetching Beacon; Wikimedia does not
say a proxy is allowed. It would hide the person's address from Wikimedia but not what they search for. Animated previews.

**Privacy levels** (operator ruling, in ADR-0475) now bind Commons: stronger warning at Hardened, nothing outside at
Maximum. A browser test counts requests at Maximum. "Show once / Always show" applies to provider-hosted GIFs, so it
arrives with GIPHY.

**Sticker art and names** were checked for international use: 20 plain English names, no culture-specific words. The
drawings use a thumbs-up and a four-leaf clover, which read differently in a few places.

**For the operator**

1. GIPHY: a GIF could only travel as a reference that the receiver loads from GIPHY. It needs a new message field, an API
   key and GIPHY's terms read by someone whose browser can open them.
2. Keys: a key typed in by each person ties nobody to SeedLife but is not "easy for grandma". A SeedLife key in the app is
   easy and makes SeedLife's account something the product depends on. Recommended: do neither until GIPHY's terms are read.
3. Klipy: worth asking for written approval to send copies, if a second provider is wanted.
