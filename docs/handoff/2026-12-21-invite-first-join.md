# Handoff: invite-first join, one-button setup (2026-12-21, after 0.3.3, not released)

Decisions: [ADR-0354](../../decisions/ADR-0354-invite-first-join-on-the-inviters-beacon-and-one-button-setup.md) (operator). Nothing was released and no version was bumped.

## What changed (all pushed to main)
- **Landing** is one screen: the mark, "Private messages with the people you love.", one big "Say hi", a "What's OM?" link that opens the old text. Setup page one is one "Continue with Google or Apple". The second onboarding page is gone: setup ends in Chats, whose empty state carries the invite button.
- **Relay** (`infra/cloudflare-home`): `GuestRegistry` Durable Object (migration v7), feature `om.sponsorship.v1`, passes/redeem/list/remove/self ([`home-api.md`](../../spec/protocol/home-api.md) 3.4). A guest's secret may only create queues, key pools, descriptors and intro services (24 in all); its queues are small for life. 10 guests at once, 5 redemptions per UTC day. 8 new relay tests.
- **Web**: an invite link may carry `~<pass>~<name hint>`; the owner's app keeps three passes ready and puts one in each link. With a pass the link opens "<name> invited you", "Your name", "Join" (loader lines, then the chat). A full or unreachable inviter shows one plain line and "Set up on my own instead". After 1 hour a quiet bar says "Finish setting up. It takes a minute." with the sign-in; after 24 hours the writing box is replaced by the same words (reading always works). Finishing adds the person's own Beacon, moves every route (the old one is left the ordinary way, 30-day floor kept) and lets go of the guest place.
- **Beacon updates (step 6)**: Worker Loader is beta and Paid-plan only, so it does not fit a free Beacon. Plan only, no card: [beacon-updates-plan](../reports/2026-12-21-beacon-updates-plan.md).

## Tests run
Relay full suite (29 files, passes with the new ones), om-ui onboarding (96 + 3), web copy/landing/join/home settings, platform-api invite, tsc and eslint on every touched package, validator and docs check.

## NOT run (needs emeth)
`pnpm build` fails on this machine at `om-bundle-manifest: expected exactly one core module in the bundle, found 0`, also on a clean HEAD, so it is the machine, not this work. So `make web-e2e`, the real screenshots at 390x844 and 1280x800 (light and dark: landing, join, joining, bar, send-blocked with a faked clock, setup page, empty Chats), the CSP console check, "Link copied" timing and the maskable icon are all **still to do**. Several e2e specs were edited for the new copy and two chromium "protected" tests are `test.fixme`.

## Open items
1. Settings > Beacon > Guests (owner list and remove): the relay API exists, no screen yet.
2. "Already using OM on another device?" is not on the join screen (linking needs a connected service first).
3. The bar uses 1 hour from joining; "or the inviter's first reply, whichever is later" is not tracked.
4. The first-run protection summary (weaker-protection notes) lost its page; it needs a home in Settings > Lock.
5. Finishing setup returns through Settings > Message delivery (the existing add flow) rather than a dedicated page.
6. An existing OM user opening the link ("Add <name>?" without redeeming) is untested; the pass-carrying link only opens the join screen on a first run.
7. Steps 4 and 5 are one commit (the e2e edits interleave).
8. The Beacon update plan needs a design call before building.

## Design sources
Read in full this session: ADR-0102, ADR-0112, the HOME onboarding tiers sections 2-3.5 and 7, [`home-api.md`](../../spec/protocol/home-api.md), the relay sources. Not read in full: [`CLOUDFLARE_REFERENCE_DEPLOYMENT.md`](../architecture/providers/CLOUDFLARE_REFERENCE_DEPLOYMENT.md), [`PROVISIONING_AND_BOOTSTRAP.md`](../architecture/providers/PROVISIONING_AND_BOOTSTRAP.md) section 10, [`CLIENTHOST_UPDATE_LIFECYCLE.md`](../architecture/client/CLIENTHOST_UPDATE_LIFECYCLE.md). Departures: ADR-0354 on every commit.
