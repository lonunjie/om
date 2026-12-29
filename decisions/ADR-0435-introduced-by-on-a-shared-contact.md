# ADR-0435 — "Introduced by" on a shared contact

- **Status:** Accepted by operator delegation (Majal, 2026-12-28: "Build all the unbuilt items.")
- **Date:** 2026-12-29

[`CONTACT_SHARING.md`](../docs/architecture/discovery/CONTACT_SHARING.md) §3 gives a referral two parts: admission (referral
tokens) and a label (`ReferralAttestation`). [ADR-0401](ADR-0401-sharing-a-contact.md) built neither. This records how the
label is built. Admission is still not built.

## Decision

1. **Chosen for each share, off by default.** Sharing a card has a switch, "Tell <name> it's from you". Without it nothing
   about the sharer is added. Naming yourself to the card's subject reveals something to them, so it is not on by itself.
2. **The record** is the frozen W0 `ReferralAttestation` (type 13), signed by the sharer's device (role `device`, label
   `OM-REFERRAL-ATTESTATION-SIG-v1`). `capsule_digest` is `OM-CONTACT-CAPSULE-HASH-v1` over the capsule body.
   `relationship_context` is `DS-HASH("om-core:referral-context/v0", ConversationID || capsule_digest)` for the chat of the
   sharer and the subject. Only those two can compute it, and it differs for every card.
3. **Carriage.** It travels in the card's message as the non-critical extension `om.contact-referral.v1`. A person who
   connects through the card is told the subject will see who shared it, and their app puts the record inside the sealed
   `MessageRequestPayload` (key 7). The IntroGate never sees it.
4. **The label.** The subject's device shows "Introduced by <name>", using the name it shows for that contact, only when:
   the request came through its own card; the digest is one of its last four cards; the context is that of an active,
   unblocked contact; a device that contact's account lists as active signed it; and the record has not labelled another
   request before. Anything else is a request with no label. A later block or closed account removes the label.

## Limits

- The record names no receiver (the frozen shape has no field for it). Whoever was given it could hand it to one other
  person, who would be shown as introduced by the sharer if they used it first. It labels one request only, grants no
  admission and no authority, and the subject still decides.
- The label is shown on the request. It is not kept on the chat once accepted.
- The subject learns it from a signed record, which they could show to others as proof that the sharer introduced someone.

## Not built

- Referral tokens and the reserved referral capacity. The request still uses the public queue and the person's
  first-contact limits.

## Where did authority go

Nowhere. The sharer signs a statement about their own act. The subject's device alone checks it, and it opens nothing.
