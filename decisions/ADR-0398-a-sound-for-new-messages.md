# ADR-0398 — A sound for new messages

- **Status:** Accepted by operator delegation (Majal, 2026-12-22: the first release has what people expect from other apps)
- **Date:** 2026-12-26

## Decision

1. A short chime, made on the device with Web Audio (no sound file, no network), plays for a new message from someone
   else in a 1:1 chat or group.
2. It stays silent for muted chats, for a kind of chat turned off under Notifications, for the chat on screen, and for a
   message the person sends. At most one chime every two seconds.
3. The switch "Sound for new messages" is at the top of Settings > Notifications. Until the person chooses, it follows
   the notifications switch, so sounds are something the person turned on
   ([`HAPTIC_AND_SOUND_SEMANTICS.md`](../docs/ux-design/specs/HAPTIC_AND_SOUND_SEMANTICS.md), "user-enabled notification sounds").
4. A hidden OM whose notifications are on plays nothing itself: the system notice already sounds. Switching the sound off
   also makes that notice silent. The Android app keeps Android's own channel sound setting.
5. A browser allows sound only after a first tap or key press on the page; before that nothing plays.

## Consequences

The choice is kept in this browser only. Nothing new leaves the device. Custom sounds and a sound per chat are not built.

## Where did authority go

Nowhere. This is local presentation.
