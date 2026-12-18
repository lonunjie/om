# Room archive, 2026-12-18

Picked because it was the first follow-up both open handoffs name ([`2026-12-12-features.md`](2026-12-12-features.md) step 2 and
[`2026-12-18-room-mute.md`](2026-12-18-room-mute.md) "Still open"), Rooms now reach people in signed releases (ADR-0335), and a busy group is the chat
people most want out of the list. It needed nothing from the owner and no Core, wire or key change: the chat list already
carries Rooms with their latest message time, so the shared archive rules apply as they are.

Design sources read: ADR-0316 (whole), ADR-0311 and its 2026-12-18 Room amendment, the archive row of
[`MESSENGER_BASELINE_V1.md`](../architecture/events/MESSENGER_BASELINE_V1.md), ADR-0148 rule 2, the account-private line of [`AGENT_UX_BRIEF.md`](../ux-design/AGENT_UX_BRIEF.md), and the topic `status` field of
[`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md) (to keep personal archive apart from Room-wide topic archival). Not read:
the other documents `design_gate.py needs` lists for the client, discovery, relay and UX domains.

## Done

- UI: "Archive this group" in the Room's people sheet (`GroupMembers` `archive`, passed through `GroupChat`), reusing
  `ArchiveRow`. The web Shell's `archiveFor` no longer skips Rooms. Test: `packages/om-ui/src/groups/groups.test.tsx`
  ("archive (ADR-0316 amendment)").
- ADR-0316 amendment of 2026-12-18.

## Still open

- A web Shell test with real wasm Cores that an archived Room leaves the list and comes back on a new message (batched
  pre-release run).
- If reading a Room's messages fails for a moment (a stale context while switching identity), its row shows no latest
  message and the archive mark is dropped, so the Room comes back once. Chats do not have this, because their list waits
  until it is ready.
- A Room notice does not bring an archived Room back (by design, said in the amendment).
- Account-private sync of archive and mute (ADR-0148); a list-row or swipe shortcut; topic and thread mute.
