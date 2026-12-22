# Phone first, and the other open suggestions (2026-12-22)

**Status:** items 1, 2, 3 and 5 are built; the rest are recorded so they are not lost. Later the same day the orchestrator
session for Construction took over the open work: the phone chat screen and composer, the Firefox group rooms hang, and more.

**Design sources read:** [`AGENT_UX_BRIEF.md`](../ux-design/AGENT_UX_BRIEF.md), [`UI_UX_SYSTEM.md`](../architecture/ux/UI_UX_SYSTEM.md),
[`OMNIBAR_AND_NAVIGATION.md`](../ux-design/specs/OMNIBAR_AND_NAVIGATION.md), [`MOBILE_SHELL_PROTOTYPE.md`](../ux-design/specs/MOBILE_SHELL_PROTOTYPE.md)
and parts of [`ACCESSIBILITY_AND_INPUT.md`](../architecture/ux/ACCESSIBILITY_AND_INPUT.md).

## Phone first

The design already asks for it: a mobile-first shell that adapts to wide screens, main controls in thumb reach, 44 px touch
targets, screenshots at phone size. The gap was in practice. The browser tests only ran desktop windows, so the first run at
phone size failed 11 tests. All those examined were tests assuming two panes, not broken screens.

| # | Suggestion | State (2026-12-22) |
|---|---|---|
| 1 | Run the browser tests at phone size every time (Pixel on Chromium, iPhone on WebKit). This is emulation, not a device test. | built |
| 2 | Design for the phone first: the UX brief's definition of done says phone first, the wide screen is the adaptation. | built |
| 3 | On a phone, clean message bubbles: press and hold for a message's actions, swipe to reply. A named button stays for screen readers and keyboards, because a gesture can never be the only way. | built |
| 4 | Try it on a real phone (about ten minutes, not a release blocker): keyboard over the message box, notifications, install, camera and QR, share sheet, back swipe. Emulation shows none of these well. Add: press-and-hold and swipe to reply on an iPhone, where the tests can only tap. | open, needs a person |
| 5 | Two tests still force a desktop window in the phone profiles: the group rooms test (`groups-live-people.ts`) and the live account recovery test (`peer-recovery-live.spec.ts`). Let them take the profile's size. | built |

What item 3 turned into: [`ADR-UIUX-0021`](../ux-design/design-decisions/ADR-UIUX-0021-message-actions-on-touch-and-phone-first.md).
A plain tap opens the same menu as press-and-hold, and the menu has Copy text, because holding a message replaces the
phone's own text selection.

## Other open suggestions

- **README claims BrowserStack.** [`README.md`](../../README.md) says the project is tested with BrowserStack; no test runs there. BrowserStack
  offers real phones: either connect it (needs an account) or remove the line.
- **Faster cloud tests.** The test machines' processors averaged 13 to 66 percent busy at two tests each, so three or four at once may
  fit. Watch the limit of 16 recovery records per test Home, which more tests on one machine would reach sooner.
- **A Firefox hang that is not about group rooms.** In run 51055831786 one group test waited four minutes and passed on retry. The log
  shows that Playwright's `page.goto` never saw the page's `load` event; it does not show a page of OM stuck on a loading screen. The same
  `page.goto` timeout is in runs 51095473920 and 51011575288 (the device notice test, another server) and 50994702507 (the same-name test,
  which opens the static development harness with no Beacon and no Core). So it is a navigation in a fresh Firefox page that
  sometimes never finishes. The cause is not shown: traces are off and test results are not uploaded. No time limit was raised; the one
  Firefox retry reports such a run as flaky. Next step, if it matters: keep the failed test's results from the run (they hold only made-up
  identities) or reproduce it where traces can stay local.
- **Left as they are, on purpose:** the "Turn on notifications" card and the connection bars stay outside the alerts area
  (ADR-0359); an expired blocked request cannot be unblocked (rare, not worth building yet); Block in a contact's details
  still asks first, because unblocking does not bring back messages dropped in between.
