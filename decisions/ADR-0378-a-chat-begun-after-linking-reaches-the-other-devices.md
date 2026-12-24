# ADR-0378 — A chat begun after linking reaches the other devices

- **Status:** Accepted for engineering for sections 1 to 4 (additive; no frozen object changed). Section 5 was an open question; it is decided by [ADR-0380](ADR-0380-a-persons-other-device-joins-their-groups.md).
- **Amended by:** [ADR-0380](ADR-0380-a-persons-other-device-joins-their-groups.md) (section 5: option A).
- **Date:** 2026-12-24
- **Decided by:** the agent, within the job scope set by the operator: every linked device gets new chats and their messages, and the authority rules stay as they are.
- **Class:** `additive_noncritical_extension` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)). One optional field in the device-link approval, one optional field in a device's introduction, one new in-session payload kind between an account's own devices.
- **Builds on:** ADR-0149, ADR-0156, ADR-0157, ADR-0193, ADR-0195, ADR-0215, ADR-0302, ADR-0350, ADR-0374, ADR-0377.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `crypto_1to1`, `identity_control_recovery` and `metadata_privacy`; the summaries of `discovery_first_contact`, `groups`, `relay_reachability` and `time_ordering_events`; ADR-0148 and ADR-0149. Read in part: ADR-0374. Not read in full: ADR-0192, 0193, 0207 and 0302.

## Context

Two linked devices each showed the chats from before the link. A chat begun on one of them later never appeared on the other. A Core test reproduced it in both directions.

The cause: a chat reached another device in one place only, the list of chats inside the link approval. Nothing handed over a chat that came later. [`MULTI_DEVICE_SYNC.md`](../docs/architecture/crypto/MULTI_DEVICE_SYNC.md) says that a sender delivers to every eligible device, and that there is no master phone. It does not say which device tells the others about a new chat, or how.

Two more faults were behind it:

- Two devices linked before the account had any chat could not reach each other at all. Their messages to each other travelled only in the sessions and routes of a shared chat.
- A device that joined a chat whose routes had changed since it began waited for good, because it had never seen the earlier signed versions of the routes.

## Decision

### 1. Who owes what

**A device owes every other eligible device of the account each chat it holds, until it knows that device's routes in that chat.** It does not matter which device began the chat. No device is special, and the rule covers a third device in the same way.

### 2. A lane between the account's own devices

The devices of an account share one record that is not a chat: the lane. Each device gives it its own mailbox and signed routes, as in a chat. It carries control messages only. It is never listed, and an event or a call in it is ignored.

- A device opens the lane when it first shows a link. The approval gains optional key 15 with the lane and the approving device's introduction into it. It is sealed like the rest of the approval. The approval binding does not cover it, and need not: the routes in it are checked against the account's signed state.
- Each device introduces itself to the others in the lane and repeats that until it is answered.
- Without a mailbox to spare, the link goes on without the lane, and the devices use the chats they share, as before.

This also lets an enrollment notice (ADR-0193) reach a device that shares no chat.

### 3. The handover

A chat is handed over in a new in-session payload, kind 24, with its own codec id and major version 1. It is taken only from another device of the same account. An older app ignores it.

- **Offer:** the same record the link approval already carries for each chat (the contact's signed state, its routes and where its keys are fetched), and the sender's introduction. No messages, no message keys and nothing private to one device are in it.
- **Taken:** the other device opens its own mailbox in the chat and answers with its introduction. The first device then tells all of the contact's devices, by the existing account update.
- An offer without an answer is repeated after 30 seconds, then after twice as long each time, up to 6 hours. At most four chats are offered to one device in one pass.
- An introduction gains optional field 5: the earlier bodies of its signed routes. Each is linked by hash to the signed version, so a wrong one is refused.

It is a kind of its own because the preference records (ADR-0215) must never carry a provider capability, and a handover carries the contact's.

Messages from before the handover come as history does today. A message that a device sent or received while the other was not in the chat yet waits for it and follows.

### 4. What it does not change

- **Authority.** Both sides check that the other is an active, not quarantined device in the account's verified state, when they send and again when they receive. The contact accepts the new device only because that same signed state lists it.
- **Removal.** A removed device gets no new chat and no new message, and what still waited to be sent to it is dropped. It keeps what it already had.
- **Blocking.** A chat with a person who is blocked on the receiving device is not taken there. A blocked, closed or recovering chat is not offered.
- **What a Beacon sees.** Each device of an account with linked devices has one more mailbox. It looks like the mailbox of a chat. As with a chat, a Beacon that serves several of the devices can guess from timing that they belong together.

### 5. Open: groups

> **Decided since** by [ADR-0380](ADR-0380-a-persons-other-device-joins-their-groups.md): option A. The text below is the question as it stood.

A group still appears only on the device that made or joined it, whether that was before or after the link. Nothing is built for it here.

The design does say who decides: a member's new authorized device joins without approval by default, and a group may ask for an administrator's approval instead ([`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md), "New device for an existing group member"). Two things stand in the way:

- The Core accepts the group change `device.add` only for a device that came back through a recovery (ADR-0207), added by someone who may invite. Accepting it for any member's own device changes which group changes are valid. An app that does not know the new rule refuses the change, and the group splits between old and new versions.
- A ruling of 2026-11-18 (D153) says that a device ignores a group invitation or answer copied to it by another device of the account.

| Option | What it means | Cost |
|---|---|---|
| A. The member's own device adds the other one | Follows the design text. The device already in the group commits `device.add`; a group that asks for approval waits for an administrator | A new rule for every member's app, so the group must first know that all of them have it. Replaces D153 for this case |
| B. An administrator's device adds it | Close to what ADR-0207 already allows | Waits until an administrator is online; not what the default says; still a new rule for every app |
| C. Leave it | The state today | Groups on one device only |

**Recommendation: A, as a job of its own, after a ruling on D153 and on how a group learns that every member has the new rule.**

## Limits

- Both devices need this version. A device linked earlier gets the missing chats after both are updated, if the two share at least one chat.
- **Two devices linked earlier that share no chat have no way to reach each other.** Remove one and link it again.
- A person blocked on one device is not blocked on the others by this.
- An older app cannot open a profile that already holds a lane. Going back to an older version is not supported.

## Tests

`crates/om-core/tests/device_new_chats.rs`: both directions; devices linked before any chat; a message sent while the other device is away; a lost handover; three devices; changed routes; a removed device; a blocked person. `device_new_chats_no_lane.rs`: devices linked by an earlier version. `device_notice.rs`: an enrollment notice in the lane.
