# ADR-UIUX-0021 — Phone first, and message actions that open from the message

**Status:** Accepted (operator, 2026-12-22: "yes, change message actions on phones and make the brief phone-first"). UI/UX
track; presentation and input only. It changes no Core authority, protocol, consent rule or default that protects people.

**Sources:** the operator's words of 2026-12-22 (above, after asking whether OM should be mobile-first);
[`ADR-0159`](../../../decisions/ADR-0159-reconcile-uiux-interaction-model-into-v1-reference-client.md) (one action, many input
bindings); [`ACCESSIBILITY_AND_INPUT.md`](../../architecture/ux/ACCESSIBILITY_AND_INPUT.md) (gestures are never the only way;
44 px targets); [`UI_UX_SYSTEM.md`](../../architecture/ux/UI_UX_SYSTEM.md) (accessibility section);
[`ACTION_REGISTRY.md`](../specs/ACTION_REGISTRY.md) (`reply-message`: swipe or action button).

> **Amended 2026-12-29 (operator, [ADR-UIUX-0025](ADR-UIUX-0025-message-gestures-and-the-lifted-menu.md)):** the menu lifts the message
> instead of opening a sheet, part of a message can be selected and copied, and a swipe toward the start shows its details.

## Context

On a phone-size screen every message carried its forward, reply, delete, edit and react buttons all the time, because the rule
that hides them until the pointer rests on a message cannot work without a pointer. The screen read as a wall of icons and the
message got less room than on a desktop.

## Decision

1. **Phone first.** A screen is designed and checked at phone size first; a wide window is the same screen with more beside it.
   The browser suite runs at a Pixel size (Chromium) and an iPhone size (WebKit) as well as on desktop browsers. That is
   emulation; it is never described as testing on a phone.
2. **Clean messages where nothing can hover.** On a screen that cannot hover, a message shows no buttons of its own. This
   follows the input the window has (`hover: none`), not a device name.
3. **The message opens its actions.** A tap or a press-and-hold opens one sheet: reactions on top, then Reply, Forward,
   Copy text, Edit and Delete, only those that apply. The tap is there because a gesture is never the only way to an action.
   A tap while the keyboard is up only puts the keyboard away. Links, buttons, players and the quoted block inside a message
   keep their own tap.
4. **Swipe to reply.** A swipe along the line, away from where it starts, replies; the bubble follows the finger and shows
   the reply arrow, and lets go back if the swipe stops short. A swipe that starts at the screen edge belongs to Back.
5. **Same actions everywhere.** The per-message buttons stay in the page for screen readers and keyboards, and show when one
   has focus. A screen that can hover is unchanged.
6. **Copy text.** Holding a message now opens the sheet, so the phone's own text selection is off on messages; Copy text
   replaces it. It copies the whole message, through the platform clipboard adapter (marked sensitive where the platform
   can). View-once messages offer no copy. Disappearing messages do, as selecting did before: a timer is not copy
   protection ([`DISAPPEARING_MESSAGES_AND_RETENTION.md`](../../architecture/storage/DISAPPEARING_MESSAGES_AND_RETENTION.md)).

## Consequences

- Part of a message can no longer be selected on a phone; only the whole text can be copied.
- Code: `packages/om-ui/src/conversations/touchActions.tsx`, used by the one-to-one and group chats.

## Where did authority go?

Nowhere new. The sheet and the swipe call the same actions as the buttons; Core still validates each one.

## Amendment 2026-12-22: one-row composer

The composer is one row on every screen, in chats and groups alike: "+" on the leading edge, the message field, the Omnibar
trigger, then Send ([`MOBILE_SHELL_PROTOTYPE.md`](../specs/MOBILE_SHELL_PROTOTYPE.md) section 4,
[`TABS_REACHABILITY_AND_SHELL_CUSTOMIZATION.md`](../specs/TABS_REACHABILITY_AND_SHELL_CUSTOMIZATION.md) section 5). "+" opens a sheet
with everything else: attach a file, share a location, stickers, schedule, and in a group a poll and a pack file. While there is
nothing to send, Send's place holds "Record a voice note"; with words or a file waiting it moves into the sheet. Replies, the
file tray, the recording bar and confirmations still open above the row. No Core authority or consent rule changes.

The page also asks the browser to shrink the layout when the on-screen keyboard opens (`interactive-widget=resizes-content`),
so the composer stays above the keyboard where the browser supports it.
