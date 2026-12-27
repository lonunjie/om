# Checklist: Construction to Finishing (started 2026-12-22)

One page that says what is left before the first real release, and who has it. Update it in the same push as the work.
Rules: [`AGENTS.md`](../../AGENTS.md), [`ROADMAP.md`](../../ROADMAP.md). Base: `4f8807ba`, full check green on GitHub.

States: **done** (on main, tests green), **building**, **next**, **waiting for a person**.

## 1. Phone first
| Item | State | Note |
|---|---|---|
| Phone profiles in the browser tests | done | five screens, green on 0e2008b9 |
| Press and hold for a message's actions, swipe to reply | done | ADR-UIUX-0021 |
| Two tests that forced a desktop window | done | |
| Phone chat screen and composer to the UX design (thumb reach, 44 px targets) | done | one-row composer behind a plus, ADR-UIUX-0021 amendment; not yet tried on a real phone |
| Firefox: a page never finishes loading in a new context | done | the test driver, as far as known: Firefox only, also on pages without OM's Core; 45 s limit, two retries, results kept when a run fails |
| Setting up a delivery service is sometimes refused (401 on `/v1/intro/drain`) | done | OM asked for replies before the invite was published |
| An invite link pasted into a tab where OM is open was lost | done | found while building channels |

## 2. Guests (ADR-0354)
| Item | State | Note |
|---|---|---|
| Owner's Guests list | done | `apps/web/src/join/GuestsList.tsx`, wired in Settings; the roadmap row was out of date |
| "Already using OM on another device?" | done | join screen, `RealApp.tsx` |
| Guest bar waits for the first reply | done | `replyAt` in `apps/web/src/join/guest.ts` |
| "Already set up in Safari?" rescue on the iPhone home screen | waiting for a person | needs a ruling: ADR-UIUX-0020 decision 4 leaves the choice to the operator |
| Close a guest's key pools, descriptors and introduction inboxes after 30 days | done | mailboxes already close (R-266) |

## 3. Free-use ring
| Item | State | Note |
|---|---|---|
| Count stored data and rows written | done | amends ADR-0356 |

## 4. Android ([native apps note](2026-12-21-native-apps.md))
| Item | State | Note |
|---|---|---|
| Emulator run | done | passes on GitHub: opens, goes back, picks files |
| Wake adapter and the notification ask | done | ADR-0152; needs a real phone; after a restart, alerts wait until OM is opened |
| Cloudflare sign-in returns to the app | done | needs a real phone |
| Save files from the app, share to OM | done | needs a real phone |
| Web app manifest gaps | done | |

## 5. Profile photo and release monitors
| Item | State | Note |
|---|---|---|
| Photo on the person's own devices and in backups | done | ADR-0357 amendment; a backup gives the photo back only to its own account |
| Two outside release monitors | waiting for a person | must be run by people other than the maintainer (ADR-0129 rule 12); the kit is in [`deploy/monitor`](../../deploy/monitor/README.md) |

