# ADR-0311 — Mute a chat on this device, and stop closed-app alerts for it (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-12
- **Decided by:** features agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-12 ("Complete as many as you can autonomously. Make the best decisions to reach our goal for this messaging app.").
- **Builds on:** ADR-0088 and [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) (mute is local or account-private UX, not Room authority), ADR-0148 rule 2 (mute may sync account-privately), ADR-0210 (closed-app alerts are empty pushes per mailbox), ADR-0215 (account-private records on sibling sessions), ADR-0224 (device-local scheduled send).

## Context

People mute a busy chat so it stops interrupting them. In OM the one interruption is the alert shown while OM is closed (ADR-0210): the person's Home sends an empty push to the browser for a mailbox when something arrives and nobody is connected, and the service worker shows one generic notice that names no chat. So a mute that only changes the chat list would not stop the thing people mute for. The Home sends those pushes per mailbox, and each one-to-one relationship has its own mailboxes (`Relationship.my_boxes`), so the device can ask its Home not to wake it for one chat.

## Decision

1. **Mute is device-local for now.** A chat can be muted for 8 hours, for a week, or until it is turned back on. The choice is sealed in the identity's own encrypted store next to drafts (`ui/muted`), never sent to a peer and never in a backup. A muted chat still receives every message; mute changes no conversation state, no delivery and no read state. Account-private sync of mute (ADR-0148, through ADR-0215-style records) is later work, and the screen says plainly that the choice is for this device.
2. **Closed-app alerts stop for a muted chat.** Core answers a new query, `GetConversationMailboxes`, with the mailboxes this install polls for the given one-to-one chats (every open entry of `my_boxes`, and `my_mailbox`). The web host asks it for the muted chats and hands the set to the push client, which removes this device's push registration from those mailboxes at the main Home and skips them when it registers again or opens a mailbox. When a mute ends or is turned off, the device registers for those mailboxes again. The Home learns only that this device no longer wants wakes for some of the mailboxes it already holds; it learns no chat, name or content.
3. **The list stays calm.** A muted chat shows a small muted mark, and its unread count is drawn quietly. It keeps its place in the list and its unread count.
4. **Rooms later.** Group mailboxes are not separate per Room in every case, and Rooms are hidden in releases (ADR-0301), so mute is offered on one-to-one chats only. A Room mute follows when Rooms ship.

## Consequences

- A muted chat stays muted on this device after a reload or a lock, and ends by itself at the chosen time.
- Another device of the same person still alerts for that chat until account-private sync of mute exists.
- If the Home cannot be reached when a chat is muted, an alert may still come for it until the next registration; the next start applies the mute.

## Amendment, 2026-12-18: mute a Room

Rooms now reach people in signed releases (ADR-0335), so rule 4's "Rooms later" is taken up. Delegated under the operator's message of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").

1. **A Room can be muted the same way, on this device.** The people sheet of a Room offers the same three choices and Unmute ("Mute this group"). The choice is the same `ui/muted` entry, keyed by the Room's ConversationID; nothing is sent to the Room or to anyone in it, and nobody in it is told. It is a notification preference, not Room authority ([`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md); [`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../docs/architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md), "Follow, mute and notification state").
2. **Closed-app alerts stop through the Room's own queues.** Each receiving device has a dedicated queue per Room route (ADR-0214), so `GetConversationMailboxes` answers a Room's id with the mailbox of every route this device still holds for that Room, retired routes in their overlap included. It never names the relationship mailboxes that carry Welcomes and lane events, so muting a Room does not quiet any one-to-one chat. The push client is unchanged.
3. **Limits, said plainly.** When a Room route is replaced, the new queue is registered for wakes when it is opened, and the mute is applied to it again at the next change of the muted set or the next start, as for a one-to-one chat whose boxes rotate. Topic and thread mute (the same document) remain later work.
