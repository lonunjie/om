# Remaining work, 2026-12-30

Written so another agent can continue. Start from [`AGENTS.md`](../../AGENTS.md) and the
[2026-12-27 state note](2026-12-27-state-for-the-next-agent.md). Jobs still running on 2026-12-30 add their own leftovers
at the end of this file; check `git log` before starting on anything they cover.

## The next release (only on the operator's word)

The operator said on 2026-12-30: "no release yet until all the changes we made are good". Do not release, and do not
prepare a release, until they ask.

- Web app first, then Android, because the Android app is built from the signed web release. Android goes to Play
  internal testing only.
- A release stops unless the exact commit passed its checks ([`deploy/require-checks.mjs`](../../deploy/require-checks.mjs)). An iPhone simulator run that
  could not start does not block; one that failed or hung does.
- Release scripts: `deploy/release-sign-and-stage.sh`, [`deploy/ANDROID_PLAY.md`](../../deploy/ANDROID_PLAY.md). Signing is done on the operator's
  workstation, with the operator's go-ahead.
- After the release, check on a real Android phone that a browser sign-in returns to the app by itself.

## Release notes must say

- No rollback to 0.4.1.
- Everyone in a group needs the update for: topics, topic moderators, reply threads, group photos, earlier messages for
  new members, chat access for agents, and (likely) bots. Only groups made after the update can add a bot.
- 0.4.2 and earlier show hidden (spoiler) words openly, show no "Forwarded" label and ignore the no-name request.
- A block carries to your other devices only when both have the update.
- Older builds show no community or discussion group, only the owner's channel posts, and only the words of a photo post.
- Each person's own Beacon needs the update for second-device posting, channel alerts, followers, channel photo removal
  and the new recovery clock.
- Recovery: an account keeps its 72-hour wait until it makes a new safety code; update every device before making a new
  code under Maximum Privacy or after more than 8 account changes; the recovery kit needs a new safety code on existing
  accounts.
- Swiping a chat left now archives it on that device.
- Anyone holding a new group link can take a guest place on the sharer's Beacon (10 at a time, 5 a day). It counts for a
  day, and for the full 30 once they are let in; turning them down frees it at once (ADR-0453).
- No security claims: not independently audited.

## Not yet tried for real

Real phones, live Beacons, two-device same-network delivery, the two-phone guest journey, calls (including more than four
people on a free Cloudflare account without a card), real R2 / S3 / NAS / Google Drive storage, and a screen reader.
Many new screens have not been looked at by eye.

## Open, needs the operator

