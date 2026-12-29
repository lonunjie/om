# ADR-0439 — A discussion group linked to a channel

- **Status:** Accepted. The operator asked for the unbuilt items to be built (Majal, 2026-12-28, "Build all the unbuilt
  items"; 2026-12-29, "Keep building"), and this is one of them. The smaller choices below are by the agent under
  [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently
  audited; no security claims".
- **Date:** 2026-12-29
- **Class:** additive. It uses the optional `conversation-id` field that the frozen PublicationControlState already has
  (object type 26, key 8). No wire, registry or stored-shape change for older data.
- **Builds on:** [`ADR-0365`](ADR-0365-channels-a-publication-with-its-own-account-on-the-owners-beacon.md) (channels;
  linked discussion groups were left for later),
  [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../docs/architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md)
  (public replies, PUB-14).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`,
  `communities_broadcast_topics`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy` and
  `ux_accessibility_personalization`; `discovery_first_contact`, `relay_reachability` and `time_ordering_events` by their
  summaries.

## Context

A channel is one-way. The design already says that replies belong in an independent Room that the Publication may link to,
with no authority passing either way. Only the signing and the screens were missing.

## Decision

1. **Link.** The owner may name one of their own device's groups as the channel's discussion group, change it or take it
   off. Core signs a new control state with `conversation-id` set, or left out. A key rotation keeps it. State slots are
   held back so that naming groups can never use up the room a new key needs.
2. **What it grants.** Nothing (PUB-14). The channel's account is not a member, an admin of the group gains nothing over
   the channel, and the owner of the channel gains nothing over the group.
3. **Who sees the way in.** A reader sees "Discussion: (the group's name)" only when their device already has a group
   with that ConversationID. The name comes from that device's own group list, never from the channel.
4. **Getting in.** Unchanged. The group's own invitations and links (ADR-0373) are the only way in; the channel carries no
   invitation and no link. A reader who is not in the group is told so in the channel's About sheet and to ask the owner
   for an invite.
5. **Said before choosing.** The owner is told that readers cannot see the group's name or members, that people in the
   group may guess the channel is theirs, and that readers get in through the group's invite link.

## What others learn

Anyone with the channel link, and the channel's Beacon, can read the group's ConversationID, and that the channel has a
discussion group. The ConversationID is not a capability: it names no queue, holds no key and admits no one, and Beacons
route groups by other identifiers. Two channels that name one group can be seen to share it, and a person who is in the
group can tell that a channel points at it. This is why the choice is the owner's, is off by default and is explained
first. It is not the invite-link rule that a link never carries the ConversationID
([`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md)): a channel link still carries
none, and the ID is published only by this signed choice, as the frozen object provides.

## Where did authority go?

Nowhere. The channel's signed state points at a group. Membership stays with the group's own rules and posting stays with
the channel's key.

## Residual risk

Someone who knows a group's ConversationID (a member or a former one) can name it in a channel of their own. A current
member who follows that channel would then see their group offered as its discussion. It gives the channel's owner no
access and nothing is sent to them.

## Older builds

A follower on an older build reads the channel as before and sees no discussion group. An owner who restores the channel
on an older build and appoints a new key signs a state without the field, which takes the link off.
