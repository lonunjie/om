# ADR-UIUX-0028 — Phone-test fixes, a livelier voice and a small burst at good moments

**Status:** Accepted (operator, 2026-12-30, from testing the Android app: "make all our wordings fun and modern, but still
understandable. i also like the party like pops or flow that telegram or google have"). UI/UX track; it changes no Core
authority, protocol or wire format. The delete-all choice for Beacons is [`ADR-0452`](../../../decisions/ADR-0452-delete-every-beacon-and-start-new.md).

## Voice

1. Everyday moments (first run, invites, empty lists, confirmations) sound friendly and modern: contractions, a little energy,
   an invitation to do the next thing. Still short, still plain enough to translate, no full stop on headlines or buttons.
2. Errors, warnings, security, permissions, recovery, deletion and money stay calm and exact. Fun never touches them.

## The burst

1. A short burst of OM's own rings and dots at three moments: setup is done, a new friend's chat becomes active, a group is
   joined. It is OM's art, not a copy of another app's.
2. Decoration only: hidden from screen readers, takes no taps, delays nothing, never the only sign that something happened.
3. Still under Less motion and the Focus feel; a few more pieces under Playful.
4. Never for a restore or an import, where several chats arrive at once.

## Fixes from the phone test

- **Waiting screen:** the changing line is big and first; the real step is small under it.
- **Invite links** are not written out after Copy or Share; they show only if copying failed, so the person can copy by hand.
  Where the device can share, the main action shares; the Android app provides its share sheet to the page.
- **Profile photo:** the person moves and zooms the picture inside the circle before it is used.
- **Name screen:** the button is **Let's chat**, with one line saying the device may ask to confirm.
- **Several Beacons:** one card each, newest first, with what happens to it.
- **Android:** the page is kept clear of the status bar, the navigation bar and the keyboard.
- **Layout:** blocks share one edge, unrelated things have room, a page does not say its title twice, and opening a contact
  does not raise the keyboard.
