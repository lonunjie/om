# ADR-UIUX-0023 — The profile photo moves to the top, and Settings gets quieter

**Status:** Accepted (operator, 2026-12-27, after using OM on an Android phone). UI/UX track; presentation only. It changes no Core
authority, protocol, consent rule or default.

**Sources:** the operator's words of 2026-12-27; [`ADR-UIUX-0019`](ADR-UIUX-0019-settings-progressive-disclosure-and-registry.md);
[`UI_UX_SYSTEM.md`](../../architecture/ux/UI_UX_SYSTEM.md); [`AGENT_UX_BRIEF.md`](../AGENT_UX_BRIEF.md).

## Decision

1. **Your photo, at the top of Chats.** On a phone, the way to Settings is the person's round photo at the top of the chat list,
   without their name, as other messengers do. **This departs from** the lower-trailing reach default of the shell for this one
   control, by the operator's choice: it is opened rarely.
   With more than one identity (IdentityProfile), the photo carries a small chevron and opens the identities, with Settings
   below them; nothing about identities sits at the bottom of the screen. On Settings, the way back to Chats is at the top.
   This follows the operator's words the same day ("I thought we move that on top") and keeps "tap avatar, select identity"
   ([`MULTI_IDENTITY_AND_PROFILE_ISOLATION.md`](../../architecture/client/MULTI_IDENTITY_AND_PROFILE_ISOLATION.md)).
   **The field at the bottom says "Search"**, not "Find or do…", which the operator found unclear. **This departs from** the
   wording of the mobile shell prototype; the field's accessible identity stays `Omnibar`
   ([`OMNIBAR_AND_NAVIGATION.md`](../specs/OMNIBAR_AND_NAVIGATION.md) section 14) and it still does actions too.
2. **Support OM is a row of Help and about**, with a rose heart, not an entry under "More". It opens in place. The money entry stays
   last and quiet; nothing is sent or posted without the person's own press.
3. **What's new** is one line that opens. **Open-source licenses** open on their own sheet, closed with its button. Version and
   build move under "More", so the page keeps at most five first-level entries.
4. Two opened items on a page stay independent: opening one does not close another, so nothing moves under the finger.

5. **One way to share an invite.** Where the device has a share sheet, **Share invite link** (the sheet can copy too); **Copy
   link** shows only where there is none, or after sharing fails. "Accept an invitation" lives once, behind "Have an invite?",
   and channel actions sit in their own section below.
6. **Android's springs.** Press, sheet and page motion take the shapes of Material 3 Expressive's motion scheme (Android's
   Compose Material3, Apache-2.0; values as published at <https://www.materialpalette.com/motion>, which cites Compose's motion
   tokens): damping 0.6, stiffness 800 for a press let go; 0.8, 380 for a sheet or page arriving. They are sampled into CSS
   `linear()` inside the duration bands of [`MOTION_AND_PERFORMANCE.md`](../../architecture/ux/MOTION_AND_PERFORMANCE.md); no code is copied. Reduced motion still zeroes
   them. Settings rows sit in rounded groups. Branding, assets and code of other apps are not used.
7. **Calmer words on the Beacon page.** "Use a different Beacon" waits behind its heading. The free-use line names the free
   Cloudflare account where the Beacon's address is Cloudflare's (**a departure** from "no provider names to people", by the
   operator's request); a paid account cannot be told apart.

## Where did authority go?

Nowhere.
