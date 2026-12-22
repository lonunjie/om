# Checklist: Construction to Finishing (started 2026-12-22)

One page that says what is left before the first real release, and who has it. Update it in the same push as the work.
Rules: [`AGENTS.md`](../../AGENTS.md), [`ROADMAP.md`](../../ROADMAP.md). Base: `4f8807ba`, full check green on GitHub.

States: **done** (on main, tests green), **building**, **next**, **waiting for a person**.

## 1. Phone first
| Item | State | Note |
|---|---|---|
| Phone profiles in the browser tests | building | first phone slice, a session already at work |
| Press and hold for a message's actions, swipe to reply | building | same slice |
| Two tests that forced a desktop window | building | same slice |
| Phone chat screen and composer to the UX design (thumb reach, 44 px targets) | next | after that slice lands, same files |
| Firefox: group rooms page stays on "loading" | next | seen once in run 51055831786 |

## 2. Guests (ADR-0354)
| Item | State | Note |
|---|---|---|
| Owner's Guests list | done | `apps/web/src/join/GuestsList.tsx`, wired in Settings; the roadmap row was out of date |
| "Already using OM on another device?" | done | join screen, `RealApp.tsx` |
| Guest bar waits for the first reply | done | `replyAt` in `apps/web/src/join/guest.ts` |
| "Already set up in Safari?" rescue on the iPhone home screen | next | |
| Close a guest's key pools, descriptors and introduction inboxes after 30 days | next | mailboxes already close (R-266) |

## 3. Free-use ring
| Item | State | Note |
|---|---|---|
| Count stored data and rows written | next | amends ADR-0356 |

## 4. Android ([native apps note](2026-12-21-native-apps.md))
| Item | State | Note |
|---|---|---|
| Emulator run | next | |
| Wake adapter and the notification ask | next | ADR-0152 |
| Cloudflare sign-in returns to the app | next | |
| Save files from the app, share to OM | next | |
| Web app manifest gaps | next | |

## 5. Profile photo and release monitors
| Item | State | Note |
|---|---|---|
| Photo on the person's own devices and in backups | next | amends ADR-0357 |
| Two outside release monitors | waiting for a person | must be run by people other than the maintainer (ADR-0129 rule 12); the kit is in [`deploy/monitor`](../../deploy/monitor/README.md) |

## 6. What people expect from other apps
| Item | State | Note |
|---|---|---|
| Announcement-only groups | next | Core checks who may post; no setting to change it yet |
| Channels (Publications) | next | Core verifies a feed; writing, hosting and the release build are missing |
| Other gaps against [`MESSENGER_BASELINE_V1.md`](../architecture/events/MESSENGER_BASELINE_V1.md) | building | code check under way |

## 7. Release preparation
| Item | State | Note |
|---|---|---|
| Relay 0.5.0, then web 0.4.0, staged | next | after groups 1 to 6 |
| Screen-reader pass | next | |
| Signing and going live | waiting for a person | |
| Two real phones | waiting for a person | |
