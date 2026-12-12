# Room topics and moderator removal carried in the Room (ADR-0303 slice 1)

Date: 2026-12-12. Scope: `communities_publications` over `groups`. Engineering builds only (`scope-engines`, ADR-0268); release
builds refuse every new intent with `not_in_this_build` and drop the new event kinds as before. No security claim.

## What was built

- **Sending.** Six Room intents: create a topic, rename it, change its status, post a text in a topic, move a message into or
  out of a topic, and remove another member's message (`moderation.redact`). Each sends the frozen W1 body (kinds 7 and
  11 to 14, `message.create` key 6) as an MLS application message to the Room, after the same send checks as any Room
  message and the capability the operation needs.
- **Receiving.** The Room path decodes with the W0 registry, which keeps these bodies opaque, so each body is also
  held to its frozen W1 struct (no unknown key, every size and range bound). The sender is what MLS and the Room
  directory say, never what the event claims; its Room capabilities decide. Topics use the existing pure reducer (`room_topics`): `room.create_topic` to create, the topic's creator or
  `room.manage_topics` to rename or change status, the message's author (still holding `room.post`) or
  `room.manage_topics` to move. A removal needs `room.redact_others`, may not target the remover's own message (that is a
  delete), and may not be older than its target. A removed message stays listed as removed with its text, mentions,
  reactions, poll and attachment secrets gone.
- **State.** Each Room keeps its accepted topic operations (`group_topic_log`, at most 4096) with the capabilities the
  sender held when each was accepted; the reducer is rebuilt from them, so a restart, a replay or another device reaches
  the same topics. The record is additive: older saved accounts load unchanged.
- **Roles.** In an engineering build a new Room's Admin role also holds the two W3 topic capabilities; members do not.
- **Queries.** `topics` lists the Room's topics with whether the person may manage each; a Room message carries
  `topicId` and `redacted`. The Core-wasm JSON bridge and the platform types carry all of it.
- **Event ids.** The topic reducer's message and event ids are now 16 bytes, as on the wire (common.cddl `event-id`); they
  were 32 before, which no real event could fill.

## Evidence

- `crates/om-core/tests/groups_flow.rs`, four devices on three accounts through the group flow:
  - every device sees the same topic, the same placement, the same rename and status, and the same move out again;
  - a plain member's create, rename and move of someone else's message are refused before sending;
  - a moderator's removal reaches every device, an edit afterwards is refused, and a moderator cannot remove their own;
  - a member who grants itself both capabilities in its own copy of the Room has its topic and removal dropped
    `sender_not_authorized` by every other device, which keep their state.
- A unit test in `groups/flow/topics.rs` refuses an unknown key, a short id, an empty or too long title, a status out of
  range and a too long removal reason.
- `crates/om-core/tests/room_topics.rs` and the scope bridge tests pass with 16-byte ids.

## Still open

- A topic operation that arrives before the topic or message it names is refused, not held; the held-mutation queue
  covers only edit, delete and reaction. Room messages from one sender arrive in order, so this needs two senders racing.
- Authority is read from the Room's current state, as for every Room event in this engine, which keeps no older epoch
  window. A message sent at an epoch the receiver has not merged is refused `wrong_epoch` before it reaches this code.
- Forum and announcement modes have no Room setting yet; every Room is in chat mode.
- Pins and the rest of moderation follow the same path later. Slices 2 to 4 of ADR-0303 remain.
- Unrelated and already failing on `main` before this change: `removing_a_member_from_the_room_takes_it_out_of_the_call`
  (group calls).
