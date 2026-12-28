# ADR-0418 — A scheduled message keeps its topic, its reply and the people it names

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** operator delegation 2026-12-27 (keep building the parity gaps that need no decision). Fills silence only.
- **Scope:** `groups`, `reference_client_ui`. No wire object, registry, CDDL or intent changes: the existing `SendMessage`
  and `SendMessageMentioning` intents carry it.
- **Amends:** ADR-0414 point 1 (a topic and mentions now travel, and the box offers the schedule inside a topic).
  ADR-0224 point 1 (the queue item may also hold them, and a reply).

## Decision

1. **The queue holds them as compose intent:** the group topic the words were written in, and the ranges of the text that
   name someone (ADR-0199, ADR-0222). Nothing is resolved, encrypted or addressed until the moment of sending, as before.
2. **At that moment the client resolves them again.** Someone who has left the group is no longer named; the words still
   go. In a one-to-one chat only the other person can be named, as for a message sent at once. An archived topic still
   takes the message, as any other late message does.
3. **The person can see and change it.** A held message of a group shows its topic. Taking it back to edit opens that
   topic and remembers who was named.
4. **A reply is held as the id of the message answered, never its words** (added 2026-12-28), so deleting that message
   leaves no copy in the queue. Taking the item back to edit starts the reply again if the message is still there. If the
   send is refused when the time comes and the item answers a message, it is tried once more without the reply, so the
   words still go when the original has been deleted.
5. **Still no files.**

## Where did authority go?

Nowhere new. The sending device checks who is still a member at the moment of release, and every receiver checks mentions
and topic placement as for any group message.
