# ADR-0415 — Communities: a first version carried by its groups

- **Status:** Accepted for building (delegated). The operator asked for communities ("build it now", Majal, 2026-12-28); the details below are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them. The first departure below changes what another person learns and is **not accepted**: it must be fixed before a release carries communities (decided 2026-12-28 under the operator's standing "decide according the constitution" of 2026-12-14; see the handoff note). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-28
- **Class:** additive wire and product. One new `ConversationEvent` kind, 22 `space.state` ([`space-carriage.cddl`](../spec/cddl/space-carriage.cddl)); no change to a frozen object or kind (ADR-0165).
- **Builds on:** ADR-0085, ADR-0086, ADR-0128, ADR-0307 (carriage inside a group), ADR-0373 (group links).
- **Design sources read:** in full, before the commit, the documents and ADRs the design gate lists for `crypto_1to1`, `discovery_first_contact`, `groups`, `identity_control_recovery`, `metadata_privacy`, `provider_deployment_supply_chain`, `relay_reachability`, `time_ordering_events` and `ux_accessibility_personalization`, and ADR-0307 and ADR-0373; as a summary, `client_endpoint_distribution`. Not read: [`MESSENGER_BASELINE_AND_ECOSYSTEM_QUEUE.md`](../docs/process/MESSENGER_BASELINE_AND_ECOSYSTEM_QUEUE.md).

## Context

The design makes a community a Space: a signed control state that lists groups, with no group key of its own. Core
could verify such a state (slice 2 and 3) but nothing made one, nothing carried it and no screen showed it.

## Decision

1. **The community.** A `SpaceControlState` signed with the maker's device key. In this version its maker is its only
   member, admin and governor (1 of 1). It lists up to what fits in 61440 bytes of groups.
2. **Carrier.** Each group the community lists carries the signed state as `space.state`, with required capability
   `om.space.state.v1`. There is no other carrier, so a community needs no announcements group and no new transport.
   One of its groups may be shown as the announcements group; the mark does not change who can send there.
3. **Both say so.** The community's say is the signed child list. The group's say is the event's `linked` flag, which
   counts only from a member holding `room.manage_profile` at the sending epoch. Only a group someone runs can be added
   by them; either side ends it. When the maker's device sees a group leave, it takes it off the list.
4. **Joining a group.** The community admits nobody. The child's evidence holds the group's name, whether it is the
   announcements group, and the group's join link if it has one when added (ADR-0373). Someone not in a group asks by
   that link, and an admin decides.
5. **Newcomers.** When an admin of a linked group lets someone in, their device sends the state again.
6. **Acceptance.** The signer's device must be in the group's directory and its account in the state's governance. A
   first sight is taken only from someone who may speak for the group. A later state must come from the governance held
   and be newer; the next version must name the hash held, and a device that missed versions takes a later one.

## Departures

- **Who receives it** (SPACES, "Space privacy and distribution" and "Child links are affiliation, not possession").
  Everyone in a linked group receives the state and sees the community's name, its groups' names and their links, though
  they are not members of the Space. A group's link also names the Beacon address of each admin who answers it (ADR-0373), so members of the other groups learn that too. No member's name or account of another group is in the state. The maker is the authorized distributor. The screen says so before a group is added.
- **The group's acceptance** (SPACES, "Child links are affiliation, not possession": "the child control state accepts
  the affiliation"). It is an event authenticated by the group and checked against the sender's capability, not a field
  of `GroupControlState`. A later version should put it there.
- **The chain** (SPACES, "Space control-state convergence": each transition references the prior state). A device that
  missed a version accepts a later one on the governor's signature, and competing states of one version are not frozen:
  the first seen is kept. With one governor this needs that governor to sign both.

## Where did authority go?

To the account that made the community, over its own list only. A group's admins keep the group; they decide whether it
is listed and who joins. No server learns the community: the state travels sealed inside group messages.

## Consequences

- A build from before this ignores the event; its holder sees no community. A release note must say so.
- Not built: more than one community admin, people in a community who are in none of its groups, a community list on
  the main screen, renaming a community, communities inside communities (the state allows them; no screen makes one), and
  vectors for kind 22.
- If the maker leaves a group, that group keeps the last state, and a later newcomer's device cannot check its
  signature, so they see no community until the maker's next change.
