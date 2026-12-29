# ADR-0315 — Forward a message: the text alone, sent on the tap that picks the chat (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** features agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) "Forwarding and provenance", [`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) "Forwarding is new authorship", ADR-0128 rule 20 (a forward drops the mention set), [`ACTION_TO_CORE_INTENT_MAP.md`](../docs/architecture/ux/ACTION_TO_CORE_INTENT_MAP.md) row `forward-message`.

## Context

The baseline already says what a forward is: a new `message.create` authored by the forwarder, carrying none of the source's ConversationID, EventID, author, transcript or mention set, with copied media sealed again for the destination. The action map names the Core intent `CreateForwardComposeIntent(source, destination)` without fixing its shape or when it sends. This ADR fixes those two things for the first build and says what is left out.

## Decision

1. **The Core intent is `ForwardMessage { sourceConversationId, messageId, conversationId }`.** The UI passes ids only; Core reads the source text from its own copy, so the UI never assembles the forwarded content and cannot add provenance. This is the `forward-message` row of the action map under a concrete name.
2. **The tap that picks the destination chat sends it.** The picker lists the other active one-to-one chats by the name the person sees; one tap is the person's choice of destination and content, like Send. There is no separate compose step in this build; the person can still copy and write a new message.
3. **Only the text travels.** Core composes exactly as for a typed message in the destination: no `reply_to`, no mention set (labels stay as plain text, ADR-0128 rule 20) and nothing naming the source chat, message or author. The new message gets its own EventID and clock.
4. **Not forwarded in this build:** a message with attachments, a place or a sticker (its media would have to be fetched and sealed again for the destination; Core refuses with `invalid` and the UI offers no Forward on it), and a disappearing or view-once message (it never outlives its own terms in another chat). Group chats as source or destination come later, through the groups path. Files are forwarded since ADR-0410, and groups since ADR-0368.
5. **No "forwarded" label yet.** The baseline allows a local, non-authenticated "forwarded" cue; it is left for later so no new stored field is added now. (Built since: ADR-0440.)

## Where did authority go?

Nowhere new. The forwarder is the author of the new message, as for any message they type; the source author gets no attribution and no signal. Core alone reads the source and decides whether it can be forwarded.

## Consequences

- Media forwarding, group forwarding and the local "forwarded" cue are follow-up work; the features handoff lists them.
