# ADR-0319 — Block and unblock an established contact from their details (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** features agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) (block is core user-safety behaviour, local or account policy), ADR-0158 section 9 (a blocked person gets no local signalling: the pair's LAN seed is destroyed), ADR-0181 (Core-issued confirmation for `BlockPerson`), ADR-0295 (left "block and unblock for an established contact" open, so Report in a contact's details did not block).

## Context

Core could already block an established contact (`BlockPerson`, local scope): their events are acknowledged and dropped, nothing can be sent to them, calls and recovery help stop, and the pair's LAN seed is destroyed. But no screen offered it, and nothing could undo it, so ADR-0295 kept blocking to message requests.

## Decision

1. **Block in a contact's details.** The contact sheet has a Block section. Pressing Block asks once in place; the second press runs `BlockPerson` (local scope) with the Core-issued confirmation, as on a message request. The person is not told.
2. **`UnblockPerson { person_id }`.** It clears the block on a relationship this profile blocked; anything else is `not_found`. Unblocking is reversible by blocking again and opens no new channel, so it needs no Core confirmation and the sheet does not ask.
3. **What unblocking does not restore.** Messages the person sent while blocked were dropped on arrival and do not come back; the copy says so before blocking and beside Unblock. The LAN seed destroyed at block stays destroyed, so "find each other on the same network" stays unavailable for this contact; delivery through their Home is unaffected (the same outcome as ADR-0268 item 2). A dropped message request leaves no person to unblock, and its intro key stays refused (ADR-0295).
4. **The view says it.** `ConversationSummary.blocked` (omitted when false) lets the conversation show "You blocked this person" above the timeline and the sheet show Unblock.

## Consequences

- Report in a contact's details still does not block; Block now sits beside it.
- Not built: provider-scope block, blocking from the chat list, and syncing a block to the account's other devices.
