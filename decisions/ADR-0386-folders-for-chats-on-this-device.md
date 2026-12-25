# ADR-0386 — Folders for chats and groups, on this device (additive)

- **Status:** Accepted (additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Decided by:** the operator asked for them for the first release, for parity with common messengers. The design names personal folders as account-private organization (ADR-0148 rule 2, [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md)).
- **Builds on:** ADR-0316 (archive) and ADR-0384 (pins), both device-local.

## Decision

1. **Folders are device-local for now.** They are sealed in the identity's own encrypted store (`ui/folders`), never sent to anyone and never in a backup. Account-private sync is later work. They change no conversation, delivery, read or notification state.
2. **A folder is a name and a list of chats.** Chats, groups and channels can be in one, and in several at once. Deleting a folder deletes no chat; it is asked once more first.
3. **Nothing shows until there is a folder.** A chat's row menu, its details and the group's page offer "Folders"; the Omnibar does too. Once there is one, the choices are above the chat list, with "All" first. It adds no row to Settings.
4. **Archive and pins keep working.** An archived chat stays in the archived list, not in a folder's view. Pinned chats come first inside a folder.
5. The chosen folder is not remembered over a restart. Stored folders are bounded (32 folders, 40 characters a name, 4,096 chats each) and checked on load; a malformed store is treated as empty.

## Consequences

- A second device of the same identity keeps its own folders until account-private sync lands.
