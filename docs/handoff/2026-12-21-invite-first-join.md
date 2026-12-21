# Handoff: invite-first join, one-button setup (2026-12-21, after 0.3.3, not released)

Decisions: [ADR-0354](../../decisions/ADR-0354-invite-first-join-on-the-inviters-beacon-and-one-button-setup.md) (operator). Nothing was released and no version was bumped.

## What changed (all pushed to main)
- **Landing** is one screen: the mark, "Private messages with the people you love.", one big "Say hi", a "What's OM?" link that opens the old text. Setup page one is one "Continue with Google or Apple". The second onboarding page is gone: setup ends in Chats, whose empty state carries the invite button.
- **Relay** (`infra/cloudflare-home`): `GuestRegistry` Durable Object (migration v7), feature `om.sponsorship.v1`, passes/redeem/list/remove/self ([`home-api.md`](../../spec/protocol/home-api.md) 3.4). A guest's secret may only create queues, key pools, descriptors and intro services (24 in all); its queues are small for life. 10 guests at once, 5 redemptions per UTC day. 8 new relay tests.
- **Web**: an invite link may carry `~<pass>~<name hint>`; the owner's app keeps three passes ready and puts one in each link. With a pass the link opens "<name> invited you", "Your name", "Join" (loader lines, then the chat). A full or unreachable inviter shows one plain line and "Set up on my own instead". After 1 hour a quiet bar says "Finish setting up. It takes a minute." with the sign-in; after 24 hours the writing box is replaced by the same words (reading always works). Finishing adds the person's own Beacon, moves every route (the old one is left the ordinary way, 30-day floor kept) and lets go of the guest place.
- **Beacon updates (step 6)**: Worker Loader is beta and Paid-plan only, so it does not fit a free Beacon. Plan only, no card: [beacon-updates-plan](../reports/2026-12-21-beacon-updates-plan.md).

## Tests run
Relay full suite (29 files, passes with the new ones), om-ui onboarding (96 + 3), web copy/landing/join/home settings, platform-api invite, tsc and eslint on every touched package, validator and docs check.

## Round 2 (2026-12-21, pushed, not released)
- **Build fixed.** The "found 0 core modules" error was a stray `}` in `apps/web/src/core/shell.css` (lightningcss "Invalid empty selector"), not the wasm. `pnpm build` works.
- **Done:** Settings > Message delivery > "People using your Beacon" (list, remove); bar = later of 1 hour of use and the inviter's first reply (`replyAt` on the guest record; the 24 h send-wait is unchanged); "Already using OM on another device?" path (a guest place only to reach device linking; no second identity); alerts asked once, in one line, after the first incoming message (iPhone Safari gets "Add OM to your home screen to get messages."); calm "Messages are waiting to send. OM keeps trying." bar after two failed checks; plain-words pass on file, connection and "not connected" strings. The invite button already used the share sheet with copy fallback and QR. Protection summary: Settings > Lock already says it; the 3 chromium "protected" tests now check Settings > Lock and are no longer `fixme`.
- **e2e:** specs follow the new copy ("Other ways", "Set up with Cloudflare and GitHub", "Not connected yet", invite links with `~pass~name`). `alerts-chromium` passes. The full 402-test run was too slow to finish here (about 2 min per relay test). **Failing: `attachments.spec.ts`** (two identities in one browser): Bob's "Accept invitation" says "That was not valid." The intro ticket POST succeeds, so it needs a look at what Core rejects; not yet known whether it predates this work. Other relay specs were not run.
- **Screenshots:** `docs/handoff/screens-2026-12-21/` has landing, setup and join-URL shots at 390x844 and 1280x800, light and dark. The join URL shots show the landing (a hash change does not reload), so join, loader, guest bar, send-waits and empty Chats are **still to capture**.
- **Not built:** nothing in section C of the user's brief; those are rows in [`ROADMAP.md`](../../ROADMAP.md) "Planned next".

