# ADR-UIUX-0025 — A swipe for details, a lifted message with selectable words, and your own emoji

**Status:** Accepted (operator, 2026-12-29: "Yes" to the list below, after asking for it). UI/UX track; presentation and input
only. It changes no Core authority, protocol, wire format or consent default.

**Sources:** the operator's words of 2026-12-29 ("On chat messages, do we have swipe left to show chat details, and swipe
right to reply? Or hold on a message to either select text (for copying parts of it), to react with emojis (common plus
recently/frequently used by the use), or to have other actions on the message? Duet has it that if you hold a message it
floats and give you all these reactions and actions and selects the words that was held, ready to be copied or expanded or
chosen.");
[`ADR-UIUX-0021`](ADR-UIUX-0021-message-actions-on-touch-and-phone-first.md);
[`ADR-0159`](../../../decisions/ADR-0159-reconcile-uiux-interaction-model-into-v1-reference-client.md) (one action, many input
bindings); [`ADR-0395`](../../../decisions/ADR-0395-message-info.md) (message info);
[`ACCESSIBILITY_AND_INPUT.md`](../../architecture/ux/ACCESSIBILITY_AND_INPUT.md) (gestures are never the only way);
[`NAVIGATION_AND_OMNIBAR.md`](../../architecture/ux/NAVIGATION_AND_OMNIBAR.md) (what a client learns about a person stays
local, per identity, encrypted and resettable).

> **Amended 2026-12-30 (operator, [ADR-UIUX-0026](ADR-UIUX-0026-gestures-follow-the-pointer.md)):** the gestures follow the pointer, so a
> finger on a screen that can hover gets them too, and a right click and the keyboard open the same menu.

## Decision

All of this is for a screen that cannot hover, in one-to-one chats and groups. A screen that can hover is unchanged.

1. **Swipe toward the start of the line shows the message's details**, the mirror of swipe-to-reply. A swipe from either edge
   of the screen is left to Back.
2. **Details are for every message.** Who wrote it and when; for one's own message in a one-to-one chat, the receipt times
   of ADR-0395; "Edited" and when it disappears where they apply. "Info" is in the menu and among the hidden buttons, so the
   swipe is not the only way. **Amends ADR-0395** decision 1, on touch screens only: Info is no longer just for one's own
   one-to-one messages. Nothing new is recorded or sent, and groups still have no receipts.
3. **A tap or a press-and-hold lifts the message** over the dimmed chat, with reactions above it and the actions below,
   in place of the bottom sheet. **Amends ADR-UIUX-0021** decision 3.
4. **The word held is selected.** A tap on another word of the lifted message stretches the selection to it, the phone's own
   handles work where the browser shows them, and there are "Copy selected" and "Select all". Only the message's own words can
   be selected, not the quoted block or a covered spoiler. A message whose words may not be copied (view-once) offers none.
   **Amends ADR-UIUX-0021** decision 6 and its first consequence. "Copy selected" uses the same clipboard adapter as "Copy
   text"; the phone's own copy menu, if the person opens it on the selection, copies as selecting on a computer already does.
5. **Reactions:** the six common ones, then up to five of the person's own (the one used last, then the most used, older use
   fading), then "More emoji": their recent ones, a short list by kind, and a box for any emoji from the keyboard. No emoji
   data is downloaded.
6. **The history of used emoji** is kept sealed in the identity's local store, never sent, synced or backed up, and "Clear
   recent emoji" empties it. It counts emoji reacted with, not emoji typed in messages.

## Where did authority go?

Nowhere new. The menu, the swipes and the picker call the same actions as the buttons; Core still validates each one.

## Verification

Component tests in `packages/om-ui/src/conversations` and `groups` (`touch-actions.test.tsx`, `messageInfo.test.tsx`,
`emojiUse.test.ts`) and the phone-size browser test `apps/web/e2e/message-actions.spec.ts`. Emulation, not a real phone.
