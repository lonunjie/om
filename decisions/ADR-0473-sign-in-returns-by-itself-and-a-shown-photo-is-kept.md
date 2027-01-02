# ADR-0473 — The sign-in returns to the Android app by itself, and a shown photo is kept

- **Status:** Accepted: the operator asked for the missing items of the first-use report (2027-01-02) to be built. No security claim.
- **Date:** 2027-01-02
- **Amends:** [ADR-0364](ADR-0364-android-host-bridge-and-persistent-wake.md) rule 3: the sign-in tab is also asked to be an Auth Tab. [ADR-0416](ADR-0416-a-received-file-asked-for-from-your-own-device.md) decision 5: a photo that was opened is kept on an only device too.
- **Design sources read:** the `client_endpoint_distribution` and `ux_accessibility_personalization` documents and ADRs in full; `discovery_first_contact` and `relay_reachability` by summary; for the photos, also `crypto_1to1`, `identity_control_recovery` and `metadata_privacy` in full and
  `time_ordering_events` by summary.

## Context

After allowing access at Cloudflare, the person stayed on a web page with an "Open OM" button: a browser does not open an app
from a redirect without a press.

A received photo waited for a tap, and was fetched again every time the chat was reopened. Each fetch tells the delivery
service that holds it when, and from where, it was looked at.

## Decision

1. The Android host asks for the sign-in tab as an Auth Tab, with the extras of androidx.browser's `AuthTabIntent` set
   directly, as it already asks for a Custom Tab. No library is added.
2. It asks only where the sign-in's `redirect_uri` is `https` on the app's own host. The browser checks that host's
   [`assetlinks.json`](../apps/web/public/.well-known/assetlinks.json) before handing the return over.
3. The returned address is treated as an App Link is: only the app's own origin is loaded, and a Drive return is handed to the
   waiting page. The sign-in's secret, its `state` and the token exchange do not change.
4. A browser without Auth Tab (Chrome before 137, and others) shows an ordinary Custom Tab, and the return is an App Link or the
   "Open OM" page as before.
5. Where the browser cannot check the host (a build signed with a key the site does not name, or no network for the check), the
   return is not given. The next press in the same run of the app uses an ordinary tab.

## Photos

6. Settings > Privacy has "Show photos without a tap", **off** until the person turns it on, with beside it: the sender's
   delivery service can then tell that you looked, and from where. With it on, a photo is fetched when it comes onto the
   screen, not before. View once photos are never shown this way. It is a setting of this device.
7. A photo that was opened is kept, sealed, in the files this device already keeps (ADR-0407, ADR-0416), on an only device
   too. Coming back to the chat shows it with nothing fetched, whatever the setting says.
8. Those stores stay bounded (64 MiB and 256 files received, 64 files sent) and the oldest give way. The copy goes when
   the message is deleted or disappears. Only ciphertext is kept; the key stays in the message.

## Limits

- Tried by building, not on a real phone.
- The extras' names are AndroidX's. If AndroidX changes them, the tab is an ordinary one again.

## Where did authority go?

Nowhere. The same return reaches the same app, and the same file stays on the same device.
