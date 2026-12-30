# ADR-UIUX-0026 — Gestures follow the pointer, and a mouse and a keyboard get the same actions

**Status:** Accepted (operator, 2026-12-30: "Please find other areas where gestures should work. We have lots of touch
screen desktop now too. So they should probably work everywhere. And those with no touch screen, just mouse and keyboard?
how should we adapt to those?"). UI/UX track; presentation and input only. It changes no Core authority, protocol, wire
format or consent default.

**Sources:** the operator's words above; [`ADR-UIUX-0025`](ADR-UIUX-0025-message-gestures-and-the-lifted-menu.md);
[`ADR-0159`](../../../decisions/ADR-0159-reconcile-uiux-interaction-model-into-v1-reference-client.md) (one action, many input
bindings); [`ACCESSIBILITY_AND_INPUT.md`](../../architecture/ux/ACCESSIBILITY_AND_INPUT.md) (gestures are never the only way);
[`RESPONSIVE_CAPABILITY_LAYOUTS.md`](../specs/RESPONSIVE_CAPABILITY_LAYOUTS.md) (a large window does not imply a mouse, and a
device may have both); [`OMNIBAR_VOICE_AND_KEYBOARD.md`](../specs/OMNIBAR_VOICE_AND_KEYBOARD.md) (system and text-editing
shortcuts are not taken).

## Decision

1. **The pointer that makes a press decides what it does,** not the screen. A finger or a pen gets the gestures of
   ADR-UIUX-0025 on every screen, a touch laptop included. **Amends ADR-UIUX-0025** ("a screen that can hover is
   unchanged"). How a screen *looks* (whether the buttons beside a message are hidden) still follows whether it can hover.
   A tap while typing only puts the keyboard away where nothing can hover; with real keys it opens the menu at once.
2. **A right click on a message opens the same menu.** The browser's own menu stays for a link, a field or a player, when
   words of the message are selected, and with Shift. Details are offered for every message on every screen (**amends**
   [`ADR-0395`](../../../decisions/ADR-0395-message-info.md) decision 1).
3. **Keyboard on messages** (chats, groups, channels): one message is a Tab stop, the newest at first; Up and Down (and Home
   and End) move between messages; Enter, Space, the menu key or Shift+F10 open the menu; Escape goes to the writing box. On
   a focused message only: R reply, F forward, E edit, I details, Delete, and Ctrl or Command+C copies the message. The menu
   shows these beside the actions when a mouse or keys opened it. A channel's post has the menu, edit and take back.
4. **In the writing box,** Up with nothing typed edits your last message (chats and groups).
5. **Alt+Up and Alt+Down** open the chat above or below in the list, except in a field with words in it.
6. **The chat list:** a finger or a pen swipes a chat toward the end of the line to pin or unpin it, and toward the start to
   archive it or bring it back. The row menu offers Archive too, so the swipe is not the only way. Swipes from the screen's
   edges are left to Back.
7. **A bottom sheet** closes when a finger drags its header down. **A photo** zooms with a mouse wheel or a trackpad pinch.

## Where did authority go?

Nowhere new. Every gesture, click and key calls the same actions as the buttons; Core still validates each one.

## Verification

Component tests in `packages/om-ui` and the browser test `apps/web/e2e/message-actions.spec.ts`. Emulation, not real touch
laptops, phones or screen readers.
