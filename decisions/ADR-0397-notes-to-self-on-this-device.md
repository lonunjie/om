# ADR-0397 — Notes to self, on this device (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-26
- **Decided by:** the coordinating agent under the operator's delegation; the operator asked for the everyday features other messengers have.
- **Builds on:** ADR-0385 (starred messages, sealed on this device). Amends no audited text. [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) does not list notes to self.
- **Scope:** `reference_client_ui`.

## Decision

1. **Notes are not a chat.** A note is words a person keeps for themselves. It has no ConversationID or event, is never sent, and changes no delivery, notification or group state.
2. **On this device only, for now.** The list is sealed in the identity's own encrypted store (`ui/notes`). It is not synced to the person's other devices and not in a backup, and the screen says so. Account-private sync needs its own design: the lane between a person's own devices holds no conversation (ADR-0378).
3. **Text only.** Up to 1,000 notes of up to 8,000 characters. A note can be copied, and is deleted after a second press.
4. **Where it is offered.** Below the chat list and in the Omnibar. Unsent words are kept as a draft. It adds no row to Settings.

## Consequences

- A person who loses this device, or clears this browser's data, loses these notes.
