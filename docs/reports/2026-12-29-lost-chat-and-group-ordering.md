# Two items left unbuilt until the operator chooses: a lost chat without a new invite, and group ordering

2026-12-29. Both are rows of the "ready to build" list. Neither was built.

Design sources read: [`REACHABILITY_AND_OBJECT_REPAIR.md`](../architecture/delivery/REACHABILITY_AND_OBJECT_REPAIR.md),
[`GROUP_COMMIT_AND_STATE_CONVERGENCE.md`](../architecture/groups/GROUP_COMMIT_AND_STATE_CONVERGENCE.md), ADR-0189,
ADR-0350, ADR-0352, ADR-0367, ADR-0433, the ReachabilityRecoveryDescriptor logical schema and Q-053 of the 2026-09-23
resolutions. Not read for these two: the rest of what the design gate lists for `crates/om-core`.

## 1. A way back to a lost chat without a new invite

A chat is lost when every route and key one side holds for the other has ended: both phones off for about three months
(ADR-0350), or every Beacon one side knew is gone before it heard of the new one. Today the chat says so and offers
"New invite" (ADR-0352, ADR-0433).

The design's way without an invite is a recovery meeting place that is not the normal route. It has only a logical
schema and a sketch (Q-053: a secret of the two people, rotating handles, an encrypted note of the newest routes at a
replaceable store). Building it needs new frozen records, a new Beacon rule and a choice of where the note lives.

Choices:

1. **Leave it as it is** (suggested): the case is rare and "New invite" works.
2. **The meeting place**, on each person's own Beacon: several jobs, and it does not help when that Beacon is the thing
   that is gone unless the note is also kept somewhere else.
3. **Ask again at their address**, only for people found by `name@domain`: a small job. OM does not keep the address
   today, and the other person still accepts the request.

## 2. Group changes through one member

The design gives every change that removes nothing to one coordinator, first the group's creator
(GROUP_COMMIT section 3, ADR-0189 section 2). Today any member who is allowed makes the change at once, and OM repairs a
split afterwards (ADR-0367, section 7 records the departure).

What following it means for a person: OM runs on phones and works only while open. While the coordinator's phone is
closed, nobody could add a person, rename the group or change a role. A coordinator on an older build would never answer.

Choices:

1. **Keep today's way** (suggested): changes happen at once and splits are repaired. It needs an ADR that amends the
   design.
2. **Ask the coordinator first, then do it directly after 5 minutes:** fewer splits, but a change can sit for 5 minutes,
   and it is still a departure. One to two jobs, one new frame kind.
3. **Follow the design strictly:** changes wait for the coordinator.
