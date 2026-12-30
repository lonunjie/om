# Services and bots: what putting them in the app needs (2026-12-29)

**Ask:** "bots now" (operator, 2026-12-29), for the row "Services and bots: they work in test builds only. Put them in the
app now".

**Finding:** that row is wrong. Services and bots do not work end to end in any build. Moving the existing code into the
release modules would add a screen that stays empty, the same case that moved plugins and bridges after the first release
([ADR-0345](../../../decisions/ADR-0345-plugins-and-bridges-after-the-first-real-release.md)). Nothing was packaged.

## Design sources read

Read: [`SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md`](../../architecture/ecosystem/SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md),
[`SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY.md`](../../architecture/ecosystem/SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY.md),
ADR-0095, 0258, 0262, 0268, 0269, 0271, 0272, 0274, 0291, 0297, 0299, 0303, 0309, 0340, 0345 and 0347, and ADR-0427 in part.
Not read: the other documents of `bots_agents_interop` and the crypto, identity, group and privacy domains. Each job below
reads its own before it builds.

## What exists (engineering builds only)

- Core: a service's signed control records, installations, the permission broker, taint and egress, automation limits,
  selected-context invocation, offers in a Room, and admitting or removing a service as a Room member that can read
  (ADR-0309 slice 1). Control records and installations travel in the Room (ADR-0303).
- Web: a Connected services screen and its host adapter. The engineering app does not show the screen (it composes
  plugins, import and export, and same Wi-Fi); only the sample-data gallery does.

## What is missing before a person can use a bot

| Missing | Where it stands |
|---|---|
| A way to add a bot | Nothing in any app makes an offer. The design names a signed service card, QR or link; no encoding is frozen |
| A bot program that can connect | None. A bot's key package handoff and the routes for its messages are not built (ADR-0309 slice 3), and the design does not say how they travel |
| A bot that answers | Messages from a bot are dropped until slice 3 defines when it may post |
| Asking a bot in a 1:1 chat | Sends nothing. Needs its own design (ADR-0274 item 4) |
| Safe removal and newcomers | Removing a revoked bot without an admin (slice 2), and joining a group that holds a bot (slice 5) |

## The jobs, in order

1. A bot program and its side of a group: key package, routes, posting rules (ADR-0309 slice 3). Starts with an ADR for
   what the design leaves open.
2. A bot link, its frozen encoding with vectors, and adding a bot from a group page (ADR-0309 slice 4).
3. Removing a revoked bot without an admin, and newcomers (slices 2 and 5).
4. Both release modules carry it, with the model vectors and injection corpus replayed (ADR-0347 keeps that before the
   first release).

## What a person can do today

On main and not released: **Agent access** ([ADR-0427](../../../decisions/ADR-0427-building-the-agent-connection.md)). A
person's own script or AI app on their computer reads the chats they choose, one to one or group, and replies, marked
"AI agent" when it sends on its own. It runs only while OM is open and unlocked in a browser on that computer. It is not
a bot that other people add.

## Open choice

Build the four jobs now, or leave services and bots out of the app until after the first release, like plugins and bridges.

## Applied (2026-12-30)

All four jobs are built: ADR-0445 (bot program), ADR-0446 (bot link), ADR-0447 (withdrawn keys, newcomers) and ADR-0448
(both release modules carry bots in groups; bridges stay engineering only). No release was made. What stands above this
section is the finding as it was on 2026-12-29.

Still not there: a bot in a one-to-one chat or a one-off "ask a bot"; a published bot program (it is built from this
repository, needs Node 24 and its own Beacon); a screen to withdraw a bot's keys. A group made by an older build cannot
add a bot. A newcomer does not hear a bot post if the person who added it has left, and shared history omits bot
messages. Not tried on real devices or a live Beacon.
