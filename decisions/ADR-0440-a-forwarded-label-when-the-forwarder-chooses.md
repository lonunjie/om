# ADR-0440 — A "Forwarded" label, when the person forwarding chooses it

- **Status:** Accepted by operator delegation (Majal, 2026-12-28: "Build all the unbuilt items."; 2026-12-29: "Keep
  building."). The choices below are by the agent under
  [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them.
- **Date:** 2026-12-29
- **Class:** one optional non-critical extension of `message.create` (additive, ADR-0119) and screens.

[`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) "Forwarding and provenance" lets a
client say "forwarded" as local or user-authored metadata, without claiming authenticated original provenance.
[ADR-0315](ADR-0315-forward-a-message-text-alone-sent-on-tap.md) rule 5 left it for later. This records how it is built.

- **Amends:** ADR-0315 rule 5.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `crypto_1to1`, `groups`,
  `identity_control_recovery`, `metadata_privacy`, `time_ordering_events` and `ux_accessibility_personalization` (the
  constitution by its digest); the summaries of `client_endpoint_distribution`, `discovery_first_contact`,
  `relay_reachability` and `storage_retention`.

## Decision

1. **Chosen for each forward, off by default.** The list of chats to forward to has a switch, "Mark as forwarded". The
   label tells the other person something about the message, so it is not on by itself (as ADR-0435 decided for
   "Introduced by").
2. **It travels as `om.forwarded.v1`**, non-critical, value `{0: 1}`, on the new `message.create` only. It names no
   source chat, message or person. An older build shows the message without the label.
3. **Everyone who gets the message sees "Forwarded"**, the person who forwarded it included.
4. **An edit ends it.** The words are then no longer the forwarded ones (EVENT_MODEL extension rule 6).
5. **It is never passed on by itself.** Forwarding a marked message again marks the copy only if the switch is on.

## What others can learn

The people in the chat learn that this message was forwarded, and only when its sender chose to say so. A Beacon learns
nothing: the extension is inside the sealed message. The label proves nothing. A sender can leave it off, or put it on
words they wrote.

## Where did authority go

Nowhere. It is the author's own statement about their own message.
