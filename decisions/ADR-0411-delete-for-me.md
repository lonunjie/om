# ADR-0411 — Delete for me, and clear a chat (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-27
- **Decided by:** features agent under the operator's delegation of 2026-12-11 and of 2026-12-14, on the parity gap list of [`2026-12-27-state-for-the-next-agent.md`](../docs/handoff/2026-12-27-state-for-the-next-agent.md).
- **Builds on:** [`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) ("Delete for me" is local state, not a network event), [`LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS.md`](../docs/architecture/storage/LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS.md) "Deletion closure", [`ACTION_TO_CORE_INTENT_MAP.md`](../docs/architecture/ux/ACTION_TO_CORE_INTENT_MAP.md) row `delete-message`.

## Decision

1. **Two Core intents:** `DeleteForMe { conversationId, messageIds }` (1 to 100, all or none) and `ClearChat { conversationId }`, for chats and groups. Nothing is sent.
2. **What goes:** the words, files and file keys, reply link, mentions, reactions and cards, from the timeline, search, backups and history handed to another device. An empty tombstone keeps the EventID, so a late copy or edit cannot bring the message back.
3. **What stays (`conflict`):** a message of ours still on its way out, because removing it here would look like taking it back, and a live location still being shared, which is stopped first. Clear chat leaves these.
4. **This device only.** Your other devices keep their copies (EVENT_MODEL "Local-only state").
5. **One Delete, two scopes.** The control asks: "Delete for me", and "Delete for everyone" where that is allowed. Chat and group info offer "Clear chat". The chat stays in the list; Archive removes it from view.

## Where did authority go?

Nowhere. A person removes their own local copy.

## Consequences

- A recipient, or another device of the sender, may still hold the message.
- Several messages can be picked (a message's menu, or chat and group info) and forwarded in order or deleted for me, up to 30 at a time.
