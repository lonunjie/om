# ADR-0382 — Who may start a group call

- **Status:** Accepted for engineering (no wire change, no new validity rule).
- **Date:** 2026-12-25
- **Decided by:** the design for new groups (ADR-0293 build notes). For groups that exist already, the agent, under ADR-0379 (P-09).
- **Class:** `additive_noncritical_extension` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)).
- **Amends:** ADR-0293 (who may start), ADR-0366 (turning sending back on). **Builds on:** ADR-0128, ADR-0369, ADR-0371, ADR-0380.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`, and [`CALLS_AND_REALTIME_MEDIA.md`](../docs/architecture/calls/CALLS_AND_REALTIME_MEDIA.md); the summaries of `client_endpoint_distribution`, `discovery_first_contact`, `relay_reachability` and `time_ordering_events`; ADR-0293, 0366, 0369, 0371, 0379 and 0380.

## Context

Starting a group call needs `room.start_call`. No group granted it, so nobody could start a call. Joining a call needs membership only, but there was never one to join.

## Decision

1. **New groups.** The `Admin` and `Member` roles hold `room.start_call` from the start. Whoever is invited or comes by a group link gets the `Member` role, and with it the right.
2. **It follows who can send** (ADR-0369). Only admins send, a limit on messages and a pause each take it away. Turning sending back on gives it back. An admin with chosen rights (ADR-0369) holds it, as they hold sending.
3. **Older groups.** Where no role of the group names `room.start_call`, a member who may send messages may start a call. The group itself is not changed, so nothing has to be done by anybody.

### Why older groups are not changed

The `Admin` role of an older group does not hold the right, so nobody there can hand it out: every app refuses such a change (ADR-0128 rule 10). A new rule that allows it would have to wait until every app in the group knows it, as in ADR-0380.

It is not needed. A call signal is an ordinary encrypted message, not a change of the group. If two apps differ about who may start a call, one of them does not show the call, and the group stays in one piece. An older app has group calls off or drops the signal, until it is updated.

## Where did authority go?

Nowhere new. Whoever may send messages to a group could already get everybody's attention there. Receivers check the right themselves, so an app that ignores the rule reaches nobody.

## Limits

- An admin whose app is from before this decision, and who turns sending off and on again in a new group, gives back sending without calls. Doing it again from an updated app gives both.
- An admin with chosen rights who got them from such an app cannot change what members may do in a new group until somebody sets their rights again from an updated app.
- ~~A device that joins the group, or an app that restarts, while a call is running does not learn of that call. Call state is kept in memory and nobody repeats it.~~ Solved by ADR-0383.
