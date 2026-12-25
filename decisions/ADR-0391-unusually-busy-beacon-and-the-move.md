# ADR-0391 — Say when the Beacon is unusually busy, and offer the move

- **Status:** Accepted (additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Decided by:** agent. It builds the first part of R1 in [`ADVERSARIAL_RESILIENCE.md`](../docs/threat-model/ADVERSARIAL_RESILIENCE.md).
- **Builds on:** [ADR-0356](ADR-0356-free-use-ring-batched-counter-on-every-owned-beacon.md), [ADR-0359](ADR-0359-one-alerts-area-at-the-top-of-the-chat-list.md).

- **Design sources read:** in full, the documents and ADRs `tools/design_gate.py needs` lists for `ux_accessibility_personalization`, `client_endpoint_distribution`, `crypto_1to1`, `identity_control_recovery` and `metadata_privacy`, and the delivery documents, ADRs and logical schemas of `relay_reachability`; `discovery_first_contact` and `time_ordering_events` by their summaries.

## Context

A flood of a known address spends the Beacon's daily allowance. The Beacon counts requests for the day but not who made them or which were refused, so the app cannot tell a flood from heavy use.

## Decision

1. The alerts area shows "Your Beacon is unusually busy" when at least half of the day's free use is gone and it is going at twice the pace that would last the day, or faster. It is worked out on the device from the figures OM already reads. A spent day counts only if it was spent that fast.
2. The details say what OM cannot tell, what waits until the allowance starts again, and that moving gives nothing back today. They add that someone blocked before the new Beacon is added is not sent its address (Core adds no route to a blocked chat), that they may have it if it is already added, that the block is per device, and that shared groups need leaving or removal.
3. One button, "Move", opens the existing "Move to a different Beacon" part of Settings. Nothing is moved or deleted by itself.
4. It comes before the other free-use alerts and can be put away for 4 hours; the notice that new messages are waiting then shows as before.
5. No new data leaves the device and the Beacon does not change.
6. A move in Core (`retire_home`) sends a blocked chat nothing and does not count it as one that cannot move yet. Its old mailbox is retired with the usual overlap (at once in an emergency) and then dropped with its delivery keys. After an unblock the ordinary upkeep adds a route at the current Beacon and tells them. Before this, a move sent a blocked person the remaining routes, or counted their chat as stuck.

## Not covered

- Telling a flood apart from heavy use needs the Beacon to count refused or unknown requests, which it does not.
- A Beacon that has already stopped answering keeps the existing "probably run out" alert, without the move.
- A flood that starts late in the day is not flagged.

## Where did authority go?

Nowhere. The person decides whether to move.