- Alerts for guests in channels (who would hold the guest's alert address).
- Google Drive and Play store forms, and the operator's real-phone tests.
- A way back to a lost chat without a new invite, and group ordering through one member: the operator kept both as they are.

## Left to build

| What | Size | Note |
|---|---|---|
| Community powers over groups; nesting communities | L | [`docs/reports/2026-12-29-communities-inside-communities-and-group-rules.md`](../reports/2026-12-29-communities-inside-communities-and-group-rules.md) |
| More than one community admin | M-L | Needs a design decision |
| Bots in one-to-one chats; published bot program; screen to withdraw a bot key | M | A newer member also does not hear a bot whose adder left |
| Follow, mute and list reply threads; schedule, polls and stickers inside a thread | M | ADR-0426 |
| Sending a file in pieces straight to the other person (no store) | S-M | ADR-0422; Core's limit on live direct offers needs a decision |
| Storage pool: desktop and Android devices as places that keep files, with selective sync | M-L | Needs a design decision: ADR-0419 leaves it open. Keeping from group chats is built |
| "Send anyway" for groups above 512 devices | S | ADR-0420 |
| Replacing a safety code with two main devices: Core is built and switched off | M | ADR-0459. Left: the specialist sign-off (ADR-0231, ADR-0236), CDDL and label registration, the screens |
| Referral tokens | S-M | ADR-0435 |
| Translations (Spanish and Chinese first, Hosted Weblate) | M | |
| Plugins and bridges | L | When users ask (ADR-0345) |
| Desktop and iOS apps, screen sharing, independent audits | L | Later by plan |
| Reviewer and tester links, see [`2026-12-30-reviewer-test-links.md`](2026-12-30-reviewer-test-links.md) | M-L | Not built |

## Android sign-in and screens

The sign-in return (App Link and [`assetlinks.json`](../../apps/web/public/.well-known/assetlinks.json) with all three app signing certificates) is on main. The fixes
from the operator's phone test are on main too: see "Screen fixes" below.

## Leftovers from running jobs

### Channel alerts, storage permission and channel posting (done, on main, not released)

Built: posting from a second device, poster names, alerts while closed for owners and followers (browser through the person's
own Beacon; the Android app looks for itself), follower count with names by choice, and an optional R2 permission asked at
setup and update (`workers-r2.write`, added to the OAuth client on 2026-12-30).

- **Operator's choice, not built: alerts for guests in a browser.** A browser guest gets no closed-app alerts at all
  ([ADR-0354](../../decisions/ADR-0354-invite-first-join-on-the-inviters-beacon-and-one-button-setup.md) decision 5: no push for a guest). Options: (a) the inviter's Beacon pushes and watches channels for
  guests, so the inviter could see which channels a guest follows; (b) message alerts only for guests, which tells the
  inviter nothing new about channels; (c) leave it, since finishing setup gives alerts. Needs an amendment to ADR-0354.
- Until then a browser guest is offered "turn on notifications" for a channel and it fails; it should say to finish setup
  first (S).
- iPhone without OM on the Home Screen gets no alerts: Apple gives Web Push only to Home Screen apps.
- Release notes should add: the Android app has one new permission (stay awake while it looks for channel posts), and its
  follower alerts show the channel's service the phone's address about every half hour.
- Not tried: channel alerts on a real phone, Beacon-to-Beacon page reads on live accounts, an account without R2, a whole
  sign-in with the storage permission granted (Cloudflare's screen was seen to let it be switched off). Removing a Beacon
  leaves its bucket and files in the person's account.

### Screen fixes from the operator's phone test (done, on main, not released)

Built: the Android page is kept clear of the status and navigation bars and Share opens the system sheet; invite links are
written out only if copying fails; profile and group photos are cropped by hand; waiting screen sizes swapped; "Let's
chat"; several Beacons as cards with "Delete all and start new" ([ADR-0454](../../decisions/ADR-0454-delete-every-beacon-and-start-new.md)); layout fixes from a phone-size sweep; a
livelier everyday voice and a small burst at good moments ([ADR-UIUX-0028](../ux-design/design-decisions/ADR-UIUX-0028-phone-test-fixes-fun-voice-and-the-burst.md)); iPhone and iPad set up
only in the Home Screen app, with the invitation carried by Copy and Paste ([ADR-UIUX-0029](../ux-design/design-decisions/ADR-UIUX-0029-iphone-needs-the-home-screen.md)).

Not tried, all of it only in emulators and test browsers:

- **On a real Android phone:** status bar clearance on Android 17, the share sheet, cropping by pinch, how the burst feels.
- **On a real iPhone (none was available):** the whole Home Screen walk, the paste permission prompt, Copy and Paste of an
  invitation or group link into the Home Screen app, detecting in-app browsers (Messenger and the like), and the share
  button wording against the current iOS.
- A live Cloudflare account with two Beacons for "Delete all and start new".

Left to do:

| What | Size | Note |
|---|---|---|
| Friendlier wording beyond the everyday screens | M | Only the most visible lines were reworded; warnings and settings text stay plain on purpose |
| Look at screens added by the channel photo and join-by-link work at phone size | S | They landed after the sweep |
| Group chat header: the call buttons and beta line still take much room | S | |
| "Already set up in Safari?" on iPhone is now only for accounts made before ADR-UIUX-0029 | S | Remove when no such account is left |

