# ADR-UIUX-0024 — Named second screens, a QR screen with a branded card, and motion that says where you are

**Status:** Accepted (operator request, 2026-12-28, after using OM 0.4.1 on an Android phone). UI/UX track; presentation only,
apart from decision 3's ask-first rule. It changes no Core authority, protocol, wire format or consent default.

**Sources:** the operator's words of 2026-12-28 ("'More' seems bland... They don't have 'More' but still follow progressive
disclosure"; "I clicked Show my QR. Nothing happens. But down below a qr code shows up"; "a QR page and you can either share
or scan"; "make our QR nice looking? Like Telegram? Maybe with OM logo at the center?"; "Should we allow downloading, saving
or sharing"; "The back button also does not have a nice functional animation"; "lots of our wordings are too wordy");
[`ADR-UIUX-0019`](ADR-UIUX-0019-settings-progressive-disclosure-and-registry.md); [`INVITE_QR_MEDIA.md`](../specs/INVITE_QR_MEDIA.md);
[`ADR-0361`](../../../decisions/ADR-0361-own-invites-add-their-first-user-and-the-undo-shows-its-time.md);
[`MOTION_AND_PERFORMANCE.md`](../../architecture/ux/MOTION_AND_PERFORMANCE.md). Outside guidance read: Android's
[settings design guide](https://developer.android.com/design/ui/mobile/guides/patterns/settings) (put the rest on a subscreen;
the row's label matches the screen's title) and Nielsen Norman Group on
[mobile accordions](https://www.nngroup.com/articles/mobile-accordions/) (do not jump an opened section to the top).

## Decision

1. **No "More" fold in Settings.** A page shows its Tier 1 settings; its Tier 2 settings are on a second screen
   (`/settings/<page>/more`) opened by one row named after what is on it ("Visibility and auto-lock", "Calls, extra Beacons
   and privacy", "Delete this profile"). The screen has the same title and a Back control at every width. **Amends
   ADR-UIUX-0019** decision 3 ("one level deep... never as a further menu") and decision 4's "More fold": tiers, the registry
   and the seven main rows are unchanged. A page with nothing in Tier 2 has no such row.
2. **A press shows what it opened.** A disclosure or an "open this" button scrolls its new content into view, only as far as
   needed, smoothly unless motion is reduced.
3. **"My QR code" is a screen** (`/qr`): the code card, Share, Save image, Copy link, Scan, and the "Add them without asking"
   switch. **Saving or sharing the picture turns that switch off first and says so**, because a picture can be posted or
   printed and reach people the person did not choose; the link, sent to one person, keeps ADR-0361's behaviour. Whoever
   joins while the screen is open opens as a chat.
4. **A branded invite card.** Name, the code with rounded modules and corner eyes in OM's blue family, the OM mark in the
   middle on a blue tile, "Scan to message me on OM", "Works once, until <date>", and an OM-blue frame. It stays dark on white
   in every theme, with a four-module quiet zone and quartile error correction. **Amends
   [`INVITE_QR_MEDIA.md`](../specs/INVITE_QR_MEDIA.md) section 2** (no logo, square modules, no accent in modules) for the
   invite card only, by the operator's request. Reliability stays the rule: the mark is a white ring on a blue tile because a
   ring and dot on white read as a fourth corner eye and stopped some scans; a browser test decodes the saved picture. The
   device-link and recovery codes stay plain.
5. **Motion says where you are.** Going deeper slides the new screen in from the end; Back slides what returns in from the
   start, in the standard duration band; reduced motion removes both.
6. **Words.** Scan screens are a heading only ("Scan a contact's OM QR"). Long explanations across the app are cut to what a
   person needs to decide; safety facts stay.

## Where did authority go?

Nowhere. Decision 3 only makes OM ask where it would have added by itself.
