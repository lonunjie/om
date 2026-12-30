# ADR-UIUX-0027 — Choices about many things get a blanket setting and a per-item one

**Status:** Accepted (operator, 2026-12-30: "Make it per channel and global. We want blanket as well as ganular control.
Put that in the design guidelines."). UI/UX track; it changes no Core authority, protocol or wire format.

## Decision

1. **A choice that applies to each of many things** (channels, chats, groups, places) is offered twice: one setting for
   all of them, and the same choice on each thing.
2. **The thing's own choice has three values:** use my setting (showing what that is), on, off. It starts at "use my
   setting".
3. **The blanket setting never overwrites** a thing's own choice.
4. **Consent is not weakened.** Where turning something on reveals something to others, both start off, and turning on
   either one says what is revealed first (ADR-0365 amendment 2026-12-30).
5. The blanket setting is registered like any setting (ADR-UIUX-0019) at its tier; the per-item choice lives on the
   thing's own info screen, never as a row per item in Settings.
