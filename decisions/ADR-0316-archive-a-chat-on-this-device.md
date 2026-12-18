# ADR-0316 — Archive a chat on this device; a new message brings it back unless the chat is muted (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** features agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) (archive is organizational view state only, local or account-private), ADR-0148 rule 2 (personal archive organization may sync account-privately), ADR-0311 (device-local mute, stored next to drafts), [`AGENT_UX_BRIEF.md`](../docs/ux-design/AGENT_UX_BRIEF.md) (say plainly when another device cannot share it).

## Context

People archive a chat to clear it out of the list without deleting anything. The baseline fixes what archive is (view state, never conversation authority) but not what happens when an archived chat gets a new message. Two common answers exist: the chat comes back to the list, or it stays archived. A chat that stays archived while someone writes to it hides messages the person may want to see, so the safer default is to bring it back, and to let mute say "keep it quiet".

## Decision

1. **Archive is device-local for now.** A one-to-one chat can be archived from its details. The choice is sealed in the identity's own encrypted store next to drafts and mute (`ui/archived`), never sent to a peer and never in a backup. It changes no conversation, delivery, read or notification state. The screen says it is for this device only. Account-private sync (ADR-0148) is later work, as for mute.
2. **What is stored.** For each archived chat, the time of its latest message when it was archived (`-1` for a chat with none). A chat is archived while its latest message is still that one. Comparing the stored value for equality, not order, means a peer's clock running behind cannot keep a new message hidden.
3. **A new message brings the chat back**, received or sent, and the stored mark is dropped. **A muted chat stays archived**, its new messages counted quietly in the archived list, and its mark follows its latest message so that unmuting does not bring it back by itself.
4. **The chat list** shows only unarchived chats and, below them, "Archived (n)" when there are any, which opens the archived list with a way back. Search and the Omnibar still find archived chats. An archived chat opens as usual.
5. **Rooms (group chats) are not offered archive yet**, as for mute.

## Consequences

- Nothing about archive reaches the network or a backup; a second device of the same identity keeps its own list until account-private sync lands.
- Stored marks are bounded (4,096 chats) and checked on load; a malformed store is treated as nothing archived.

## Amendment, 2026-12-18: archive a Room

Rooms now reach people in signed releases (ADR-0335) and can be muted (ADR-0311 amendment of the same day), so rule 5's "not yet" is taken up. Delegated under the operator's message of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").

1. **A Room can be archived the same way, on this device.** Its people sheet offers the same row ("Archive this group" and "Move back to chats"). The choice is the same `ui/archived` entry, keyed by the Room's ConversationID, with the same mark: the time of the Room's latest message when it was archived. Nothing is sent to the Room or anyone in it, nobody is told, and the person stays a member. It is personal organizational view state ([`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md)), not the Room-wide `archived` status a topic can carry under [`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../docs/architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md), which is group authority and is untouched.
2. **Rules 2 to 4 apply unchanged.** A new message in the Room, from anyone, brings it back unless the Room is muted; a muted archived Room counts quietly in "Archived (n)" and its mark follows its latest message. Archived Rooms and chats share one archived list.
3. **Limits, said plainly.** A Room notice (someone joined or left, a setting changed) is not a message and does not bring the Room back. Account-private sync stays later work, as for chats.
