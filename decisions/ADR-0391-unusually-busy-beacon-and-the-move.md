# ADR-0391 — Say when the Beacon is unusually busy, and offer the move

- **Status:** Accepted (additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Decided by:** agent. It builds the first part of R1 in [`ADVERSARIAL_RESILIENCE.md`](../docs/threat-model/ADVERSARIAL_RESILIENCE.md).
- **Builds on:** [ADR-0356](ADR-0356-free-use-ring-batched-counter-on-every-owned-beacon.md), [ADR-0359](ADR-0359-one-alerts-area-at-the-top-of-the-chat-list.md).

- **Design sources read:** in full, the documents and ADRs `tools/design_gate.py needs` lists for `client_endpoint_distribution` and `ux_accessibility_personalization`; the other mapped domains by their summaries. **Not read:** their originals, and the original constitution documents.

## Context

A flood of a known address spends the Beacon's daily allowance. The Beacon counts requests for the day but not who made them or which were refused, so the app cannot tell a flood from heavy use.

## Decision

1. The alerts area shows "Your Beacon is unusually busy" when at least half of the day's free use is gone and it is going at twice the pace that would last the day, or faster. It is worked out on the device from the figures OM already reads. A spent day counts only if it was spent that fast.
2. The details say what OM cannot tell, what waits until the allowance starts again, and that moving gives nothing back today. They add that someone blocked before the new Beacon is added is not sent its address (Core adds no route to a blocked chat; blocking after the backup is added does not stop the update the move sends); and shared groups need leaving or removal.
3. One button, "Move", opens the existing "Move to a different Beacon" part of Settings. Nothing is moved or deleted by itself.
4. It comes before the other free-use alerts and can be put away for 4 hours; the notice that new messages are waiting then shows as before.
5. No new data leaves the device and the Beacon does not change.

## Not covered

- Telling a flood apart from heavy use needs the Beacon to count refused or unknown requests, which it does not.
- A Beacon that has already stopped answering keeps the existing "probably run out" alert, without the move.
- A flood that starts late in the day is not flagged.

## Where did authority go?

Nowhere. The person decides whether to move.
