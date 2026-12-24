# ADR-0379 — Easy for people, without giving up security or efficiency (operator decision)

- **Status:** Accepted by the operator (Majal, 2026-12-24). No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-24
- **Decided by:** operator
- **Amends:** [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) §P-09 (adds one paragraph; removes nothing).
- **Design sources read:** [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) in full.

## Decision

Make it easy for people, without giving up security or efficiency. People are the goal. Anything that confuses them is a defect to fix. Where a security rule makes something awkward, find a secure way that is also easy.

## Consequences

- A choice that follows from this rule is made by whoever does the work, and reported. It is not put to the operator as a question.
- It never justifies a lower security or privacy floor (§P-06), hidden authority or lock-in (§P-12), or an action that leaves a device without consent.
- No protocol object, wire format or threat-model entry changes.
