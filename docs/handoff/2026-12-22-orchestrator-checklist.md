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
| Photos, files, voice notes, forwarding and link previews in groups | next | groups accept only a sticker or a pack file today; the baseline lists files as core |
| Group controls level with other messengers: rights of each admin, more than one owner, pause a person, slow mode, block, invite links, topics, recent changes | building | the most used first, the rest one tap deeper; must be in the first release, because a client that does not know an operation stops following the group |
| Groups larger than 32 people | building | a product number, not a protocol limit; measured first, with the group controls |
| Channels (Publications) | done | create, post, edit, take back, share, follow, delete; keys in the backup ([ADR-0365](../../decisions/ADR-0365-channels-a-publication-with-its-own-account-on-the-owners-beacon.md)); not yet tried on a real phone |
| Copy text, photo viewer | done | the viewer is in one-to-one chats; groups get it with photos |
| Not planned before the first release: presence, chat folders, starred messages, notes to self | open | optional in [`MESSENGER_BASELINE_V1.md`](../architecture/events/MESSENGER_BASELINE_V1.md) or not in it |
| Read receipts | open | optional in the baseline; would start off |

## 7. Release preparation
| Item | State | Note |
|---|---|---|
| Relay 0.5.0, then web 0.4.0, staged | next | after groups 1 to 6 |
| Screen-reader pass | next | |
| Size limit of the groups module | next | over the ADR-0187 limit by about 2% since before channels; settle it with the release check |
| Signing and going live | waiting for a person | |
| Two real phones | waiting for a person | |
