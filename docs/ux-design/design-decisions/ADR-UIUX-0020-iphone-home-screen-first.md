# ADR-UIUX-0020 — iPhone and iPad: add OM to the Home Screen before setup

**Status:** Accepted (by delegation, 2026-12-21, from the operator's phone test the same evening). UI/UX track; presentation and
first-run order only. It changes no Core authority, protocol, consent rule or default that protects people. Amends the first-run
order in [`AGENT_UX_BRIEF.md`](../AGENT_UX_BRIEF.md) section 4 for iPhone and iPad browser tabs only.

**Amended 2026-12-30** by [`ADR-UIUX-0029`](ADR-UIUX-0029-iphone-needs-the-home-screen.md): no way past in the browser, invitations included.

**Sources:** the operator's report of 2026-12-21 (an account made in Safari on an iPhone was not in the Home Screen app, which
started a new setup); [`AGENT_UX_BRIEF.md`](../AGENT_UX_BRIEF.md) sections 4, 5 and 7; the onboarding rules recorded on
2026-12-19 and 2026-12-21 (clean pages, big choices, explanations behind an info button, no full stop on one-line text, no
setup jargon); [`2026-11-03-owner-admission-and-devices.md`](../../reports/2026-11-03-owner-admission-and-devices.md) (how a
second device gets onto a delivery service).

## Context

On iPhone and iPad, a site opened in a browser tab and the same site added to the Home Screen keep separate storage. Every iOS
browser uses Safari's engine and behaves the same. Notifications work only in the Home Screen app. So the obvious path, set up
in Safari and then add OM to the Home Screen for notifications, leaves the person with an empty Home Screen app that starts a
second setup, and the account made in Safari stays behind in Safari.

## Decision

1. **Home Screen first.** On an iPhone or iPad browser tab (not the Home Screen app), first run shows one page before any setup,
   right after the landing page's button: heading "Add OM to your Home Screen first", three big numbered steps (Tap Share,
   Choose Add to Home Screen, Open OM from your Home Screen), the reason behind the info button, and one quiet way past:
   "Continue in the browser anyway". Choosing it is remembered in that browser, so the page is not shown again there.
2. **Not on an invitation.** A tab opened from an invitation link goes straight to the invitation as before: the invitation lives
   in the tab's address and would be lost on the way to the Home Screen. Open question below.
3. **Never in the middle of a setup.** A tab that comes back from the Cloudflare sign-in, or reloads to carry on a setup, does
   not show it.
4. **Bringing a Safari account into the Home Screen app** ("Already set up OM in Safari?", using the existing add-a-device link)
   is the right second half, but it is **not built yet**: "I already use OM" is offered only on a first run that can already reach
   a delivery service (brief section 5), and a second device's own admission to the person's delivery service is still a deferred
   design item (2026-11-03 report). Building it means one of: offering the link step before the delivery-service setup, with
   the new device using the delivery service named in the link; or handing a scoped admission to the new device inside the link
   ceremony. Both touch audited areas (device linking, owner admission), so they wait for the operator's decision.

**Built 2026-12-25** ([ADR-0389](../../../decisions/ADR-0389-already-set-up-in-safari.md)): ADR-0377 removed the blocker.

## Where did authority go?

Nowhere new. The page only changes the order of first run on one platform; the person can always carry on in the browser.

## Open questions

- An invitation opened in an iPhone browser tab: the guest chat happens in the tab, and moving to the Home Screen app later meets
  the same storage split. Carrying the invitation into the Home Screen app needs the invitation to survive the move (for
  example, typed or scanned again), not decided here.