## 6. What people expect from other apps
| Item | State | Note |
|---|---|---|
| Announcement-only groups, make admin, rename a group, admin removal, pins | done | [ADR-0366](../../decisions/ADR-0366-what-people-expect-of-groups.md) |
| Two people changing a group at the same moment can split it for good | done | repaired by ADR-0367; its limits are listed there |
| The creator of a group can leave it | done | hands the group over first, ADR-0367 |
| Photos, files, voice notes, forwarding and link previews in groups | done | [ADR-0368](../../decisions/ADR-0368-group-files.md); scheduled send in groups is left out (no safe retry); not yet tried on a real phone |
| Group controls: rights and title of each admin, more than one owner, what members may do, approval of new people, remove a person's recent messages, recent changes | done | [ADR-0369](../../decisions/ADR-0369-group-controls-people-expect.md) |
| Group controls that needed new messages: pause, block, limits for one person, slow mode, group links | done | group links reviewed separately and repaired ([ADR-0373](../../decisions/ADR-0373-group-links.md), known limits listed there) |
| An invitation by an ordinary member never completed | done | signed proof for the admin's device (ADR-0372) |
| The screen says "Waiting to join" until the group is really there | done | the card can be removed and ends by itself after 14 days |
| A change to a group could be missed until the next one | done | the screen read before it listened |
| Groups larger than 32 people | done | 512 devices with larger groups on (256 off), by measurement on a desktop, not on a phone ([ADR-0369](../../decisions/ADR-0369-group-controls-people-expect.md) amendment) |
| Channels (Publications) | done | create, post, edit, take back, share, follow, delete; keys in the backup ([ADR-0365](../../decisions/ADR-0365-channels-a-publication-with-its-own-account-on-the-owners-beacon.md)); not yet tried on a real phone |
| Copy text, photo viewer | done | the viewer is in one-to-one chats; groups get it with photos |
| `@everyone` in a group, sent as text | done | [ADR-0396](../../decisions/ADR-0396-everyone-in-a-group.md): any member up to 32, admins above |
| Notes to self | done | [ADR-0397](../../decisions/ADR-0397-notes-to-self-on-this-device.md): text, this device only; no sync or backup |
| Presence (online, last seen) | done | [ADR-0403](../../decisions/ADR-0403-online-and-last-seen.md): off and mutual, answered by each person's own Beacon; decided by the coordinator under the operator's delegation, open to veto; not yet tried on a real phone |
| Sound for new messages | done | [ADR-0398](../../decisions/ADR-0398-a-sound-for-new-messages.md); not yet heard on a real phone |
| GIFs | done | own files and paste (chats and groups), play on a press, no search ([ADR-0399](../../decisions/ADR-0399-sending-gifs.md)) |
| Starred messages and chat folders, on this device | done | [ADR-0385](../../decisions/ADR-0385-starred-messages-on-this-device.md), [ADR-0386](../../decisions/ADR-0386-folders-for-chats-on-this-device.md) |
| View once | done | one-to-one chats and groups; an older app shows nothing ([ADR-0400](../../decisions/ADR-0400-view-once.md), [ADR-0404](../../decisions/ADR-0404-view-once-in-groups.md)); not yet tried on a real phone |
| Sharing a contact | done | signed contact card, off by default; no "Introduced by", one-to-one chats only ([ADR-0401](../../decisions/ADR-0401-sharing-a-contact.md)); not yet tried on a real phone |
| Video messages | done | [ADR-0402](../../decisions/ADR-0402-video-messages.md); recording and playback not yet tried on a real phone |
| Read receipts | done | off by default and mutual ([ADR-0388](../../decisions/ADR-0388-read-receipts-off-and-mutual.md)); not yet tried on a real phone |
| Status (short updates that expire) and live location | waiting for a person | the design puts both after V1; sharing a location once is built ([question](../reports/2026-12-27-status-and-live-location.md)) |
| "Share your location" in the Android app | done | the host had location switched off; fixed, not yet tried on a phone |

| Typed text lost on the iPhone-size browser (a group box after a reload; once the name in New group) | open | five loss paths and the New group remount are fixed (the last five go out in web 0.4.1), though neither failure is proven to be one of them; 960 later repeats of the New group test lost nothing; failed tests record every screen |
| Android check on a real phone | done in part | 2026-12-24, debug build of `b75f1175`: installs, first screen, Back and the file picker work; sign-in, alerts, saving files and sharing to OM need an account and a person |
| Sign-in started in the Android app ends in the browser | waiting for a person | the app's links are not verified until the site publishes `/.well-known/assetlinks.json` naming the release signing key ([template](../../apps/android/assetlinks.template.json)); until then web 0.4.0 shows an "Open the OM app" button, not yet tried on a phone |
| The setup button says "Continue with Google or Apple" but opens a Cloudflare sign-in | done | "Continue to Cloudflare" and "What is a Beacon?" ([ADR-0376](../../decisions/ADR-0376-setup-names-cloudflare-and-explains-the-beacon.md)); goes out in web 0.4.1 |
| iPhone check on a real phone | waiting for a person | no iPhone was connected |
| Recovery record: the optional `anchor_segment` of ADR-0225 | waiting for a person | not built: [ADR-0230](../../decisions/ADR-0230-second-written-code-anchored-record-evidence-and-restricted-restore.md) gates it on a specialist sign-off (the two-codec vectors are written; [notes and open questions](../../verification/vectors/recovery-extension-v5.NOTES.md)); the first release fails closed without it ([ADR-0225](../../decisions/ADR-0225-owner-recovery-checkpoint-evidence-lineage-floors-and-relationship-key-custody.md) amendment) |
| Linking a device after a recovery that a surviving device also approved | done | [ADR-0374](../../decisions/ADR-0374-linking-a-device-after-a-recovery.md) |
| Linking a device after a recovery with the safety code alone | waiting for a person | refused with a plain message, nothing changes; needs a ruling: the new device waits the full delay, or it counts as a first contact (recommended, after a security review), or it stays refused ([ADR-0374](../../decisions/ADR-0374-linking-a-device-after-a-recovery.md) section 4) |
| Someone who never met a recovered person cannot follow a group with them until the two are contacts | open | known limit: [ADR-0229](../../decisions/ADR-0229-room-account-evidence-scope-queue-retirement-preference-causal-evidence-and-reaction-compaction.md) rules out a carrier; [ADR-0374](../../decisions/ADR-0374-linking-a-device-after-a-recovery.md) says what happens |
| A Core test failed by chance | done | it searched encrypted bytes for a three-letter name |
| Someone new who opens a group link does the normal setup, which names Cloudflare | waiting for a person | works today (set up, then ask to join), and the setup page now says so. Skipping setup would need a guest pass many may use: anyone holding a forwarded link could take up the maker's guest places, against ADR-0354's single-use pass, so it is not built without the operator's ruling |
| Group calls with more than 4 devices | waiting for a person | built (ADR-0304, ADR-0305, ADR-0381); setup turns it on once OM's Cloudflare OAuth client lists the Realtime scope and `VITE_OM_CF_OAUTH_CALLS_SCOPES` holds its id (ADR-0381, "What the project has to do"). Not yet tried on a real Cloudflare account, nor end to end in the app |

