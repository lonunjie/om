# State for the next agent, 2026-12-27

OM is in its construction phase ([`ROADMAP.md`](../../ROADMAP.md)). **Do not release or sign** unless the operator asks.
Start from [`AGENTS.md`](../../AGENTS.md); the long list of screen and flow items is the
[orchestrator checklist](2026-12-22-orchestrator-checklist.md).

## Stopped at the weekly limit (2026-12-28, about 7:20 PM Manila): the bug hunt

Four helpers hunted everyday-use bugs and pushed their fixes (see the changelog and the log). They did not report back,
so anything they found and had not fixed is not recorded.

- The two tested fixes that waited on a branch (Reply puts the cursor in the box; a chat first met with words you never
  answered is unread) are now on main, with the design read.
- The `Design-Read` lines on `ceb1fb7b` and `27c03b86` carry over what the stopped helper recorded for that work; they were
  not read again when the commits were made.

Browser run on `339bae0e` (after those fixes): 19 of 20 groups passed. Phone-size Chromium failed once on
`invite-link` ("someone already set up opens a link"): the second tab never showed "Accept this invite?". The same test
passed on the other four screens. Inferred, not shown: the first tab still counted as busy, so the second one waited
([one window at a time](../../apps/web/src/core/windowTurn.ts)). Look there first if it fails again.

## Released

Web 0.4.1 and Beacon (relay) 0.6.0, from `c4aa4728` ([public log](../../deploy/release-log/public-log.jsonl)).

## omchat.app (2026-12-28; the release is the operator's local agent's job)

- Main now points the app at omchat.app and carries web version 0.4.2 ([ADR-0417](../../decisions/ADR-0417-the-web-app-moves-to-omchat-app.md),
  merged in `565f2a5`). No `om-web-0.4.2` tag or public log entry existed when this was written. Do not redo the move or
  the release.
- **Android:** the package is `app.omchat` and `WEB_HOST` is omchat.app. Nothing has been uploaded to Google Play; upload
  only when the operator says so ([`ANDROID_PLAY.md`](../../deploy/ANDROID_PLAY.md)).

## On main, not released

- Ask your other device to put a file back (`e0fef2a`).
- The same for files other people sent you ([ADR-0416](../../decisions/ADR-0416-a-received-file-asked-for-from-your-own-device.md)):
  a device that opened the file puts the same sealed bytes on your own Beacon. Tried in tests only, not on real devices.
  Not covered: a file no device of yours opened, and a Beacon you are only a guest on.
- Your own devices no longer ring each other (`466e75b`, ADR-0408).
- A chat read on one of your devices is read on the others (`825a8be`).
- Keyboard focus stays after a switch, a list or Forward (`65dc6e5`).
- Beacon settings and setup pages say "Beacon" (`f1faae3`); invitee screens still never do.
- A group message that arrives after the Room moved on is read (`bad8ec7`, ADR-0121 rule 4).
- A message a device failed to take is asked for again at once, not after the five minute safety drain (`27ba75a`).
- The stored group data is packed: 13 MB to 1.5 MB at 256 devices ([measured](../reports/2026-12-27-group-store-size.md)).
  **One way:** 0.4.1 cannot read it, so a release that carries it should not be rolled back past it.
- "Update" on the Beacon alert opens the sign-in with one press, and pages opened from an alert start at the top (ADR-0359,
  amendment of 2026-12-28).
- Setup and "Update your Beacon" also turn on help for calls: the sign-in asks for `realtime.write`, optional
  ([ADR-0381](../../decisions/ADR-0381-setup-turns-on-help-for-calls.md)). Not tried on a real account.
- Group topics for everyone ([ADR-0412](../../decisions/ADR-0412-group-topics-in-every-build.md)): make, rename,
  resolve, archive, write into one, move a message. 0.4.1 shows no topics and does not show messages sent into one, so a
  release note must say that everyone in a group needs the update before using topics. Not built: follow or mute a topic,
  per-topic moderators.
