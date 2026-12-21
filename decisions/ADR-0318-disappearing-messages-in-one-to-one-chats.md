# ADR-0318 — Disappearing messages in 1:1 chats: the timer follows the newest message, backups leave them out (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims". Disappearing messages are retention control, not DRM.
- **Date:** 2026-12-14
- **Decided by:** features agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** [`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) "Expiry" (envelope key 12 is the canonical timer; 1:1 W0 has no shared timer state and a client may show the peer's timer as inferred), [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) (disappearing messages row), [`DISAPPEARING_MESSAGES_AND_RETENTION.md`](../docs/architecture/storage/DISAPPEARING_MESSAGES_AND_RETENTION.md) (sections 2, 4, 5 and 6), ADR-0126 rule 9, ADR-0174 rule 3, ADR-0315 (forwarding refuses disappearing content).

## Context

Core already classified a received message with an expiry as disappearing, and forwarding already refused one, but nothing set a timer, nothing deleted on time, and the history backup still wrote such messages. The 1:1 protocol (W0) has no shared timer: each sender's `expiry` is the only carrier. People still expect one setting per chat that both sides see.

## Decision

1. **Timers offered.** Off, 5 minutes, 1 hour, 8 hours, 1 day, 1 week and 4 weeks. `SetDisappearingTimer` refuses any other value. Only an active, unblocked 1:1 chat has a timer. Rooms keep `room.set_disappearing_timer` and are not changed here.
2. **Sending.** While a timer is on, each new message carries `expiry` = send time + timer (wall-clock seconds), fixed at compose and kept when attachments complete the bytes. Nothing extends it.
3. **The setting follows the newest message.** A chat keeps its timer and the EventClock time that set it. A local change is stamped with the chat's next clock value. A `message.create` from the other person, or from one of our own devices, whose clock time is newer sets the timer it implies: its `expiry` less its send time, snapped to the nearest offered timer, or off when it carries no `expiry`. So both people and all their devices converge on the latest choice, without a new event kind. The other person sees a change with the next message. This is display and send policy only; it never decides what anyone else keeps.
4. **Deleting.** Every device deletes at `min(expiry, receipt + expires_after)`. Content that arrives already expired is deleted on arrival. Core sweeps on every inbound batch and intent; a screen hides an item the moment its time passes. A deleted message stays as a tombstone (id and digest, no text, files, place, reply or mentions), so a second or late copy cannot bring it back; dropping the attachment references forgets the content keys.
5. **Backups.** The history backup writes no disappearing or view-once message (section 4's default), so no restore can bring one back. The backup format is unchanged.
6. **Forwarding** stays refused for disappearing and view-once messages (ADR-0315).

## Consequences

- A peer on a build without timers sends messages with no `expiry`, which turns the timer off for both on the next such message. That is the honest reading of W0: what the newest message says is the timer in force.
- A change made with no message after it is not seen by the other person, and two changes in flight at once resolve by clock time. The contact sheet says they see it with the next message.
- Tests: `crates/om-core/tests/chat_disappearing.rs`; `packages/om-ui/src/conversations/disappearing.test.tsx`.

## Amendment, 2026-12-18: a line in the chat where the timer changes

The 1:1 timer reaches the other person only with the next message (rule 3), so a change was shown nowhere in the chat itself. [`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) "Expiry" already allows a client to show the peer's timer as inferred from the events it receives; this takes that up. Delegated under the operator's message of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").

1. **Core keeps the timer each message implies.** A stored message keeps `timer_s`: the timer rule 3 reads from it (its `expiry` less its send time, snapped to an offered timer), or the sender's timer at compose for our own. It is kept apart from the deletion time, which a receipt-time `expires_after` can shorten. A message stored before this change falls back to its deletion time less its send time, snapped the same way.
2. **The view carries it.** Each timeline item has `timerS`, omitted when the message carries no `expiry`. No wire, event kind, key or backup format changes.
3. **The line.** Before the first shown message whose timer differs from the shown message before it (nothing before the first counts as off), the chat says "From here, messages disappear after 1 hour." or "From here, messages no longer disappear." It says what the messages carry, not who changed the setting: two changes in flight resolve by clock time (rule 3) while the chat is in arrival order, and an earlier message may already be gone. The line is worked out from what is still on screen, so it moves when a message disappears.
4. **Still not done:** Rooms (the shared GroupControlState timer would give a real change event there), and a line for a local change that no message has carried yet (the banner at the top already shows the setting in force).

Tests: `crates/om-core/tests/chat_disappearing.rs` (`each_message_says_the_timer_it_implies_on_both_sides`); `packages/om-ui/src/conversations/disappearing.test.tsx` ("says in the chat where the timer…", "a message sent with the timer on carries it").

## Amendment, 2026-12-21: Rooms

Rooms already carried the shared setting ([`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) "Expiry", groups: `GroupControlState.policy.disappearing_timer`, changed under `room.set_disappearing_timer`, which the Admin role holds and the Member role does not), and every change of a Room setting was already a notice naming who made it (ADR-0189 section 3). Nothing set `expiry` from it, nothing deleted on time, and the Room page only read it. This builds what that text specifies; it adds no wire, event kind or capability. Delegated under the operator's messages of 2026-12-14 and 2026-12-21 ("infer the answers from the constitution and everything you have learned from me").

1. **Sending.** While the Room timer is on, a new `message.create` or poll carries `expiry` = send time + timer, fixed at compose (the timer in force at the sending epoch). Edits, reactions and votes act on content and carry none. An outbox frame re-encrypted after an epoch move keeps its bytes, and so its `expiry`.
2. **Receiving.** A device deletes Room content at the sender's `expiry`, bounded by its own receipt plus the Room timer in force when the content arrives (the "may additionally bound" of EVENT_MODEL, taken up, so a message from a client that set no `expiry` still goes). It never keeps content past `expiry`. Content that arrives already past its time is kept only as a tombstone.
3. **Deleting.** As rule 4: the record stays with no text, reply, mentions, reactions or poll, and the attachment reference (the content key) is dropped. It is not listed, not even as removed by a moderator. Core sweeps at every group step and with its own sweep; a screen hides an item the moment its `expiresAt` passes.
4. **Who changes it.** Unchanged: whoever holds `room.set_disappearing_timer`. This device offers the same timers as a 1:1 chat (rule 1) and refuses another value from its own screen (`bad_timer`); a value another client set is shown and honoured. Turning the timer off or making it longer is a loosening (ADR-0189 section 3), so it is named and confirmed first and marked "Less strict" in the chat.
5. **The line.** The notice of a timer change reads "<name> set messages to disappear after 1 hour" or "<name> turned off disappearing messages" (one line, no full stop). Unlike the 1:1 line (amendment of 2026-12-18), it can name who, because a Room change is a committed event of its own.
6. **Backups.** No backup writes Room messages today, and the GroupHistoryBundle design already leaves out expired disappearing content ([`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md)).

Tests: `crates/om-core/tests/groups_flow.rs` (`a_room_timer_is_set_by_an_admin_said_with_who_and_new_messages_disappear`, `room_content_past_its_time_on_arrival_is_never_shown`); `packages/om-ui/src/groups/groups.test.tsx` ("disappearing messages: an admin picks the Room timer…", registry case).
