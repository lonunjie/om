# Reviewer and tester links (built, not deployed)

Written 2026-12-30, for a special or modified Beacon set up in OM's own Cloudflare account just for this. The Beacon side
(home-api.md section 12, ADR-0461) and the app side are built; deploying the review Beacon, making the store link and the
Play Console details are still to do. One Beacon account serves a device's pair of profiles.

## What it is
A link, no sign-up, that makes two connected throwaway accounts (Tester A and Tester B) on one device. A reviewer sends
from A, switches profile to B, reads and replies. Two people with the same link each get a pair and can connect across
pairs with ordinary invites. Testers never reach the operator. Note: only the profile on screen looks live (from the code,
not tested); if a reply without switching is wanted, that needs an always-on echo program.

## Where it runs
A separate, modified review Beacon in OM's Cloudflare account, not the operator's Beacon. First check whether that account
hosts anything whose free allowance testers would share.

## Links and accounts
- Owner creates a link (label, optional expiry, limit of live accounts) and can revoke it.
- The store review link does not expire; other links expire after 14 days unless set otherwise.
- Revoking stops new accounts and removes the link's accounts at once.
- Token after `#` (`/#test/<token>`); the Beacon keeps only its hash.
- Accounts are removed from the Beacon after 7 days (a setting); the app says the test account ended and offers a new one.
- At the limit, drop the oldest account instead of refusing, so the store link always works.

## Why guest passes cannot do it
Single use; no file storage, push or media; small queues, 12 resources; a 30-day closing period (R-266); sending stops
after 24 hours until setup is finished (ADR-0354). An ordinary invite link works once, for 7 days (ADR-0371).

## What to build
- Beacon: a new "tester" admission, close to a linked device's rights (home-api 3.7 rule 2), with tighter quotas, an expiry
  and immediate removal. **Ask the operator first** before skipping the 30-day closing period (R-266) for tester accounts.
- Beacon: link registry and a small owner page (new link, list, revoke), unlocked by the review Beacon's setup secret,
  usable from a phone.
- App: handle `#test/`, make and connect the pair, ended-account state, never show setup or "finish setting up" to testers,
  and refuse contacts and addresses outside the review Beacon (enforced in the app only).
- Spec (home-api.md) and an ADR; an end-to-end test from a fresh Android install.

## Not checked
Whether calls, channels and groups work with a tester admission, and whether groups are in the build Google would review.
Opening omchat.app links in the Android app needs a release that publishes [`assetlinks.json`](../../apps/web/public/.well-known/assetlinks.json), so pasting must work alone.
Whether Play's form insists on a user name and password. Features needing the tester's own cloud cannot be tried this way.

## Store rules read
- Google Play (support.google.com/googleplay/android-developer/answer/15748846): access must be reusable, available at all
  times, from any location, in English; Play says it cannot create new accounts. That a link which makes accounts is
  acceptable is our reading.
- Apple guideline 2.1(a): a demo account or an approved demo mode with the back end live. Our reading that this counts.

## Play Console sign-in note (once built; check button names first)
Answer "Yes" (part of the app is restricted), then:

```
OM is a private messenger. No sign-up or password is needed.
1. Open OM and tap "Have an invite?".
2. Paste this link: <review link>
3. Tap "Start test".
4. OM makes two test accounts, Tester A and Tester B, already connected.
5. Send a message from Tester A, then switch to Tester B to read and reply.
The link works at all times and can be used again.
```
