# ADR-0389 — The Home Screen app asks whether OM is already set up in Safari

- **Status:** Accepted (additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-25
- **Amended 2026-12-31:** decisions 1, 2 and 4 are withdrawn. Since [ADR-UIUX-0029](../docs/ux-design/design-decisions/ADR-UIUX-0029-iphone-needs-the-home-screen.md) nobody sets OM up in an iPhone browser, and no earlier account needs carrying over. The "Copy link" button (decision 3) and "I already use OM" stay.
- **Decided by:** agent, under constitution P-09 (ADR-0379). It builds [ADR-UIUX-0020](../docs/ux-design/design-decisions/ADR-UIUX-0020-iphone-home-screen-first.md) decision 4, which waited for a second device to get onto the person's Beacon; [ADR-0377](ADR-0377-one-beacon-per-person-and-nothing-left-behind.md) built that.

## Decision

1. On an iPhone or iPad, in the Home Screen app, first run asks "Already set up in Safari?" above the setup choice. The two keep separate data, so OM cannot tell whether the person did; it asks and leaves setting up new as it was.
2. Choosing it opens the existing add-a-device link page (ADR-0377 decision 1) with instructions for this case: show the code in Safari, copy the link, paste it, approve in Safari. The steps are also behind an info button. Nothing about the ceremony, admission or approval changes.
3. The add-a-device page gets a "Copy link" button, because one phone cannot scan its own screen. The copy is made only on a press.
4. A browser tab and other platforms are not asked. A build that cannot link a device does not ask.

## Where did authority go?

Nowhere. The device in Safari approves the Home Screen app as it approves any new device.
