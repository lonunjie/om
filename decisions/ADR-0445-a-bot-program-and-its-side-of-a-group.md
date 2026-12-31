# ADR-0445 — A bot program and its side of a group (ADR-0309 slice 3)

- **Status:** Accepted by operator delegation (Majal, 2026-12-29: "Bots can be started."). The choices below are by the
  agent, under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md)
  P-09 (ADR-0379) where they concern ease of use, and the operator may change them. Independent review belongs to the
  stability phase (ADR-0347).
- **Date:** 2026-12-29
- **Amended by:** [ADR-0463](ADR-0463-a-bot-whose-adder-left-waits-for-an-admin.md) (rule 6: the installation has to stand; without one a bot neither reads nor posts).
- **Class:** Core behaviour and a new program, engineering only (`scope-engines`, ADR-0268). Additive: no frozen wire
  object, registry or CDDL changes; no release carries it until jobs 2 to 4 of
  [`2026-12-29-bots-in-the-app.md`](../docs/reports/completed/2026-12-29-bots-in-the-app.md).
- **Builds on:** [`SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md`](../docs/architecture/ecosystem/SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md),
  [ADR-0309](ADR-0309-services-and-bridges-as-room-members.md), ADR-0303, ADR-0297, ADR-0189, ADR-0291 rule 2.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `crypto_1to1`,
  `identity_control_recovery`, `metadata_privacy`, `time_ordering_events` and `ux_accessibility_personalization` (the
  constitution by its digest), the two service documents and ADR-0258, 0262, 0274, 0291, 0299, 0303 and 0309; the
  summaries of `client_endpoint_distribution`, `discovery_first_contact` and `relay_reachability`. Not read: the other
  documents of `bots_agents_interop`.

ADR-0309 lets a service be a member that reads a group. It left open how its Welcome and frames reach it and when it may
post. This says how.

## Decision

1. **A bot is a service endpoint that is its own program.** Execution mode `remote_om`, its own device-style signing key,
   a 16-byte endpoint ID. It runs on a computer its owner chooses and holds no account and no person's data.
2. **What it offers to be added.** A KeyPackage for the group's crypto profile and a `GroupRouteRecord` signed with the
   endpoint key its control head lists. The admit takes the routes with the KeyPackages. The frozen link that carries an
   offer to a person is job 2.
3. **The Welcome travels as every Welcome does.** Once the admit is accepted, the admitting device seals the ordinary
   `welcome` frame to the bot's route: the Welcome, the head state it signs and the routes it holds for the people's
   devices. No account heads, because a bot keeps no contacts to check them against.
4. **Frames both ways.** Commits, messages, key and route updates go to the bot as to a member's device, while its route
   lasts. The bot says where it is to every device once it has joined, renews its route as a device does, and members keep
   its route under the key the head lists.
5. **Only its owner adds it, for now.** A head is checked against the controller accounts a device knows: its own, its
   contacts, and (new here) accounts it knows only from that group. A member who cannot check the head drops the admit,
   as ADR-0309 rule 3 says. Job 2 (ADR-0446) makes the person who adds a bot its controller in that group, so any bot can be added by the link its
   owner gives out.
6. **When a bot may post.** A member takes a bot's message only if all of this holds: the leaf is a current endpoint of
   that service and usable under the head; the group holds a live full-member installation of it that grants
   `message.send`; the event is a `message.create` authored by the `ServicePrincipal` itself; it holds words only (with
   at most what it replies to and the thread it is in), at most 4,096 bytes; no moderator's timeout or limit stops it; and no more than 30 in a
   minute. Anything else a bot sends is dropped. An installation that does not grant `message.send` leaves a bot that
   reads and cannot post.
7. **Always shown as a bot.** The stored message is marked automated, apart from the agent mark of a person's own agent
   (ADR-0421).
8. **No loops.** The bot program hears only people: messages of a service are not handed to it. It also holds itself to
   20 messages a minute in a group. So two bots cannot keep each other talking.
9. **No queue groups.** A group on a group queue (ADR-0420) refuses a bot, and a group with a bot cannot name a queue.
10. **What the bot takes on trust.** It joins the group the member who added it shows, hears a person's device only when
    that device's key attests its leaf and its account is in the group, and then accepts what MLS accepts. It does not
    check the group's governance itself.
11. **Disappearing messages.** A bot sets no `expiry` of its own: it does not follow the group's settings after it
    joins, so it cannot know the timer in force. Members bound what it writes by receipt plus the group's timer, as
    [`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) "Expiry" lets a receiver do. This departs from "senders
    set `expiry`" there, for bots only, until a bot reads group settings.
12. **The program.** `apps/bot` (Node 24): Core does the protocol, the program moves bytes through its owner's Beacon. It
    writes what it hears as JSON lines, reads answers the same way, and runs nothing it is sent.

## What others can learn

The members see the bot, labelled, and that it reads everything said (ADR-0309 rule 10). The bot's Beacon sees sealed
frames arriving for the bot's mailboxes, as for any device. Members' Beacons see deposits to them as usual. A bot's
owner can read the group through it, so adding a bot is adding its owner as a reader; the screens of job 2 must say so.

## Where did authority go?

To the people who already decide: a member with `room.manage_admission` and `room.install_service` adds and removes it,
moderators may time it out, and each member's device checks the posting rules itself. The bot holds no authority over the
group.

## Limits of this job

- A bot whose Commits fork from the group's (two changes at the same moment, ADR-0367) or meets an in-place profile move
  (ADR-0330) stops following and must be removed and added again.
- A large group's Welcome goes through a BlobStore (ADR-0317), which the program fetches; not tried at size.
- Newcomers are still refused while a bot is in the group (ADR-0309 rule 12); job 3.
- The bot revokes no old deposit grants; they end by themselves.
