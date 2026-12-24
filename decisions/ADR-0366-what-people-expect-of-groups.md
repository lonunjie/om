# ADR-0366 — What people expect of groups: who can send, admins, name and description, removal by an admin, pins

- **Status:** Accepted for engineering (delegated product completion; additive).
- **Date:** 2026-12-22
- **Decided by:** the agent, within the job scope set by the operator (the five items below); the judgment calls are named as such.
- **Amends:** [`ADR-0303`](ADR-0303-room-scope-data-travels-in-the-room.md) rule 9, for `moderation.redact` only (point 4).
- **Builds on:** ADR-0086, ADR-0121, ADR-0128, ADR-0176, ADR-0189, ADR-0198, ADR-0303.
- **Design sources read:** the documents of the domains `client_endpoint_distribution`, `crypto_1to1`, `discovery_first_contact`, `identity_control_recovery`, `metadata_privacy`, `relay_reachability`, `time_ordering_events` and `ux_accessibility_personalization`, and [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md).

## Context

A group had no way to say who may write in it, to share the admin's work, to change its name, to take down a message or to keep one in view. Core already had the operations and event bodies for most of this; the screens and a few Core paths did not use them. No new capability, operation or event kind is added.

## Decision

1. **Who can send messages: everyone or only admins.** It is an edit of the `Member` role (`control.role.define`), the same shape as "who can add people". Only admins takes `room.post`, `room.reply`, `room.upload` and `room.start_call` from the role and keeps `room.react`; turning it back gives post, reply and upload (the role never held `room.start_call`; where it does, since ADR-0382, that comes back too). It is offered at creation, off by default, and every member is told of a change.
   - **It is not a loosening in either direction** (judgment call). "Less strict" in ADR-0189 section 3 means a weaker protection: who can join, what a new person or device can see, how long content stays. Who speaks changes none of these, so it asks no confirmation and no profile sets it.
   - **What a member sees** comes from the capability Core reports (`canPost`), never from a role name: the composer gives way to "Only admins can send messages".
   - **A message still queued** when the person loses the capability is dropped from the outbox at the next epoch and marked "Not sent to everyone". Every receiver would refuse it, so sending it again would only fail again.
2. **Make admin and Remove as admin** are `control.role.assign`: the person gets the `Admin` role, or goes back to `Member`, and every member is told who did it.
   - **What the creator holds today:** the `Admin` role and the whole of a 1-of-1 governance set. `Admin` includes protected capabilities, which are only inside a governance principal's ceiling (ADR-0122, ADR-0128 rule 10). So **only the creator can appoint**; an appointed admin cannot.
   - **Taking a role away is held to the same ceiling as giving it** (judgment call; the design states the ceiling for assigning and is silent on removal). Without it an appointed admin could strip the creator and nobody could ever appoint again. This only narrows what Core accepts.
   - **At least one admin remains:** a change that would leave no member able to hand out the whole `Admin` role is refused `last_admin`.
   - The member list offers each action only where Core's own reducer would accept it, never from a role name.
3. **Group name and description** are `control.profile.set` under `room.manage_profile`, edited in the group's settings and told to every member. The screen bounds them at 64 and 500 characters, inside the frozen limits (256 and 4096 bytes); an empty description removes it. The avatar reference is carried through unchanged.
4. **An admin removes a member's message** with the frozen `moderation.redact` body (kind 7) under `room.redact_others`. ADR-0303 carried it in engineering builds only; it moves to every build, and topics, services and bridges stay where they were. It asks first, the message stays listed as "Removed by an admin", and it is distinct from the author's own delete (refused `own_message` here). A removal that arrives before its message is held and applied when the message comes (EVENT_MODEL, dangling state events). It does not claim to erase what people already read or copied.
5. **Pins** are the frozen `pin.set` body (kind 6) under `room.pin`, which the `Member` role has held from creation, so any member can pin unless a role says otherwise. One register per message, latest by `(sending epoch, EventClock)` with the device and EventID as the tie break (ADR-0121 rule 3); a pin that overtakes its message is held; a pin on a deleted or removed message is kept and never shown. A slim bar at the top of the group opens the pinned message. **Groups only:** the design names shared pins for groups and Rooms (MESSENGER_BASELINE_V1) and does not say they exist in a 1:1 chat.

## Consequences

- A client that predates this change applies the role edit (an existing operation), refuses its own user's send as `not_authorized`, and words the notice as a change of "a group setting".
- **The creator cannot leave their group** (unchanged, and short of the design): Core refuses the leave of the last governance principal, and `control.governance.set`, which "transfer ownership" needs, is not built. SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION ("Orphaned governance") says self-leave continues. **Amendment 2026-12-23:** built in [`ADR-0367`](ADR-0367-the-creator-can-leave-and-a-group-does-not-stay-split.md): the creator chooses who takes over, then leaves.
- **Two changes from one state split the group** (existing behaviour, now reachable by two admins): a device accepts its own Commit at once and the one that is not the CommitCoordinator is not pulled back onto the coordinator's branch; each side then refuses the other's Commit as `stale_parent`. ADR-0189 section 2 expects non-reducing changes to be sequenced by the one coordinator, and there is no route today that carries another admin's settings intent to it. Open. **Amendment 2026-12-23:** such a split is now noticed and repaired ([`ADR-0367`](ADR-0367-the-creator-can-leave-and-a-group-does-not-stay-split.md) sections 2 to 6). Sending ordinary changes through the one coordinator is still open (its section 7).
- A client from before this change ignores kinds 6 and 7, as it did: it shows no pins and goes on showing a removed message.
- The beta still says "not independently audited; no security claims".
