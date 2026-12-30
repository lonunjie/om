# ADR-0364 — Android host: one bridge, the platform's saver and share sheet, sign-in in a tab, and persistent wake

- **Status:** Accepted
- **Date:** 2026-12-22
- **Builds on:** ADR-0152, ADR-0153, ADR-0210, ADR-0349, ADR-0353, ADR-0355
- **Amends:** ADR-0355, only where it says the host has no JavaScript bridge until a platform capability needs one: now several do
- **Does not amend:** any wire object, key, route or Home API operation

## Context

In the thin host of ADR-0355 a WebView drops browser downloads, other apps cannot share to OM, sign-in leaves the app, and
there is no Web Push, so a closed app hears nothing.

## Decisions

### 1. One bridge, for OM's own page only

`window.omHost` is a WebView message listener (`WebViewCompat.addWebMessageListener`) limited to the origin
`https://om.lonunjie.org`, answered for the main frame only. `addJavascriptInterface` was not used: it puts its object into
every frame the WebView holds and does not say who is calling. Messages are versioned JSON requests and answers. A WebView
without the feature has no object and the page behaves as in a browser. No messaging, key or account logic is in Java.

### 2. Save and share

"Save file" opens the system file saver and the page streams the bytes in pieces; an unfinished file is deleted. A share
from another app (host intent filter, or the installed web app's `share_target`, answered by the service worker) waits on
the device until the person picks a chat; it then fills the composer. Sharing sends and uploads nothing. The web share is
kept unencrypted in the origin's storage until taken, cancelled or ten minutes old. Any web page can post to the share
target too; all it can do is offer text or files that the person sees and may send or cancel.

### 3. Sign-in

The provider's sign-in page opens in a Custom Tab, asked for by intent with no added library, or in an ordinary tab. PKCE
state stays in the page's storage. The return is an App Link. Until [`assetlinks.json`](../apps/web/public/.well-known/assetlinks.json) is published it opens in the browser,
which holds no pending sign-in: a mark at the start of `state` (`app~`) lets that page show one link back into the app.

### 4. Wake: `persistent` only

While the person has turned notifications on, a foreground service holds the Home's existing wake sockets
(`om.relay.wake.v1`), one per unmuted mailbox, at most 16, and shows one notice with no name, count or text when a socket
reports a newer item and the app is off screen. It fetches and decrypts nothing. The page gives the host the address, the
routing label and the authentication frame it would send itself. `none` remains the default. The permission
`POST_NOTIFICATIONS` is requested only from the person's tap on the existing ask or the Settings switch. No FCM.

**`unifiedpush` is not built.** The Home's sender accepts only the major browsers' push services, plus hosts the owner adds
by configuration (`OM_PUSH_HOSTS`). A UnifiedPush distributor's endpoint is therefore refused on an ordinary Home. Closing
that gap needs a decision on which endpoints a Home will call, which is not made here.

## Where did authority go?

The wake channel authenticates with a mailbox's **receive capability**; there is no wake-only one. The service therefore
holds, for each listened mailbox, a capability that could also fetch that mailbox's sealed items, acknowledge (delete) them
and register push addresses. It holds no key that opens them and no identity, account or deposit capability. The service
code uses the frame only to authenticate the socket. These bytes are kept in memory, never written to disk, so ending the
process or restarting the phone ends the alerts until OM is opened again. They stay while the app is locked: locking does
not stop alerts, and the notice reveals only that something arrived.

The Home sees a connection from the device for as long as alerts are on, not only while the app is on screen: the same
class of fact as `drain` polling (HOME_WAKE_CHANNEL section 4), over more of the day. No vendor push service is involved.
Turning alerts off closes the sockets; nothing is registered at the Home, so nothing outlives it.

## Limits

- Android may delay or stop the service to save power; no timing is promised.
- A wake also happens for items that are not messages (receipts and the like), so a notice can be followed by nothing new.
- Mailboxes made while the app was away are added when it next leaves the screen.
- Only one identity profile, as for Web Push.
- The foreground service type is `specialUse`; a store listing would have to justify it.

## Amendment 2026-12-30: channel alerts, looked for by the phone

The operator asked for channel alerts where they did not work yet ("Make alerts work", 2026-12-30). This amends decision 4 and
the sentence "It fetches and decrypts nothing".

1. **The wake service also reads channel pages.** For channels whose alerts are on (ADR-0365 amendment of the same day), the
   page gives the host the public page addresses and the digest it last saw. About every half hour the service reads them
   (https only, no redirects, bounded) and shows the same content-free notice when one changed. It decrypts nothing and keeps
   only digests, in memory.
2. **No Beacon is asked**, unlike the web app, so nobody's Beacon learns what the phone's owner follows and guests have this
   too. The cost: the channel's service sees the phone's network address about every half hour while alerts are on, which the
   warning says before follower alerts are turned on.
3. **One added permission, `WAKE_LOCK`**, held a minute at most during a look.

**Where did authority go?** Nowhere. The addresses are public and reading them grants nothing.

**Limits.** Android may delay a look. Nothing is noticed after the process ends, until OM is opened again, as for messages. Not
tried on a real phone.
