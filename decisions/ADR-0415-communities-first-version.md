# ADR-0415 — Communities: a first version carried by its groups

- **Status:** Accepted for building (delegated). The operator asked for communities ("build it now", Majal, 2026-12-28); the details below are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them. Amended 2026-12-28, before any release: only community members now receive the community (the first version sent it to everyone in its groups). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-28
- **Class:** additive wire and product. New: `ConversationEvent` kind 22 `space.link`, `GroupTransportFrame` kind 16 `space_object`, object type 75 `SpaceMemberRequest` ([`space-carriage.cddl`](../spec/cddl/space-carriage.cddl)); no frozen object changes shape.
- **Builds on:** ADR-0085, ADR-0086, ADR-0128, ADR-0307 (carriage inside a group), ADR-0372 (the signed-object frame), ADR-0373 (group links).
- **Design sources read:** in full, before the commit, the documents and ADRs the design gate lists for `crypto_1to1`, `discovery_first_contact`, `groups`, `identity_control_recovery`, `metadata_privacy`, `provider_deployment_supply_chain`, `relay_reachability`, `time_ordering_events` and `ux_accessibility_personalization`, and ADR-0307 and ADR-0373; as a summary, `client_endpoint_distribution`. Not read: [`MESSENGER_BASELINE_AND_ECOSYSTEM_QUEUE.md`](../docs/process/MESSENGER_BASELINE_AND_ECOSYSTEM_QUEUE.md).

## Context

The design makes a community a Space: a signed control state that lists members and groups, with no group key of its
own. Core could verify such a state (slice 2 and 3) but nothing made one, nothing carried it and no screen showed it.

## Decision

1. **The community.** A `SpaceControlState` signed with the maker's device key. The maker is its only admin and
   governor (1 of 1); other members hold no role. It lists up to 1024 members and what fits in 61440 bytes of groups.
2. **Who holds it.** Members only. The signed state is sealed to each device of each member and of the maker, one by
   one (frame kind 16), over the routes of a group they share with the maker.
3. **What a group carries.** Only its own say, `space.link` (required capability `om.space.link.v1`): the community's
   id, name, maker and the maker's device, and whether the group is linked. It counts only from a member holding
   `room.manage_profile` at the sending epoch. A community needs no announcements group; one group may be marked so,
   and the mark does not change who can send there.
4. **Both say so.** The community's say is the signed child list. Only a group someone runs can be added by them;
   either side ends the link. When the maker's device sees a group leave, it takes it off the list.
5. **Joining the community.** A person in a listed group presses "Join community". Their device sends a signed
   `SpaceMemberRequest` to the maker's device in that group, which adds them without a further press and sends every
   member the next version. A member leaves the same way, and their device forgets the community.
6. **Joining a group.** The community admits nobody. The child's evidence holds the group's name, whether it is the
   announcements group, and the group's join link if it has one when added (ADR-0373). A member not in a group asks by
   that link, and an admin decides.
7. **Acceptance of a state.** The signer's device must be in the shared group's directory and its account in the
   state's governance. A first sight is taken only when a group here is linked to that community by that maker. A later
   state must come from the governance held and be newer; the next version must name the hash held, and a device that
   missed versions takes a later one. A state that no longer lists this person removes the community from the device.

8. **Renaming** (added 2026-12-28, no wire change). The maker may give the community another name. The next version of
   the state carries it to members, and the maker's device says `space.link` again in each listed group it may still speak
   for, so people who have not joined read the new name too. In a group it may no longer speak for, they keep the old one.

## Choices the design leaves open

- **Admission.** The design says who receives a private community's list, not how someone becomes a member. Anyone in a
  listed group may join, as in other messengers where being in a community's group is enough. An approval by the maker
  is not built.
- **What members learn.** A member's device holds the state, so the account ids of the other members (not shown on any
  screen), the groups' names and their links. A link names the Beacon address of each admin who answers it (ADR-0373).
  People in a linked group who have not joined learn the community's name, its maker's account and that device.

## Departures

- **The group's acceptance** (SPACES, "Child links are affiliation, not possession": "the child control state accepts
  the affiliation"). It is an event authenticated by the group and checked against the sender's capability, not a field
  of `GroupControlState`. A later version should put it there.
- **The chain** (SPACES, "Space control-state convergence": each transition references the prior state). A device that
  missed a version accepts a later one on the governor's signature, and competing states of one version are not frozen:
  the first seen is kept. With one governor this needs that governor to sign both.

## Where did authority go?

To the account that made the community, over its own list and members only. A group's admins keep the group; they decide
whether it is listed and who joins. No server learns the community: everything travels sealed between devices.

## Consequences

- A build from before this ignores the link event and drops the new frame; its holder sees no community. A release note
  must say so.
- A join, a leave or a change reaches others only when the maker's device is online. The request waits in the queue.
- A member who no longer shares any group with the maker gets no further versions.
- Not built: more than one community admin, the maker approving or removing members, members who are in none of its
  groups (beyond those who joined and then left), a community list on the main screen, renaming, communities inside
  communities, and vectors for kind 22 and object 75.
