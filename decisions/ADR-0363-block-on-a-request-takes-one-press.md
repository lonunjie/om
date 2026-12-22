# ADR-0363 — Block on a message request takes one press

- **Status:** Accepted by operator direction (Majal, 2026-12-22: "yes, remove the extra tap and push to main"). Nothing here is released.
- **Amends:** [`ADR-0362`](ADR-0362-block-at-once-and-reversibly-accept-shows-added.md) point 2 (the confirmation before blocking a request is removed).
- **Date:** 2026-12-22
- **Decided by:** operator (no extra tap for Block); the agent (that Block and report and the contact's details keep theirs).
- **Builds on:** ADR-0181, ADR-0362.
- **Design sources read:** as ADR-0362.

## Context

Since ADR-0362 a blocked request can be taken back where the card was and from the requests page, so asking "Yes, block" first protects nothing.

## Decision

1. **Block on a message request acts on the first press.** Core still issues and spends its single-use confirmation for that direct press (ADR-0181); only the on-screen question is gone.
2. **Block and report still asks once**, because it leads to a report form.
3. **Block in a contact's details is unchanged** (ADR-0319 point 1).

## Consequences

- A mistaken press is undone with Undo, or with Unblock while the request has not expired.
