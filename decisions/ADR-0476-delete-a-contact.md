# ADR-0476 — Delete a contact

- **Status:** Accepted: the operator approved it on 2027-01-02, asking how to delete a contact who had moved to another account. No security claim.
- **Date:** 2027-01-02
- **Builds on:** [ADR-0294](ADR-0294-delete-this-identity-engineering.md) (deletion is local; others keep their copies), [ADR-0319](ADR-0319-unblock-an-established-contact.md) (a block is carried to the account's devices) and [ADR-0429](ADR-0429-drafts-mute-archive-folders-follow-your-devices.md) (the records it travels in).
- **Design sources read:** the `client_endpoint_distribution`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization` documents and ADRs in full, most of them after a first version was written from summaries, which they did not contradict; `discovery_first_contact`, `relay_reachability` and `time_ordering_events` by summary.

## Context

A person could block or archive a contact, not remove one. The design was silent. The approved behaviour: one clear confirmation, then
the person and the chat leave this device; they are not told and keep their copy; it is not a block, and if that account writes again it
arrives as a new message request.

Erasing the record outright would break the last point. The other side keeps writing into the old session and mailbox, and a device that
has forgotten them cannot open what arrives, so it would vanish without a word.

## Decision

1. Contact details has **Delete contact**, under Block, with its own confirm that says the points below. It is not offered for a blocked
   contact, and Core refuses it (`conflict`): unblock first, so that deleting never quietly lifts a block.
2. Core removes the chat's messages and what was queued to send them (EventIDs stay as empty tombstones, so a redelivered copy stays
   gone), the draft, nickname, photo held for them, receipt and read marks, missed-call notes, per-contact call and disappearing-message
   settings, restored history of that account and the synced chat records (mute, archive, pins and the like).
3. **A stub stays**, marked removed: the keys, routes, account id and the name they chose, enough to read their next message and answer it.
   It sends nothing: to the send paths it is a blocked contact (no messages, receipts, route or key renewals, calls). It is in no list.
4. **If they write again**, the stub shows as a message request, marked unverified, with only what arrived after the deletion. Accept
   brings the chat back without the old history. Block drops what was written and keeps a normal blocked contact. Calls do not ring.
5. **Linked devices** learn it from a third value, removed, of the block record the account's devices already keep for each person.
   Concurrent changes: block wins over removed, removed over unblocked. Nothing new on the wire and no cryptographic change.
6. The confirm is the UI's own, as for clearing a chat. It carries no Core-minted nonce (ADR-0181): the act is local to the account and
   the contact can come back.

## Limits

- The removed contact gets no key or route renewals, so the old chat stops receiving once those lapse (up to 90 days). After that, coming
  back needs a new invite or address lookup.
- If your own Beacon moves, they are not told, with the same result sooner.
- Groups both are in are unchanged. The private chat cannot be used to invite them to a group, or back into one, until they are accepted.
- The stub is what is kept of them: keys, addresses, account id and their own name, on this device.
- A device linked later does not receive removed contacts, so their later messages reach only the devices that had them.
- Backup files already saved still hold the chat. Their copy, and stored files they were already given, are theirs.
- Ignoring the request is remembered on that device only.
- Notifications the operating system already shows are not cleared by this (deletion checklist item 5); not checked on any platform.

## Where did authority go?

Nowhere. It is the person's own choice over their own copy. The other person's devices, copy and account are untouched.
