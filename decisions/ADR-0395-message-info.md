# ADR-0395 — Message info: when this device got the receipts

- **Status:** Accepted for engineering (additive; no new event, body, Home path or validity rule).
- **Date:** 2026-12-25
- **Decided by:** the operator asked for sent, delivered and read times on one's own message, and chose the time a receipt arrives here; the details by the agent, under ADR-0379 (P-09).
- **Class:** `implementation_only` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)).
- **Builds on:** ADR-0387, ADR-0388, ADR-0318, ADR-UIUX-0021.
- **Amended by:** ADR-UIUX-0025 and ADR-UIUX-0026 (every message has Info, on every screen: who wrote it and when).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `crypto_1to1`, `identity_control_recovery`, `metadata_privacy`, `storage_retention`, `time_ordering_events` and `ux_accessibility_personalization`; the summaries of `client_endpoint_distribution`, `discovery_first_contact` and `relay_reachability`. ADR-UIUX-0021 and the constitution were not reread.

## Context

A message shows ✓✓ and "Read", but not when. The device recorded only when the message was written.

## Decision

1. **An "Info" action** on one's own message that has gone out, in chats between two people: beside the message, and in the message options on a touch screen. Groups have no receipts (ADR-0387, ADR-0388), so no action.
2. **The times.** "Sent" is the time the message already shows. For each receipt the device keeps its own clock when the first one of that kind **arrived**. The other device's clock is not used and nothing is added to the wire.
3. **It claims no more than that.** The rows say "Delivery receipt received" and "Read receipt received", with one line saying this can be later than it happened. A time that was not recorded is shown as not recorded, never estimated. Receipts that came before this change left none.
4. **Read receipts off** (ADR-0388): no read time is recorded or shown. A time kept while they were on is hidden while they are off, like "Read" itself.
5. **On this device only.** Not sent, not synced, not in a backup. It goes with the message when that is deleted or expires.

## Privacy

Nothing new is sent or learned by anyone. The device keeps two times it could already observe.

## Compatibility

The stored fields are optional and additive.

## Verification

`crates/om-core/tests/chat_receipts.rs`, `packages/om-ui/src/conversations/messageInfo.test.tsx`.