## Round 3 (2026-12-21, pushed, not released)
- **The "not valid" failure was not the link extras.** Stripping `~pass~name` changed nothing. The cause: with the second setup page gone, finishing setup for an *added* identity remounted the profile provider on the first identity, so the person landed in someone else's Chats (and the test accepted the invite there). Fixed in `RealApp.tsx` (`landOn`). Other two-identity specs (groups, communities) probably assumed the old behaviour and still need checking.
- **`guest-journey.spec.ts` passes** (4 tests, chromium, about 35 s each alone): owner invite, a fresh context opens the link with a real navigation, Join with a name, both send and read a message; Guests list shows the guest and removes them; a used-up or unknown pass shows "This invite can't take a new person right now" and leads to normal setup; someone who already uses OM is asked to accept and takes no guest place. The spec's local Home keeps state across tests, so it counts rows instead of assuming an empty list. Run it alone: two Playwright runs at once kill each other's servers.
- **Relay bug found by the journey test:** a guest's 20 000-byte deposit cap refused the owner's first-contact reply (413), so the chat never opened. Guests now use the ordinary 133 000-byte deposit size (`GUEST_LIMITS.maxDepositBytes`); the 1 MiB queue cap, 64 items and the owner-only blob spool still keep a guest small.
- **Guest safety:** Settings > Delete this identity adds one plain warning for someone who has not finished setting up ("your chats exist only in this browser"). The recovery-key reminder after finishing setup is the existing "Save my safety code" card at the top of Settings; no new prompt was added.
- **Not done this round:** finishing setup against the fake Cloudflare inside the journey test (the fake exists in `relay-setup-fixture.ts`; the journey stops after messages flow); the remaining screenshots, the contrast and reduced-motion checks; the offline-banner and guest-bar/send-waits e2e.

## Release prep (nothing cut, nothing bumped)
Two things ship, in this order:
1. **Relay `infra/cloudflare-home` 0.4.0 -> 0.5.0** (new capability `om.sponsorship.v1`, migration v7, new `/v1/sponsorship/*` routes). Owners who run their own Beacon get it by updating it; the default Home is deployed by the operator.
2. **Web `apps/web` 0.3.3 -> 0.4.0** (new landing, one-button setup, join screen, guest bar, Guests list, alerts ask, Beacon-down bar).
Relay first, because a web invite only carries a pass when the owner's Beacon offers guest places. **A Beacon on the old relay:** the owner's app finds no `om.sponsorship.v1`, so it puts no pass in the link (links stay `#invite/<token>`) and the invitee goes through ordinary setup. If an old Beacon is somehow handed a pass anyway, `/v1/sponsorship/redeem` answers 404, which `redeemPass` treats as "full", and the person is sent to normal setup with "Set up on my own instead". Unit-tested for 404 in `guest.test.ts`.

## Still open
1. Run the other two-identity specs (groups, communities, device-link) and update any that assumed the first identity is shown after adding one; then the rest of `make web-e2e` in slices.
2. Remaining screenshots (above) and any cramped layout they show.
3. Tests for GuestsList, the link-device path and "Add <name>?" for existing users.
4. Beacon update plan needs a design call before building.

## Design sources
Read in full this session: ADR-0102, ADR-0112, the HOME onboarding tiers sections 2-3.5 and 7, [`home-api.md`](../../spec/protocol/home-api.md), the relay sources. Not read in full: [`CLOUDFLARE_REFERENCE_DEPLOYMENT.md`](../architecture/providers/CLOUDFLARE_REFERENCE_DEPLOYMENT.md), [`PROVISIONING_AND_BOOTSTRAP.md`](../architecture/providers/PROVISIONING_AND_BOOTSTRAP.md) section 10, [`CLIENTHOST_UPDATE_LIFECYCLE.md`](../architecture/client/CLIENTHOST_UPDATE_LIFECYCLE.md). Departures: ADR-0354 on every commit.
