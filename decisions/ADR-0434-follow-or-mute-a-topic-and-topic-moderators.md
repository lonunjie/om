# ADR-0434 — Follow or mute a group topic, and moderators for one topic

- **Status:** Accepted. Asked by the operator ("Build all the unbuilt items", Majal, 2026-12-28); the choices below are by
  the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently
  audited; no security claims".
- **Date:** 2026-12-29
- **Class:** additive wire (two group operations and one critical state extension, no frozen field changed), one more
  item on the account-private channel between one account's own devices (ADR-0429), and screens.
- **Builds what was left open by:** ADR-0412 ("Topic follow and mute, and scoped per-topic moderators, are not built")
  and ADR-0429 (follow state for topics).
- **Amends:** ADR-0366 point 4: a removed message reads "Removed by a moderator", because it need not be an admin.
- **Implements:** [`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../docs/architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md)
  "Topic permissions" and "Follow, mute and notification state". The design asks for both and names no wire form for a
  topic's moderator; the form below follows ADR-0371.
- **Builds on:** ADR-0121, ADR-0122, ADR-0128, ADR-0176, ADR-0303, ADR-0371, ADR-0412.
- **Design sources read:** in full, every document and ADR that `tools/design_gate.py needs` lists for the changed code
  (`client_endpoint_distribution`, `crypto_1to1`, `discovery_first_contact`, `groups`, `identity_control_recovery`,
  `metadata_privacy`, `provider_deployment_supply_chain`, `relay_reachability`, `time_ordering_events` and
  `ux_accessibility_personalization`), and ADR-0371 (sections 1 to 6), ADR-0412, ADR-0420 (its wire slices) and
  ADR-0429. Read by summary: `communities_broadcast_topics`. Not read: the constitution originals (digest only).

## Decision

### Follow and mute

1. Every member may follow or mute a topic for themselves, from the topic's own button. It is never sent to the group.
2. **Mute:** its messages add nothing to unread counts and make no sound, unless they name the person. **Follow:** its
   messages make their sound and count on the app icon even while the group is muted. Turning group alerts off in
   Settings still silences everything.
3. **Only while OM is open.** A wake for a closed app carries nothing, so it cannot tell topics apart (ADR-0210): a muted
   group stays silent when OM is closed, and a muted topic of another group can still raise "New message". The screen
   says "While OM is open".
4. The choice is kept sealed on the device and follows the person as other view choices do (ADR-0429), as item class `t`.

### Moderators

5. **What one topic's moderator may do:** rename, resolve, reopen and archive that topic; remove, for everyone, a message
   that was **sent into** it; and move such a message. Nothing about the group, its people or another topic.
6. **Sent into, not shown in.** Moving a message into a topic gives its moderator nothing, and moving one out takes
   nothing away. So a move never widens a moderator's reach, and every device answers alike whatever order a move and a
   removal arrive in.
7. **Who appoints:** someone with `room.manage_roles` whose grantable scope holds both `room.manage_topics` and
   `room.redact_others` (ADR-0128 rule 10). Removing an appointment needs `room.manage_roles`; for a person in charge of
   the group it needs someone in charge (ADR-0122 rule 9). Everyone in the group sees who moderates a topic.
   The appointer is the basis of the grant: when they can no longer give it (they leave, are removed, or lose the role),
   their appointments go with it, on every device, and do not come back if the right does (ADR-0122 rule 2).
8. **Wire:** operations 25 `topic_moderator.add` and 26 `topic_moderator.remove` with
   `{0: topic_id, 1: principal, 2: appointment_id}`; 26 is a reduction. The state entry adds `3: appointed_by`, taken
   from who signed the change. The appointment id is a digest of the state it
   was made at, so a removal never takes a later appointment ("Immutable reduction incarnation" in the permissions
   design). The state holds the list in the **critical** extension `om.critical.group-topic-moderators.v1`, at most
   256 entries, absent when empty. An app that does not know it stops following that group until updated, as ADR-0371
   section 3 says for any new operation.
9. **It ends with the membership.** Removing, banning or leaving drops the person's entries, so coming back brings none.
   A timeout suspends it with everything else.

## Where did authority go?

To one more, narrower place: the person named, for the one topic named, given by someone who already held both rights
over the whole group. No service, provider or SeedLife gains anything.

## What others can learn

- Members: who moderates which topic. Nobody learns who follows or mutes anything.
- The person's own Beacon: a small quiet deposit between their devices after a follow or mute, as for any synced choice.

## Not covered

- A closed app cannot follow or mute a topic (point 3).
- Roles themselves still do not record who assigned them, so ADR-0122 rule 2 is applied here to topic moderators only.
- A group made before topics shipped cannot appoint: no role there holds the right to hand out.
- Forum and announcement modes get no setting (ADR-0412).
- Not tried on real devices or a live Beacon.

## Release note

Everyone in a group needs the update before anyone is made a topic moderator: an earlier build stops following that
group.
