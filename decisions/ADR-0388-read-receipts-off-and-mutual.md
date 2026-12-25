# ADR-0388 — Read receipts: off, mutual, one switch

- **Status:** Accepted for engineering (no new event, body, Home path or validity rule).
- **Date:** 2026-12-25
- **Decided by:** the operator (off by default, mutual, one plain switch); the details by the agent, under ADR-0379 (P-09).
- **Class:** `implementation_only` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)).
- **Builds on:** ADR-0387, ADR-UIUX-0019.
- **Design sources read:** as for ADR-0387, and in full the documents and ADRs the design gate lists for `client_endpoint_distribution` and `ux_accessibility_personalization`.

## Context

`receipt.update` already has the type `read`. Nothing sent it, and a message that was read could not be shown as such.

## Decision

1. **One switch, "Read receipts"**, in Settings, Privacy, under More. Off until the person turns it on. It belongs to this device and is neither synced nor sent.
2. **Mutual.** While it is off, this device sends no `read` receipt, shows none, and keeps no record of one that arrives.
3. **From now on only.** Turning it on tells nobody about messages that were already there. Turning it off before a receipt left makes that receipt say delivered only.
4. **What counts as read.** The chat is open and the window is visible. A message deleted or expired before that is not reported.
5. **Sent as in ADR-0387:** quiet, batched, never waiting in the outbox. A `read` receipt also says `delivered`, so it replaces one that has not left yet. In a chat both have open, "Read" can take up to about half a minute.
6. **By privacy level.** Hardened and Maximum Privacy send no receipts, so the switch is off there and says why.
7. **The mark** is the word "Read" beside ✓✓, so it does not depend on colour.
8. **Groups have none.** The event model allows a group to leave them off; one per member and message would multiply the traffic and tell every member.

## Privacy

Whoever has it on tells contacts who also have it on when a message was read, to within the pacing. Contacts who have it off are still sent a receipt they do not show, because their choice is not known here: telling it would itself be a new signal. A changed client could therefore see it without sending its own; the switch says that people see when you have read a message. The Beacons see one more quiet deposit, not which kind.

## Compatibility

Older clients show a `read` receipt as delivered. The stored fields are additive.

## Verification

`crates/om-core/tests/chat_receipts.rs`, `packages/om-ui/src/conversations/readReceipts.test.tsx`, `apps/web/src/core/useReadReceipts.test.tsx`.
