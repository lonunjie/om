# Phone setup: the Cloudflare sign-in refused on Android, and the iPhone Home Screen split, 2026-12-21

Design sources read: ADR-0349 (in full), ADR-0353 and its handoff, the 2026-12-20 sign-in report, the setup and multi-device
sections (4, 5, 7) of [`AGENT_UX_BRIEF.md`](../ux-design/AGENT_UX_BRIEF.md), the D13 and D24 rows of the relay status report and
[`2026-11-03-owner-admission-and-devices.md`](2026-11-03-owner-admission-and-devices.md) (its second-device section), the guest
release row of [`home-api.md`](../../spec/protocol/home-api.md). Not read in full: the other client, discovery, delivery and UX
domain documents `tools/design_gate.py needs` lists for `apps/web` and `packages/om-ui`.

## Android: "Cloudflare turned down OM's sign-in"

**Cause, proven from the screen text:** the phone ran an older OM, not 0.3.3. The page the operator copied shows "Use Cloudflare
login again" and "Free. You paste a setup value into Cloudflare.", wording that main replaced on 2026-12-20 (b8498bb) and that no
release since carries. That older build asks Cloudflare for the scope `workers-scripts.edit`. The same day OM's registered client
was changed to list `workers-scripts.admin` instead (ADR-0349 follow-up, web 0.3.3), and Cloudflare refuses a scope its client
does not list with `invalid_scope` right at the authorize step, before any sign-in page. That matches what the operator saw: no
Cloudflare page at all, straight back to OM's refusal. A desktop browser that had already updated asks for the right scope and works.

Why the phone was behind: the installed copy finds a new release in the background and puts it in place only at a quiet moment
(page hidden or 20 seconds without input). Someone who opens OM and taps through first run quickly is still on the old copy.

Not seen directly (the agent workspace cannot reach Cloudflare): the `error` value Cloudflare sent. The new Details fold shows it.

**Fixed (web, next release):**
- Before it opens Cloudflare's page, the sign-in checks for a newer OM release (up to 8 seconds) and, if one is ready, puts it in
  place; the page reloads and the sign-in starts by itself, once (a release that keeps offering itself cannot loop).
- A failed sign-in keeps what Cloudflare's page said (`error` and `error_description`) under a folded **Details**, made safe
  (no links, nothing long enough to be a token or code, no hidden or direction characters, at most 300 characters).
- Older copies already on phones heal on their own at their next quiet moment; nothing can reach them sooner.

## iPhone: an account made in Safari is not in the Home Screen app

iOS keeps a browser tab and a Home Screen app apart. First run on an iPhone or iPad browser tab now shows "Add OM to your Home
Screen first" before any setup ([`ADR-UIUX-0020`](../ux-design/design-decisions/ADR-UIUX-0020-iphone-home-screen-first.md)).

**Not built, needs the operator:** "Already set up OM in Safari?" in the Home Screen app. The existing add-a-device link is the
right tool, but first run offers it only once the install can reach a delivery service, and a second device's own admission to
the person's delivery service is still deferred (2026-11-03 report). See ADR-UIUX-0020 decision 4 for the two ways to build it.

## Tests that failed on main

- Beacon source guard "capabilities never appear in a URL": the guard was too broad. [`home-api.md`](../../spec/protocol/home-api.md) allows the optional query
  `moved=1` on the guest release (a yes/no flag, never a capability), added with the guest closure work. The test now allows
  exactly that one flag and still fails on any other query use.
- What's new notes test and the setup pass-through test: they passed from the repository root and failed from `apps/web`,
  because they found their files from the working directory or the Vite root. Both now find them from the test file's own place.

## For a real-phone check after the next release

1. Android, a browser that had an older OM: tap the Cloudflare sign-in. Expected: a short reload, then Cloudflare's own page.
2. Any refused sign-in: Details opens and shows a short line such as `invalid_scope: ...`.
3. iPhone Safari, fresh: after the landing page's button, the Home Screen page shows; adding to the Home Screen and opening OM there
   starts setup in the app. "Continue in the browser anyway" goes on in Safari and is not asked again there.
4. iPhone, an invitation link in Safari: goes straight to the invitation, no Home Screen page.
