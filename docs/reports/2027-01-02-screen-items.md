# 2027-01-02: the screen items left from first-use feedback

## Design sources read

In full: the `ux_accessibility_personalization`, `client_endpoint_distribution`, `crypto_1to1`,
`identity_control_recovery` and `metadata_privacy` documents and ADRs. Summaries only: `discovery_first_contact`,
`relay_reachability`, `time_ordering_events`, `groups` (only a test stand-in there changed).

## What works (in tests; web app, not released)

- **Beacon page.** One state line and the card that needs pressing come first; how messages travel, the address and
  changing Beacons are behind one fold. An old answer is no longer left up after an update, a repair or a new address,
  and a Beacon that is down is asked again.
- **Android sign-in return.** The tab is asked to be an Auth Tab, with no new library
  ([ADR-0473](../../decisions/ADR-0473-sign-in-returns-by-itself-and-a-shown-photo-is-kept.md)). PKCE, `state` and the token
  exchange are unchanged.
- **Photos.** A setting, off by default, shows them without a tap and says what that tells the sender's side. An opened
  photo is kept encrypted on the device and not fetched again.

## Added later the same night

- The extra-Beacons list is one closed row; removal says the file storage stays (OM asks for no storage permission there).
- Waiting lines in a random order. App icons fill their canvas (the maskable ones keep their safe zone).
- iPhone pictures use four Lucide glyphs (ISC and MIT notices in `safariGlyphs.tsx`; that file and [`tools/om_registry.py`](../../tools/om_registry.py) say so).
- One to three emoji alone are shown larger in one-to-one chats. **Group chats are not done:** they need the group design read in full.
- Wallpapers (ADR-0394 amendment). Per-chat choice is in one-to-one chats only, for the same reason.

## Not tried

- Nothing was tried on a real phone. Auth Tab in particular needs one: Chrome 137 or later, and an app signed with a key
  that `omchat.app` names. A locally signed debug build will fail that check once and then use an ordinary tab.
- The sign-in was not run against live Cloudflare or Google.
- Your own sent photo may be fetched once on the device that sent it, the first time it is shown there.
- Photos in channel posts are not covered by the new setting.

## Operator decisions

None are needed to merge. The setting stays off unless the operator wants it on by default, which would tell every
sender's side when their photos are looked at.