- A scheduled message going out no longer marks a chat read on the device that sends it (ADR-0408; another of the
  account's devices still counts it, since it cannot tell it apart).
- Forward a photo, video or file ([ADR-0410](../../decisions/ADR-0410-forwarding-files.md)).
- Delete for me, and clear a chat ([ADR-0411](../../decisions/ADR-0411-delete-for-me.md)).
- Bold, italic and strikethrough typed as `*bold*`, `_italic_`, `~struck~`
  ([ADR-0413](../../decisions/ADR-0413-bold-and-italic-as-typed.md)). 0.4.1 reads them as formatting too.
- Pick up to 30 messages to forward or delete for me.
- A community list: a "Communities" row above the chats, shown only when the person has one, opens `/communities` with
  each community's groups. A group they are in opens; the others can be asked to join. Changing a community stays on a
  group's Community page. Also in the Omnibar. Not tried on a real phone.
- Operator, 2026-12-28: the site title is "OM: the chat app that’s truly yours" (no "Oh Messenger" where it describes the
  app); the first screen's line rotates six (`landingCopy.taglines`, "Say hi to the people you love" first); more and
  playful waiting lines; two bubbles saying hi under the waiting mark. Seen in tests only, not on a screen yet. The Play listing
  draft ([`deploy/play-listing/listing.md`](../../deploy/play-listing/listing.md)) has the new line as its short description and
  "OM" as its name, since Play names stop at 30 characters.
- Scheduled send in groups ([ADR-0414](../../decisions/ADR-0414-scheduled-send-in-groups.md)): plain words to the whole
  group, not inside a topic.
- A scheduled message keeps the group topic it was written in, the message it answers and the people it names
  ([ADR-0418](../../decisions/ADR-0418-a-scheduled-message-keeps-its-topic-and-mentions.md)). No files yet.
- Operator's screen feedback of 2026-12-28
  ([ADR-UIUX-0024](../ux-design/design-decisions/ADR-UIUX-0024-second-screens-qr-card-and-motion.md)): each Settings
  "More" fold is a named row that opens its own screen; "My QR code" is its own screen with an OM card that can be saved
  or shared (doing either turns off adding without asking); screens slide in and back; an opened fold scrolls into view;
  many strings are shorter, including the too-big-call message. Not tried on a real phone.

A bug hunt over the items above (2026-12-27, by reading the code, not on real devices) found that one bug. It read
status and live location only briefly.
- Drafts, mute, archive, pins, stars, folders and the look follow you to your other devices
  ([ADR-0429](../../decisions/ADR-0429-drafts-mute-archive-folders-follow-your-devices.md)). Core tests on two linked
  devices; the browser check is in `device-link`. What was set before this build follows only once it is changed again.
  A draft's reply target and files stay on their device. A release note should say drafts follow only at Recommended.

## Parity with other messengers (2026-12-27, compared from code, desktop and phone sizes)

Built in this pass, on main, unreleased: web addresses in messages, channel posts and notes open (https with a plain host
only); reading further up is no longer interrupted by new group messages, with a button back to the newest; group
message times show the day; files can be dragged onto the window (desktop); the tab title and installed app icon count
unread messages; chats and groups head each day and mark where the unread messages begin.

Built on 2026-12-28, after that comparison: forwarding files, delete for me and clear chat, bold, italic and
strikethrough, picking several messages, and scheduled send in groups.

Still missing, most used first. None of these is built:

| Gap | Needs |
|---|---|
| Communities | a first version and its list are built ([ADR-0415](../../decisions/ADR-0415-communities-first-version.md)); see "Communities" below for what is missing |

Typing hints in groups are not a gap: the design leaves them out ([ADR-0204](../../decisions/ADR-0204-typing-indicators.md)).

## Tests

Desktop Chrome, Firefox and WebKit, and the phone sizes of Chrome and WebKit, run on GitHub
([`browser-tests.yml`](../../.github/workflows/browser-tests.yml)). Flaky on `825a8be` to `f1faae3`, passing on retry or
in another run: WebKit group and starred messages that do not arrive in time (`groups-live-rooms`,
`groups-live-moderation`, `starred`), Firefox `page.goto` timeouts (driver), one Chromium screenshot protocol error.
The late-epoch loss fixed in `bad8ec7`, or the stall fixed in `27ba75a`, could be behind some of the WebKit ones; this is
inferred, not shown. On `43e943c` the iPhone-size WebKit run also lost a delivery in `existing-om` (both tries, then passed on a
rerun of the shard) and was flaky in `delete-profile` (a channel post).

The parity pass is green on `18d5b28` (web checks, desktop and phone browsers). Seen once on the way and gone on the
next run: desktop Chromium did not find a message by search after a reload (`attachments`), and WebKit lost a typed
draft across a reload (`invite-link`, passed on retry).

**2026-12-28.** `verify` and `browser-tests` (all 20 groups) both passed on `2b6361b`. Seen since, each passing in another
run or on retry:

- `peer-recovery-live`, desktop and phone Chromium, from `cc904bb` on: Bob was still in Settings when the test looked for
  his chat (seen on a phone-size screen). The test now waits to have left Settings. Check the next run; if it fails again,
  its log has the screens.
- iPhone-size WebKit group messages (`groups-live-rooms`, `groups-live`, `groups-chat-context`). Once, the words stayed in
  the box with Send enabled and nothing went to the Beacon, which points to a lost press or a silent refusal, not a slow
  delivery (inferred). A failed group test now prints its trail, with clicks and submits, into the log.
- One screenshot timeout on phone-size Chromium (`bridges`, "waiting for fonts to load"), one browser that closed under
  the test there (`calls`, the disallowed offer), and Firefox `page.goto` timeouts.
- The web part of `verify` failed twice reading a Core module while a release-build test rewrote it (`core.test.ts`,
  `lan-direct.test.ts`). `web:check` now runs the build tests after the others.

**Lost taps on phones, found and fixed (2026-12-28).** Running the iPhone-size group tests four times over with the tap
recorder on showed the press on Send landing on the composer form: an opened chat slides in from past the edge and nothing
clipped it, so the page was briefly wider than the screen and shifted under the tap. `.om-shell__panes` now clips on a
phone; the same repeat run then passed on all four parts. It likely explains the WebKit "message never sent", post and
group-creation flakes above (inferred). The recorder had never run on WebKit before: a blank frame has no
`navigator.credentials`, and the throw stopped the later init script. To hunt a flake again, repeat one project with
`--repeat-each=4 --retries=0` on a branch of your own.

A run of every browser test three times over (2026-12-28, after that fix) showed no new flake. What failed: `guest-journey`
repeated (the test Beacon runs out of guest places, so it only fails when repeated) and Firefox `page.goto` timeouts.
GitHub shut down two of its own machines part way (`webkit 1/4`, `phone-webkit 4/4`); what had run there passed apart
from `guest-journey`.

Bug hunting by reading the chat screens (2026-12-28) fixed: a cancelled or edited scheduled message, Cancel while forwarding, files
left in the box after switching chats, a too-long scheduled message with no reason shown, and an edit that lost the new
wording when it had to wait on the person. The changelog has each.

Browsers cannot be downloaded in the cloud workspace, so browser runs and screenshots come from GitHub only. The result
folders of a failed run cannot be downloaded there either (GitHub's artifact storage host is not on the network's allow
list), so reading a recording needs a computer or that host allowed. Local Node
22 fails a few unit tests that pass on Node 24. A full Core build fills the disk unless `CARGO_INCREMENTAL=0` and
`CARGO_PROFILE_DEV_DEBUG=0`.

## Open

| Item | Waits on |
|---|---|
| Calls with more than 4 people: the trial on a real free account without a card (not tried) | the operator ([ADR-0381](../../decisions/ADR-0381-setup-turns-on-help-for-calls.md), "Turning it on") |
| Communities: joining needs no approval from the maker yet | the operator's choice ([ADR-0415](../../decisions/ADR-0415-communities-first-version.md)) |
| A storage pool the person chooses (their devices, Google Drive, S3 or R2, a NAS, a limit per store, safe defaults, large videos, pruning). Today a file is at most 4 MiB through the Beacon and 16 MiB in all; StoragePool is designed only | a design step and the operator's yes; [notes to revisit](../research/STORAGE_POOL_NOTES_20261228.md) |
| Two-phone and two-device LAN tests, calls on real phones | the operator's devices |

## Communities: a first version is built (ADR-0415, not released)

An admin makes a community from a group (More controls, Community) and adds other groups they run. Someone in one of
those groups presses "Join community"; only members receive the list of groups, and ask to join one by its link
([ADR-0415](../../decisions/ADR-0415-communities-first-version.md), with its choices and departures). The join is
answered by the maker's device, so it waits until that device is online. The maker can rename the community, and remove
a member or add them back ([ADR-0424](../../decisions/ADR-0424-the-maker-of-a-community-can-remove-a-member.md)). Any
release note must say older builds show no community. Still missing, and why is in ADR-0424: approval by the maker
(the operator's choice), more than one community admin (needs a design decision on two admins changing it at once),
members in none of its groups, and communities inside communities.
Wire vectors for event kind 22 and object 75 are in
[`group-transport-vectors.json.gz`](../../verification/vectors/group-transport-vectors.json.gz) (added 2026-12-28).

## Reply threads in groups are built (ADR-0426, not released)

"Reply in thread" on a group message opens a thread view; replies stay out of the group's timeline
([ADR-0426](../../decisions/ADR-0426-reply-threads-in-groups.md), with its choices). Any release note must say everyone in
a group needs the update before using threads. Not built: following or muting a thread, a list of threads, scheduling
into a thread, polls and stickers in a thread. Tried in unit and browser tests, not on real phones.

## Next steps

1. 2026-12-28, about 9 PM Manila: `verify` (run 52294797291, on `656197b`) and all 20 `browser-tests` groups, phone
   sizes included (run 52294792811, the same tree), passed. Screen wording commits landed after that; check the newest
   runs before relying on them.
2. The open rows of the checklist that need no decision and no real phone need a browser (typed text lost on the
   iPhone-size screen) or are cosmetic (accessible names an automated check flags).
3. A desktop WebKit run failed once on `navigation.spec.ts` (the chat opened by its address in a second tab showed no
   writing box) and passed on the next run; treat it as flaky unless it returns.

## Open-items work (2026-12-28, evening)

Done, on main, not released, tried in tests only: a scheduled message keeps its group topic, the people it names and the
message it answers ([ADR-0418](../../decisions/ADR-0418-a-scheduled-message-keeps-its-topic-and-mentions.md)); the maker
of a community can rename it (ADR-0415 point 8). Built later the same night: lists while writing (ADR-0150, `lists.rs`),
files in a scheduled message ([ADR-0423](../../decisions/ADR-0423-a-scheduled-message-can-hold-files.md)) and removing a
community member (ADR-0424). Not tried on real phones.

## Screen wording (2026-12-28, evening)

Done: the screen copy in `apps/web/src/copy/en.ts` is shorter across the app, errors, plugins, services and
communities included. Left as they were: the landing page's "why" and "names" text (the project's own voice).
`en.ts` needs `ux_accessibility_personalization` read in full (the gate does
not treat it as a copy file), which the late records in [`machine/architecture_map.json`](../../machine/architecture_map.json) cover for these commits.


## Message formatting (2026-12-28, night)

Done, on main, not released: underline, spoiler, inline code, quotes and code blocks typed with markers
([ADR-0430](../../decisions/ADR-0430-underline-spoiler-code-and-quotes-as-typed.md)). Any release note must say version
0.4.2 and earlier show hidden words openly. Tried in unit and browser tests, not on real phones.
