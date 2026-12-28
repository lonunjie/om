# ADR-0426 — Reply threads under a group message

- **Status:** Accepted. The operator asked for every unbuilt item ("Build all the unbuilt items.", Majal, 2026-12-28); threads were the first on the list. The details below are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-28
- **Class:** product choices over frozen wire. No wire object, registry or CDDL changes: `message.create` key 5 (`thread_root_event_id`) is the W1 field.
- **Builds on:** ADR-0121 rule 7 (a thread needs `room.reply`), ADR-0412 (topics).
- **Design sources read:** in full, the documents and ADRs that the design gate lists for `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`; as summaries, `client_endpoint_distribution`, `discovery_first_contact`, `relay_reachability`, `storage_retention` and `time_ordering_events`.

## Context

The design gives a group lightweight reply threads: a view of one message and its replies inside the group, with a way
back. The wire field existed; Core refused it and no screen showed it.

## Decision

1. **One level.** A message in a thread names the thread's first message. A reply to a message that is already in a thread
   joins that thread. A thread takes the topic of its first message.
2. **Replies stay out of the group's timeline.** The first message shows how many replies it has, and how many are new.
   While a thread has new replies, a line above the messages opens the latest one.
3. **The thread view** shows the first message and its replies, with a back button to the group. What is written there
   goes into the thread. Which thread is open is a view choice: it is not saved or sent.
4. **What goes into a thread.** Text, replies, mentions, link cards, files, photos, voice and video. Polls, stickers,
   view-once messages and scheduled messages are offered outside a thread only.
5. **A reply whose first message is not on this device** (deleted here, or sent before this person joined) shows in the
   group's timeline, so no words are lost. Removing a message for everyone leaves its thread.
6. **Permission.** Sending into a thread needs `room.reply`, checked by the sender and by every receiver.

## Where did authority go?

Nowhere new. Every receiver checks the sender's capability in the group, as before.

## Consequences

- A build from before this does not show messages sent into a thread. A release note must say that everyone in a group
  needs the update before using threads.
- Following or muting one thread, a list of all threads and scheduling into a thread are not built.
- Threads are for groups only; a chat between two people has replies and no threads.
