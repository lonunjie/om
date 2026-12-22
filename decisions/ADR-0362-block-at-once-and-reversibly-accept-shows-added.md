# ADR-0362 — Block acts at once and can be undone; Accept shows "Added" while it waits

- **Status:** Accepted by operator direction (Majal, 2026-12-22: "why don't we just apply the items right away with the choice to actually undo those", then "yes, make both changes and push them to main"). Nothing here is released.
- **Amends:** [`ADR-0295`](ADR-0295-report-beside-block.md) point 1 (a blocked request is set aside, not removed), [`ADR-0319`](ADR-0319-unblock-an-established-contact.md) point 3 (a blocked request can be unblocked until it expires), [`ADR-0360`](ADR-0360-message-requests-by-how-they-reached-you-undo-and-fewer-cards.md) point 4 (only Accept waits).
- **Date:** 2026-12-22
- **Decided by:** operator (act at once, with a real undo); the agent (that Accept still waits, keeping the request until it expires, where the way back is shown).
- **Builds on:** ADR-0181, ADR-0361.
- **Design sources read:** as ADR-0360, with the constitution through [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md).

## Context

Block and Accept both waited 10 seconds. Blocking a request sends nothing, so it has no need to wait, provided the request is kept. Accepting sends a reply that gives the other person what they need to write back; it cannot be called back.

## Decision

1. **The rule:** act at once when it can truly be taken back; wait briefly when it tells someone something.
2. **Block and Block and report act at once.** Core keeps the request, marked blocked (`IntroRec.blocked`, `IntroductionRequest.blocked`), refuses to accept it, and refuses further requests from that requester. `UnblockPerson` brings it back and lifts the refusal. Nothing on the wire changes. The confirmation before blocking stays. *(Removed for Block by [`ADR-0363`](ADR-0363-block-on-a-request-takes-one-press.md).)*
3. **The way back is where the card was:** "Blocked <name>" with Undo and no countdown (and the report link after a report). The requests page lists "Blocked (n)" with Unblock.
4. **A blocked request still expires** as any request does. It then leaves the list and the refusal stays.
5. **Accept says "Added"** from the press, with the timed gray Undo (ADR-0361). Nothing is sent until the time is out or OM is left.

## Consequences

- The "Added" wording is ahead of the send by up to 10 seconds. If the send fails, the card returns and says so.
- A request blocked by mistake and noticed after its expiry cannot be recovered, and that person cannot ask again with the same key.
