# ADR-0446 — A bot's link, and adding a bot from a group (ADR-0309 slice 4)

- **Status:** Accepted by operator delegation (Majal, 2026-12-29: "Bots can be started."). The choices below are by the
  agent, under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md)
  P-09 (ADR-0379) where they concern ease of use, and the operator may change them. Independent review belongs to the
  stability phase (ADR-0347).
- **Date:** 2026-12-29
- **Amended by:** [ADR-0463](ADR-0463-a-bot-whose-adder-left-waits-for-an-admin.md) (rules 5 and 8: when the person who added it leaves, it is paused until an admin approves it).
- **Class:** additive wire object, Core behaviour and screens, engineering only (`scope-engines`, ADR-0268). One new
  object type (76, `ServiceCard`), two domain labels and [`spec/cddl/service-card.cddl`](../spec/cddl/service-card.cddl); no frozen object changes.
- **Builds on:** [`SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY.md`](../docs/architecture/ecosystem/SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY.md)
  §3 and §4 ("direct signed service card / QR / om: link"), ADR-0262, ADR-0309, ADR-0445 and ADR-0317 (large bodies in a
  BlobStore).
- **Design sources read:** as in ADR-0445.

## Context

ADR-0445 gave a bot its side of a group. A person still had no way to hand a bot to OM. The design names a signed service
card, QR or link and freezes no encoding. A card holds a key package and a route, about 11 KB with the current
post-quantum signatures: too large to paste or show as a QR code.

## Decision

1. **The card.** `ServiceCard` (type 76): the service and endpoint IDs, the endpoint key, a name of 1 to 64 bytes that
   shows as written (no control characters or edge spaces), a single-use KeyPackage, a `GroupRouteRecord` and the time
   it ends. It is signed by the endpoint key it names (`OM-SERVICE-CARD-SIG-v1`, role device, signer the endpoint ID).
2. **The link.** The signed card is sealed once with the attachment scheme under a fresh key and put in the bot's
   Beacon's file store, which keeps it seven days. The link is `om:bot/` and the base64url of the array
   `[1, BlobID, key, digest, size, read capability, locations]`. The key is only in the link.
3. **One card, one group, seven days.** A card is refused when ended, or when it claims to last more than 15 days.
4. **Adding it.** In the group's page, under Bots and bridges, a member who manages the group pastes the link. OM fetches
   the card, shows the name and says that whoever runs the bot can read everything said from then on and that it can
   post; only then adds it. One step does the rest: OM makes the bot's control head with the adder's account as its
   controller, signed by the adder's main device, publishes it in the group, admits the bot, and once the admit is
   accepted signs and announces the installation that lets it post (`message.send`).
5. **Who controls it.** Whoever adds a bot answers for it in that group: they are its controller there, as the group's
   records say. The head is built from the card alone, so adding the same bot again gives the same head. A group that
   already holds other keys or another controller for that service refuses the new card (`bot_changed`): a later card
   never takes over an earlier bot.
6. **Main device only.** Only a device in the account's control set can sign the head, so another device is told to use
   the main one.
7. **The head goes first.** A member drops an admit whose head it does not hold, so a head queued ahead of the adder's
   own Commit is not encrypted again for the Commit's new epoch: it keeps its place, and members read it in the epoch it
   was written in.
8. **Always a bot on screen.** The group lists it by the name in its head, says it reads everything and whether it can
   post, and each message it writes carries its name and "Bot". Anyone who manages the group can remove it.

## What others can learn

The bot's Beacon sees the card stored and later fetched, from the adder's address, as for any file. Whoever holds the
link can read the card and could add the bot to their own group; the bot's owner gives it only to who should. The
members see the bot, its name and the adder's account as controller. A bot's owner can read every group it is added to,
so adding a bot is adding its owner as a reader, and the screen says so before the yes.

## Where did authority go?

To the member who adds it, who must already hold `room.manage_admission` and `room.install_service`, and becomes the
bot's controller in that group. The card claims nothing but its keys and a name; the name is shown as a claim.

## Limits of this job

- One group per card. The bot's owner makes a new link for each group.
- Adding the same bot under another person's account in the same group is refused; handing control to another person
  needs a later design.
- A bot in several groups has the same ID in each, so members of two groups can tell it is the same bot.
- Screens are engineering only until job 4 puts the service code in the release modules.
