# ADR-0366 — What people expect of groups: who can send, admins, name and description, removal by an admin, pins

- **Status:** Accepted for engineering (delegated product completion; additive).
- **Date:** 2026-12-22
- **Decided by:** the agent, within the job scope set by the operator (the five items below); the judgment calls are named as such.
- **Builds on:** ADR-0086, ADR-0121, ADR-0128, ADR-0176, ADR-0189, ADR-0198, ADR-0303.
- **Design sources read:** the documents of the domains `client_endpoint_distribution`, `crypto_1to1`, `discovery_first_contact`, `identity_control_recovery`, `metadata_privacy`, `relay_reachability`, `time_ordering_events` and `ux_accessibility_personalization`, and [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md).

## Context

A group had no way to say who may write in it, to share the admin's work, to change its name, to take down a message or to keep one in view. Core already had the operations and event bodies for most of this; the screens and a few Core paths did not use them. No new capability, operation or event kind is added.

## Decision

1. **Who can send messages: everyone or only admins.** It is an edit of the `Member` role (`control.role.define`), the same shape as "who can add people". Only admins takes `room.post`, `room.reply`, `room.upload` and `room.start_call` from the role and keeps `room.react`; turning it back gives post, reply and upload (the role never held `room.start_call`). It is offered at creation, off by default, and every member is told of a change.
   - **It is not a loosening in either direction** (judgment call). "Less strict" in ADR-0189 section 3 means a weaker protection: who can join, what a new person or device can see, how long content stays. Who speaks changes none of these, so it asks no confirmation and no profile sets it.
   - **What a member sees** comes from the capability Core reports (`canPost`), never from a role name: the composer gives way to "Only admins can send messages".
   - **A message still queued** when the person loses the capability is dropped from the outbox at the next epoch and marked "Not sent to everyone". Every receiver would refuse it, so sending it again would only fail again.

## Consequences

- A client that predates this change applies the role edit (an existing operation), refuses its own user's send as `not_authorized`, and words the notice as a change of "a group setting".
- The beta still says "not independently audited; no security claims".
