# ADR-0384 — Pin a chat and mark it unread, on this device (additive)

- **Status:** Accepted (additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Decided by:** the operator asked for both for the first release, for parity with common messengers. The design names pins (ADR-0148 rule 2, [`NAVIGATION_AND_OMNIBAR.md`](../docs/architecture/ux/NAVIGATION_AND_OMNIBAR.md)) and is silent on marking a chat unread.
- **Builds on:** ADR-0148 rule 2 (personal pins may sync account-privately), ADR-0311 (mute) and ADR-0316 (archive), both device-local.

## Decision

1. **Both are device-local for now.** They are sealed in the identity's own encrypted store (`ui/pinned`, `ui/unread`), like mute and archive, never sent to anyone and never in a backup. Account-private sync is later work, as for those. They change no conversation, delivery, read or notification state.
2. **Pin.** Pinned chats and groups come first in the chat list (and in the archived list, if archived), each part in its usual order. A row shows a small pin mark. A pin stays until it is removed.
3. **Mark as unread.** A row the person marked shows the unread style and, when there is no count of new messages, a dot. It is not offered while there are new messages. Opening the chat clears it; so does "Mark as read". Marking a chat tells nobody, and clearing the mark is not a read receipt.
4. **How to reach them.** On the chat row: right click, press and hold, the menu key or Shift+F10. The chat's details and the group's page also offer both, so no gesture is the only way. Marking unread there leaves the chat.
5. Stored marks are bounded (4,096 chats each) and checked on load; a malformed store is treated as empty.

## Consequences

- A second device of the same identity keeps its own marks until account-private sync lands.
