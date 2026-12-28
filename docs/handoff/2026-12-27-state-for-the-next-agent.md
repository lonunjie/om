# State for the next agent, 2026-12-27

OM is in its construction phase ([`ROADMAP.md`](../../ROADMAP.md)). **Do not release or sign** unless the operator asks.
Start from [`AGENTS.md`](../../AGENTS.md); the long list of screen and flow items is the
[orchestrator checklist](2026-12-22-orchestrator-checklist.md).

## Released

Web 0.4.1 and Beacon (relay) 0.6.0, from `c4aa4728` ([public log](../../deploy/release-log/public-log.jsonl)).

## On main, not released

- Ask your other device to put a file back (`e0fef2a`).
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

A bug hunt over the items above (2026-12-27, by reading the code, not on real devices) found that one bug. It read
status and live location only briefly.

## Parity with other messengers (2026-12-27, compared from code, desktop and phone sizes)

Built in this pass, on main, unreleased: web addresses in messages, channel posts and notes open (https with a plain host
only); reading further up is no longer interrupted by new group messages, with a button back to the newest; group
message times show the day; files can be dragged onto the window (desktop); the tab title and installed app icon count
unread messages; chats and groups head each day and mark where the unread messages begin.

Still missing, most used first. None of these is built:

| Gap | Needs |
|---|---|
| Forward a photo, video or file (text only today) | Core work: fetch and seal again for the destination ([ADR-0315](../../decisions/ADR-0315-forward-a-message-text-alone-sent-on-tap.md) left it for later; baseline "Forwarding" allows it) |
| "Delete for me", and deleting a whole chat | Core local delete (the design makes it local state); search and backups must follow |
| Bold, italic and lists while writing | Core sending RichTextV1 (receiving already renders it) |
| Select several messages to forward or delete | UI, after the two rows above it |
| Scheduled send in groups | a safe retry ([ADR-0368](../../decisions/ADR-0368-group-files.md)) |
| Communities | a way to send a community to its members (no frozen wire object carries it), Core writing and signing it in release builds (it only checks it today), joining, and screens. Engineering module only ([ADR-0365](../../decisions/ADR-0365-channels-a-publication-with-its-own-account-on-the-owners-beacon.md) rule 11) |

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

Browsers cannot be downloaded in the cloud workspace, so browser runs and screenshots come from GitHub only. The result
folders of a failed run cannot be downloaded there either (GitHub's artifact storage host is not on the network's allow
list), so reading a recording needs a computer or that host allowed. Local Node
22 fails a few unit tests that pass on Node 24. A full Core build fills the disk unless `CARGO_INCREMENTAL=0` and
`CARGO_PROFILE_DEV_DEBUG=0`.

## Open

| Item | Waits on |
|---|---|
| Getting back files other people sent you, on a second device | the operator's yes to an option in [the design note](../reports/2026-12-27-files-others-sent-on-a-second-device.md); it needs a new read capability, and a frozen object has no field for it ([ADR-0407](../../decisions/ADR-0407-a-file-asked-for-again-from-your-own-device.md)) |
| Calls with more than 4 people: the trial on a real free account without a card | the operator ([ADR-0381](../../decisions/ADR-0381-setup-turns-on-help-for-calls.md), "Turning it on") |
| WebKit delivery flakes above | a failed run's recording, read from a computer that can download it |
| Two-phone and two-device LAN tests, calls on real phones | the operator's devices |

## Communities: where to start

The operator said "Build everything" (2026-12-28). It was not started, because it is several times the size of topics and
a half-built one should not reach main. Read [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md)
first: a community is a Space, its groups stay independent, and being in the community puts nobody into a group.

Suggested shape, not yet agreed with the operator: as in WhatsApp, one announcements group plus linked groups, with the
signed Space state carried inside the announcements group and each linked group recording that it accepts the link. Both
records are new frozen wire, so write the ADR and the CDDL first. Existing parts: `space_control.rs`,
`space_binding.rs`, `community_directory.rs` in Core, `crates/om-wasm/src/communities.rs`, and the preview screens in
`packages/om-ui/src/communities/`.

## Next steps

1. Look at the latest `browser-tests` and `verify` runs on main.
2. The open rows of the checklist that need no decision and no real phone need a browser (typed text lost on the
   iPhone-size screen) or are cosmetic (accessible names an automated check flags).
