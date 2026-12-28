# ADR-0428 — Drafts, mute, archive, pins, stars, folders and the look follow you to your other devices

- **Status:** Accepted. Asked by the operator ("Build all the unbuilt items", Majal, 2026-12-28); the choices below are by
  the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them.
- **Date:** 2026-12-28
- **Class:** local behaviour between one account's own devices. New records on the account's own device sessions with
  their own codec (kind 14); no wire format another person reads changes.
- **Implements:** the V1 minimum of ADR-0148 and ADR-0149 for these items
  ([`MULTI_DEVICE_SYNC.md`](../docs/architecture/crypto/MULTI_DEVICE_SYNC.md)). Until now only nicknames (ADR-0215) and
  read marks (ADR-0409) did.
- **Amends:** the "on this device only" of ADR-0311 (mute), ADR-0316 (archive), ADR-0384 (pins), ADR-0385 (stars) and
  ADR-0386 (folders), each of which left this for later. **Builds on:** ADR-0156, ADR-0181, ADR-0229 section 4, ADR-0356.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`,
  `crypto_1to1`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`, ADR-0149 and the
  client specification of drafts and continuity; the constitution digest; the summaries of `discovery_first_contact`,
  `relay_reachability` and `time_ordering_events`.

## Decision

1. **What follows.** Unsent drafts, mute, archive, pinned chats, starred messages, folders, and the look (light or dark,
   and the chat wallpaper). Still on one device: "Mark as unread", notes to self, scheduled messages, text size, spacing
   and motion, and every notification setting.
2. **One record per item**, the causal register nickname records use (ADR-0149): a write says what it had seen, so all
   devices agree in any order, and a clear beats a write made without seeing it.
3. **Two drafts are both kept.** Drafts written on two devices without seeing each other are joined, one after the other,
   until a later write or a send replaces them. Words being typed are never written over: they are written down first.
4. **Names, not device ids.** A one-to-one chat is named as its nickname record is, a group by its ConversationID, a
   message by its EventID. An archive names the newest message it was made at, so a newer message brings the chat back on
   every device, as before.
5. **The record** is `{0: 14, 1: codec, 2: 1, 3: account_id, 4: [record], 5: [[key, sequence]]}` with its own 32-byte
   codec; a record is `[key, sequence, generation, logical, [[device, sequence]], value or null]` and `5` acknowledges.
   A client that does not know the codec consumes and ignores it. Both ends must be eligible devices under the verified
   account state, and a claim to have seen more than was received is cut back (ADR-0229 section 4).
6. **Quiet and sparing.** Records go as quiet deposits to the account's own devices, several in one frame, at most one
   frame in flight for a device, and unanswered ones wait longer each time (30 seconds up to 6 hours; nickname records
   now do the same). A draft is written down 2 seconds after typing stops and leaves a device at most every 10 seconds
   (ADR-0356).
7. **Drafts at the Recommended level only**, like read marks (ADR-0409): a draft going out tells the Beacon when the
   person writes. The other items go at every level, as nickname records do.
8. **Bounds.** 4096 items; a draft over 16 KiB stays on its device.
9. **Not in a backup.** A restored device republishes none of this (ADR-0149); the other devices send it what is current.

## What others can learn

- Other people: nothing.
- The person's own Beacon sees small quiet deposits between their devices after these changes, and, at Recommended, while
  they write and pause. It cannot read them.

## Not covered

- What was set before this build follows only once it is changed again (no migration; the operator is the only user).
- A draft's reply target, attachments and waiting files stay on the device that has them; only its words follow.
- A device that is off receives them when it next opens OM.
- Follow state for topics and threads (ADR-0148) waits until there is something to follow.