## 6a. Phone-size pass over every screen (2026-12-27)

Walked in Chromium at phone size, light and dark, with a large-text and a 360 or 320 wide pass: first run, joining,
chats, composer, message actions, groups, channels, one-to-one calls, Settings and recovery. Not walked: group calls,
a real iPhone or Android phone, a screen reader.

| Item | State | Note |
|---|---|---|
| Long names and large text in chat and group headers, and a message box squeezed to one letter a line | done | |
| Calls: device pickers pushed Mute and End call off the screen | done | they fold under "Sound and camera" |
| First invite screen and Beacon page: long or repeated explanations; long hints under mute, pin, archive | done | |
| Accessible names that did not match their words, small drop-downs, duplicate name on a shared contact | done | |
| A choice card's and a quote's accessible name carries less than all their text | open | the label shown first is in the name; an automated check still flags them |
| A caller's microphone and camera looked off after a video call connected, and the answering side did not show their picture | done | the caller never said what it was sending; it does now, checked in the call browser test with fake devices; not yet tried on real phones |
| A photo, file or voice message showed as blank on a linked device or after a restore, and as "No messages yet" in the chat list | done | history still carries words only ([ADR-0184](../../decisions/ADR-0184-chat-history-backup-file.md)); the message now says the file is not on this device |
| New message kinds between two people and on a second device, across reload and time away | done | `apps/web/e2e/new-kinds-journey.spec.ts`, Chromium only: view once, GIF, video message, words written offline; contact card, `@everyone` and last seen are not in it |
| Very long names in a header at large text | open | cut after two lines with an ellipsis, which can fall in the middle of a word; a word wider than the line has to break; left as is |
| The forward panel stays open on Escape when there is no other chat to forward to | done | the list takes focus and closes on Escape in every case (2026-12-27) |
| Keyboard focus was lost when the same-Wi-Fi switch or a group's timer or slow-mode list was changed | done | they stay enabled while the change is saved; found in a retried Firefox browser test (2026-12-27) |
| Operator's UI notes of 2026-12-27 (names, errors, HEIC, Android step, settings, invite sheet, wording, motion) | done | [`ADR-UIUX-0022`](../ux-design/design-decisions/ADR-UIUX-0022-android-home-screen-step.md), [`ADR-UIUX-0023`](../ux-design/design-decisions/ADR-UIUX-0023-profile-at-top-and-quieter-settings.md), [`ADR-0406`](../../decisions/ADR-0406-pictures-heic-and-smaller-photos.md); HEIC decoding and the feel of the motion not tried on a real phone |
| The Beacon settings pages say both "Beacon" and "delivery service" | done | "Beacon", the operator's word of 2026-12-21, on the settings and setup pages (2026-12-27) |

## 7. Release preparation
| Item | State | Note |
|---|---|---|
| Relay 0.5.0, then web 0.4.0, staged | waiting for a person | versions and [release notes](../releases/om-web-0.4.0.md) are on main; signing and staging is one command on the vault machine |
| Screen-reader pass | done | focus, names and announcements, first run and channels included; only a person with VoiceOver or TalkBack can confirm what is spoken |
| A tap lost when the screen moved under it (chat list reordering, a sheet resizing) | done | the list and the sheet header hold still while pressed; a held invitation and a three-person group repeated on the iPhone-size browser |
| Recovery and linking changes reviewed, findings fixed | done | [review record](../../verification/reviews/2026-12-24-claude-opus-5-6-recovery-linking-review.md); not a specialist review, and the fixes to its findings were not reviewed again |
| Size limit of the groups module | done | built for size, inside the unchanged ADR-0187 limit; no phone speed measurement |
| Signing and going live | waiting for a person | |
| Two real phones | waiting for a person | |
