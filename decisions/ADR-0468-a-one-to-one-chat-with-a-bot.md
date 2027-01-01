# ADR-0468 — A one-to-one chat with a bot is a group of one person and the bot (delegated)

- **Status:** Accepted by operator delegation (the operator asked for it on 2027-01-01). The choices below are by the
  agent, under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md)
  P-09 (ADR-0379), and the operator may change them. Independent review belongs to the stability phase (ADR-0347).
- **Date:** 2027-01-01
- **Class:** screens only. No new object, field, operation, label, permission or stored record: the chat is made with the
  group operations that exist.
- **Amends:** [ADR-0448](ADR-0448-both-release-modules-carry-bots-in-groups.md), "Not in a release": its "No bot in a
  one-to-one chat" no longer holds. "No one-off 'ask a bot'" still does.
- **Builds on:** [`SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md`](../docs/architecture/ecosystem/SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md),
  [ADR-0129](ADR-0129-extension-service-and-client-trust-boundaries.md) rule 3, ADR-0309, ADR-0445 to ADR-0447, ADR-0463.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`,
  `client_endpoint_distribution` and `ux_accessibility_personalization`, the service document above and ADR-0258, 0274,
  0309, 0445 to 0448 and 0463; the summaries of `crypto_1to1`, `discovery_first_contact`, `identity_control_recovery`,
  `metadata_privacy`, `relay_reachability` and `time_ordering_events`. Not read: the other documents of
  `bots_agents_interop`.

## Context

A person could talk to a bot only after making a group for it. The design gives a remote service two places only
(ADR-0129 rule 3): it is sent selected content once, or it is a full member of a Room. A chat that goes on is the second.
So a one-to-one chat with a bot needs no new thing on the wire: it is a Room with one person and the bot. The 1:1 session
of two accounts (RelationshipBinding) is not used, and a bot never becomes an Account or a contact.

## Decision

1. **Adding is the person's own act.** They paste or scan a bot's link (`om:bot/…`), or choose "Chat with a bot" in New
   chat. OM shows the name the card claims and says that whoever runs the bot can read everything written in the chat and
   can write to them. Only the yes makes the chat. No bot, search or message can start one.
2. **How it is made.** OM creates a group named after the bot with nobody else in it, then adds the bot by ADR-0446. If
   adding fails, the empty group is left again.
3. **What counts as this chat.** The only person is you, the only other member is one bot, and the group still has the
   bot's name. Each device works this out from the group as it stands. Anything else is shown as an ordinary group.
4. **On screen** it sits in the chat list with a visible "Bot" tag, and its header says "Bot" and that whoever runs it
   reads what is written. It offers no call. Its page is the group's page, where the bot is listed and can be removed.
5. **The limits are those of a bot in a group** and are enforced by each member's device as before: words only, at most
   4,096 bytes, at most 30 a minute, nothing from another service is handed to it, and no authority over anything
   (ADR-0445 rules 6 and 8, ADR-0122 rule 5).
6. **It is a group underneath.** It starts on the profile every new group starts on, profile 3 (ADR-0306): the group
   keys use a hybrid post-quantum key exchange from a draft standard, and each message's sender signature stays
   classical (ADR-0306 rule 5). Nothing here adds a protection claim. It has none of the things that exist only between
   two accounts (typing, online, calls).

## What others can learn

Whoever runs the bot reads the chat and learns what any group member learns, including the person's account ID and which
of their devices are in the group. The bot's Beacon and the person's Beacon see what they see for any group with a bot.
Nobody else is involved.

## Limits

- Each chat needs a new link from the bot's owner (ADR-0446 rule 3).
- Only the main device can start one (ADR-0446 rule 6).
- Leaving forgets the chat on this account's devices. The bot is not told, and keeps what it read.
- Inviting a person, removing the bot or renaming the group turns it into an ordinary group. Anything sent there is then
  read by whoever is in it.
- On a device that has not started the groups part of OM yet, the link has to be pasted again once it has.
- A person with no chats at all reaches it from the Omnibar or New chat, not from the empty first screen.

**Alternatives not taken:** a new two-party object for bots (a new wire format for what a Room already does); using a 1:1
session (that gives a service only the one-off, selected-content place).

## Where did authority go?

Nowhere new. The person creates a group, as anyone may, and adds a bot to their own group with the permissions its
creator already holds.
