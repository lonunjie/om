# ADR-UIUX-0029 — On iPhone and iPad, OM is set up only in the Home Screen app

**Status:** Accepted (operator, 2026-12-30: "should we refuse webapp on ios and instead always ask for Home Screen? make the
ios instructions fun and not scary. small pictures are nice if helpful. try to apply ios styles"). UI/UX track; first-run order
and presentation. It changes no Core authority, protocol, consent rule or wire format.

Amends [`ADR-UIUX-0020`](ADR-UIUX-0020-iphone-home-screen-first.md) points 1, 2 and its open question.

## Decision

1. In an iPhone or iPad browser, a first run goes no further than the step to the Home Screen: there is no "continue in the
   browser". This holds for invitations too. A setup already under way in the browser (a sign-in coming back) still finishes,
   and someone already set up in the browser keeps using it.
2. The step is friendly and shaped like the phone's own lists, with three small drawings of OM's own (the share button, the Add
   to Home Screen row, the icon on the Home Screen).
3. **The invitation travels by hand.** The browser and the Home Screen app share nothing, and iOS gives a page no way to hand a
   link over. So the step offers **Copy my invite** (the whole link the tab was opened with, kept for that tab only), and the
   Home Screen app's first screen offers **I have an invite**, which reads the clipboard on that tap. Where the clipboard can't
   be read there is a box to paste into. Invitations, group links and channel links all travel this way, through the same intake
   as an opened link.
4. **Inside another app** (a chat or social app's browser), which can't add to the Home Screen, the page says to open it in
   Safari and offers to copy the link.
5. **iOS older than 16.4** gets one plain line to update.
6. Android is unchanged (ADR-UIUX-0022): an offer that can be passed.

## What was not checked

The browser runs use an iPhone-size browser that says it is an iPhone or a Home Screen app. No iPhone was available, so the
share sheet, the paste prompt and in-app browser detection have not been seen on one.

## Where did authority go?

Nowhere. The link is the same secret the tab already held; it reaches the clipboard only when the person taps Copy.
