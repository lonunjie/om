# ADR-0387 — Receipts that never ring

- **Status:** Accepted for engineering (one additive Home path; no new event, body or validity rule).
- **Date:** 2026-12-25
- **Decided by:** the operator (receipts are marked silent; with an older Beacon they go along with a message); the details by the agent, under ADR-0379 (P-09).
- **Class:** `additive_noncritical_extension` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)).
- **Amends:** ADR-0356 (its 80% step now holds something). **Builds on:** ADR-0210, ADR-0379.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `crypto_1to1`, `identity_control_recovery`, `metadata_privacy`, `provider_deployment_supply_chain`, `relay_reachability` and `time_ordering_events`; the constitution by its digest; the summaries of `client_endpoint_distribution`, `discovery_first_contact`, `groups` and `ux_accessibility_personalization`; ADR-0210 and ADR-0356 (its amendment of 2026-12-21).

## Context

`receipt.update` is in the event model, and a message was meant to show ✓✓ once the other person has it. No client ever sent one, so every message stayed at ✓. Sending them plainly would do harm: a Beacon wakes a closed app for every deposit, and the app must then show "New message" (ADR-0210), so a receipt would announce a message that does not exist.

## Decision

1. **A quiet deposit is a second path, `POST /v1/relay/deposit-quiet`.** Request, answer and errors are those of `/v1/relay/deposit`. The Beacon stores it the same way and tells an open app, but never sends a push for it. A Home that has it advertises `om.relay.quiet.v1`. Part of relay 0.6.0, which is not released yet, so nobody updates twice.
2. **Why a path and not a mark in the request.** Shipped decoders refuse a body with an unknown key, and reading the advertised features first would cost a request. An older Beacon answers an unknown path with `not_found` and stores nothing: no false notice, and the sender knows at once.
3. **With an older Beacon the receipt follows our next message to that person.** The push for the message covers it (at most one push in 30 seconds). The quiet path is tried again after a day.
4. **Batched.** The first new message is receipted at once. What follows within 30 seconds shares the next receipt, at most 256 messages each. A receipt that does not get through is owed again and tried 5 minutes later; it never waits in the outbox, takes another route or marks a route as failing.
5. **What gets one.** A message accepted for the first time in a chat between two people. Not an edit, a reaction, a repeat, an unknown kind or anything from a blocked person; and never a receipt. It goes only to the device that wrote the message. That person's other devices keep ✓, which claims nothing false.
6. **By privacy level.** Recommended sends delivery receipts. Hardened and Maximum Privacy send none. This departs from the rule that whatever reveals something starts off (ADR-0340): the operator asked for delivery receipts to be sent, because ✓✓ is part of what a messenger is expected to show, and it says only that a device has the message.
7. **Groups send none.** The event model lets a group turn them off; one per member and message would multiply the traffic.
8. **A receipt can wait.** From 80% of the free allowance the Beacon holds quiet deposits (ADR-0356 amendment, point 2). Messages are not affected.

## Privacy

The recipient of a receipt learns that a device of ours has the message, not that anybody read it. Our provider learns nothing new. The other person's Beacon can tell a quiet deposit from another one, so it learns that a receipt came and roughly when; it could already guess that from size and timing. It learns neither the message nor the person.

## Compatibility

Older clients apply `receipt.update` already and show ✓✓. No storage migration on the Beacon; Core's record of owed receipts is additive and stays on the device.

## Verification

`crates/om-core/tests/chat_receipts.rs` (two clients: delivered, batching, an older Beacon, a failed receipt, privacy level), `infra/cloudflare-home/test/push.test.ts` and `usage.test.ts`, `packages/om-provider-http/src/provider.test.ts`.
