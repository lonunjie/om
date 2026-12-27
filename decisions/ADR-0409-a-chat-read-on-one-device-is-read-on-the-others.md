# ADR-0409 — A chat read on one of your devices is read on the others

- **Status:** Accepted. The operator was asked whether opening a chat should also mark it read on their other devices and said "Yes, add it first" (Majal, 2026-12-27); the details are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them.
- **Date:** 2026-12-27
- **Class:** local behaviour between one account's own devices. A new record on the account's own device sessions with its own codec (kind 14); no wire format another person reads changes.
- **Amends:** ADR-0148's list of what the account-private channel carries ([`MULTI_DEVICE_SYNC.md`](../docs/architecture/crypto/MULTI_DEVICE_SYNC.md)) gains read marks. ADR-0388's `mark-conversation-seen` now also works with read receipts off. **Builds on:** ADR-0156, ADR-0387, ADR-0408.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`, `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`; the constitution digest; the summaries of `discovery_first_contact`, `provider_deployment_supply_chain`, `relay_reachability` and `time_ordering_events`.

## Context

ADR-0408 marks a chat read elsewhere only when the person replies. Looking at a message without replying left it unread,
with its notice, on their other devices.

## Decision

1. **Seen here, read everywhere.** While a chat or group is on screen in a visible window, the device tells the account's
   other devices how far it goes: the time of the newest message of theirs, as the message itself carries it.
2. **The record** is `{0: 14, 1: codec, 2: 1, 3: account_id, 4: chat key, 5: up to}`, sent only on the account's own
   device sessions. The chat key is the one nickname records use, or the group's ID. A client that does not know the codec
   consumes and ignores it. Both ends must be eligible devices under the verified account state. A time more than five
   minutes ahead of the receiving device's clock is cut back.
3. **Marks only move forward.** A later or repeated record never makes anything unread. "Mark as unread" (ADR-0384) stays
   on its device.
4. **It never rings.** The record is a quiet deposit with no loud way (unlike the copies of ADR-0408): on a Beacon that
   cannot or will not take it quietly it is not delivered that way, and nothing is lost but the mark.
5. **At most every 30 seconds** for one chat while it is being read, to spare the free allowance.
6. **Recommended level only.** Like read receipts (ADR-0388), it is sent when the person reads, so Hardened, Maximum
   Privacy and Custom send nothing. It does not depend on the read receipts switch, since it reaches nobody else.
7. A device that receives a mark counts those messages as read and, if nothing is left unread and no request waits,
   removes its "New message" notice (ADR-0408).

## What others can learn

- Other people: nothing.
- The person's own Beacon sees a small quiet deposit shortly after a message is read, so it can tell roughly when the
  person reads. With read receipts on it could already tell this.

## Not covered

- A closed phone keeps a notice it already shows until OM is opened (ADR-0408).
- A chat left open on a screen counts as read, as it does for receipts.
- Channels and notes to self keep their read marks on the device.
- A message that reaches a device late, with an earlier time than the mark, counts as read there.
