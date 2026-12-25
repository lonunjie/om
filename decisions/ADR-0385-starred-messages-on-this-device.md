# ADR-0385 — Starred messages, on this device (additive)

- **Status:** Accepted (additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Decided by:** the operator asked for it for the first release, for parity with common messengers. The design names it as the personal bookmark ([`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md), local state), apart from a shared pin.
- **Builds on:** ADR-0148 (a personal bookmark is private and may later sync account-privately), ADR-0316 (archive) and ADR-0384 (pins), both device-local.

## Decision

1. **A star is device-local for now.** It is sealed in the identity's own encrypted store (`ui/starred`), never sent to anyone and never in a backup. Account-private sync is later work. It changes no conversation, delivery, read, expiry or notification state.
2. **A star is a pointer, never a copy.** It holds the chat's id and the message's id. The list reads each message as it is now and keeps none of its text. A message that was deleted, removed by an admin or has expired is therefore not listed, and no text of it is left behind by starring. The pointer itself may stay in the store; it names nothing that can be shown.
3. **Where it is offered.** With the other actions of a message, in 1:1 chats and groups: beside the message, and in the message options on a touch screen. A starred message shows a small star. A view-once message and a removed message are offered none.
4. **The list.** "Starred messages" is below the chat list once something is starred, and in the Omnibar. It shows the newest first, opens the chat at the message, and can remove a star. It adds no row to Settings.
5. Stored stars are bounded (4,096) and checked on load; a malformed store is treated as empty.

## Consequences

- A second device of the same identity keeps its own stars until account-private sync lands.
- A star on a message of a chat that is no longer listed is not shown.
