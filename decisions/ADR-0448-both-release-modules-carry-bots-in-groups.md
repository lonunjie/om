# ADR-0448 — Both release modules carry bots in groups (delegated; packaging)

- **Status:** Accepted (delegated packaging decision, on the operator's go-ahead of 2026-12-29, "Bots can be started", for
  the four jobs of [`2026-12-29-bots-in-the-app.md`](../docs/reports/completed/2026-12-29-bots-in-the-app.md)). No release is made
  by it. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-30
- **Amends:** [ADR-0303](ADR-0303-room-scope-data-travels-in-the-room.md) rule 9 and
  [ADR-0309](ADR-0309-services-and-bridges-as-room-members.md) rule 14 (engineering builds only), and its "independent
  review before any release" (due in the stability phase, [ADR-0347](ADR-0347-dev-stage-maturity-gates-belong-to-the-stability-phase.md));
  [ADR-0258](ADR-0258-authorize-services-bots-engineering.md) control (b) for services that join a group.
- **Scope:** `services_bots`, only the part ADR-0445 to ADR-0447 built: a bot that is a full member of a group.
- **Design sources read:** as ADR-0445 to ADR-0447; ADR-0258, ADR-0340, ADR-0345 and ADR-0347.

## Decision

1. **A Core feature, `services`,** holds the group side of ADR-0303, ADR-0309 and ADR-0445 to ADR-0447 and the bot
   program's own commands. Both release modules carry it. `scope-engines` includes it.
2. **In the app,** the group's creator adds a bot from its link (ADR-0446) on the group's page, under More controls. A
   group with a bot shows its bots on that page to every member, says on its first page that a bot reads everything, and
   keeps a line in the chat when one is added or removed. A person in a group without one sees nothing new unless they
   can add one.
   Settings > Devices > More lists every bot in the person's groups with where it is, who added it and when, and
   Remove for whoever manages that group ([`ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md`](../docs/architecture/client/ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md)
   section 2 rule 7). Who and when show only where this device saw the bot arrive; the adding device is not recorded
   (only a main device can add one).
3. **Bridges stay in engineering builds** ([ADR-0345](ADR-0345-plugins-and-bridges-after-the-first-real-release.md)). A
   release starts nothing for one (`not_in_this_build`) and gives a new group's creator no permission to add one. It
   reads what another build sends with the same code, so members keep one state.
4. **Permission.** A new group's creator holds `room.install_service`. A group made by an older build lacks it and
   cannot add a bot.
5. **The beta's scopes** (`om-open-beta-1`) gain `services_bots`; `claims` stays empty.

## Evidence before a release (ADR-0258 point 4, ADR-0347)

The frozen model vectors and the 48-case injection corpus are replayed by Core's own tests on every full check, and the
bot tests also run with exactly the release features (`make core-check`). The browser suite runs a bot program against a
local Beacon and the real app (`groups-live-bot.spec.ts`). Independent review is due in the stability phase.

## Not in a release

No project-hosted bot platform, catalog or language-model service (constitution C-01). No bot in a one-to-one chat and
no one-off "ask a bot". No bridge. The bot program is built from this repository; nothing publishes it.

## Where did authority go?

Nowhere new. Adding a bot needs the group's protected permission and the person's main device. The bot holds its own
keys, is never an account, and posts only as the installation allows.
