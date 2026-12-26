# ADR-0393 — A mention mark in the chat list, muted groups included (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim.
- **Date:** 2026-12-25
- **Decided by:** the coordinating agent under the operator's delegation.
- **Builds on:** ADR-0222 (mentions; `me` flag), ADR-0311 and its group amendment (mute). Amends no audited text.
- **Scope:** `reference_client_ui`.

## Decision

1. A group row shows an "@" mark, spoken "You were mentioned", while it has a message from someone else that mentions this person and is newer than what this device has shown. It shows whether or not the group is muted, also on archived chats, and goes when the group is opened.
2. It is worked out on this device from messages already held. A removed message, an edited one (its mentions are cleared, ADR-0222 rule 4) and this person's own messages do not count. Mentions name single members; there is no mention of everyone (later added as text, [ADR-0396](ADR-0396-everyone-in-a-group.md)).
3. **Muted mention alerts are left out.** Other messengers often let a mention ring in a muted group. Here a mute stops the Beacon's content-free wake for the group's queues (ADR-0311), so this device cannot learn of a mention while OM is closed. Letting one through would need the sender to mark mentions for the Beacon, which would then learn something new, or waking for every muted message, which undoes mute. OM also has no local per-message notification to raise while it runs. Both are later decisions.

## Where did authority go?

Nowhere. The mark reads local state; no wire object, Beacon request or wake changes.
