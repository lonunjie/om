# ADR-0401 — Sharing a contact

- **Status:** Accepted by operator delegation (Majal, 2026-12-22: the first release has what people expect from other apps)
- **Date:** 2026-12-26

[`CONTACT_SHARING.md`](../docs/architecture/discovery/CONTACT_SHARING.md) and
[ADR-0033](ADR-0033-signed-contactcapsules-enable-share-contact.md) define a signed, expiring `ContactCapsule` that a contact may
pass on. The reference Core did not build it. This records how it is built.

## Decision

1. **Off by default.** Nobody can share a person's card until that person turns on "Let contacts share my contact" (Settings,
   Privacy). The setting belongs to the device it is turned on: it is not synced between a person's own devices.
2. **The record.** Turning it on publishes one reusable introduction record at the person's own Home, with the rotating tickets a
   published address uses ([ADR-0290](ADR-0290-domain-address-discovery-engineering.md), ADR-0308): 14 days, renewed when
   3 are left, and renewed after 16 requests. It has no address and is listed nowhere.
3. **The capsule** is the frozen W0 `ContactCapsule`, signed by that record's own intro identity, with the signed
   `ContactDescriptor` inside. It carries the name the person chose, where to ask, and an expiry. It has no AccountID and no
   delivery capability. Each active contact receives it, or its withdrawal, over the 1:1 session as a Core-local payload
   (kind 25). A new capsule is sent only when the record is new or the capsule is about to expire, quietly (ADR-0387) to
   those who already hold one; using up a ticket changes nothing for contacts. A contact keeps a card per sending device,
   ordered by a sequence no lower than the clock, so a restored device still moves forward.
4. **Sharing** puts the capsule in an ordinary message, in the non-critical extension `om.contact-card.v1`, with the text
   "Contact: <the subject's own name>". The sharer's nickname for them is never used. An app from before this shows the text.
   The card is shown only while the message still reads exactly that, so an edit drops it. Above Connect the app says when a
   contact already has a name that looks the same.
   The intent is the contract's `ShareContact`, which now also names the chat; only scope `full` is built.
5. **Connect** is the receiver's own press. The app asks the Home the capsule names for its current record, checks it against
   the capsule's key, and sends the same sealed `MessageRequest` an invite gets. Nothing is sent when a card arrives. An
   expired card cannot be used. The request says it came through a shared card.
6. **Taking it back.** Turning sharing off closes the record, so every card shared so far stops working at once, and contacts
   drop theirs. Blocking a contact replaces the record, so a card they hold opens nothing. Contacts already accepted are not
   affected either way. Closing the identity turns it off.

## Not built

- `ReferralAttestation` ("Introduced by Carol") and referral tokens. The request uses the public queue and the person's first-contact
  limits. (The label was built later: [ADR-0435](ADR-0435-introduced-by-on-a-shared-contact.md).)
- Sharing into a group, and sharing a card of someone who did not turn it on.

## Consequences

- A card passed on can be passed on again until it expires. The person who turned sharing on accepts requests from strangers who
  were given it, and decides each one.
- Whoever holds a card learns the name its subject chose and the address of their Home, as with an invite link. The Home holds one
  more introduction record and receives the requests; the sharer learns nothing new.
- A contact whose app is older ignores the card and cannot share it.

## Where did authority go

It stays with the subject: they sign the capsule, their own Home holds the record, and closing it needs nobody else. The sharer is
transport and gets no capability, and is no authority on who the card belongs to.
