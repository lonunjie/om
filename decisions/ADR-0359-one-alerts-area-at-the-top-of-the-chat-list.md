# ADR-0359 — One alerts area at the top of the chat list, fed by one registry with priorities

- **Status:** Accepted by operator direction (Majal, 2026-12-22: "we should have this banner system where system messages (this time we could really call them alerts) and actions can come out"). It amends no audited text. It changes decision 1 of [`ADR-0358`](ADR-0358-update-your-beacon-from-the-app-with-the-setup-sign-in.md) ("no bar ... or background check") and closes the open point of [`ADR-0356`](ADR-0356-free-use-ring-batched-counter-on-every-owned-beacon.md) that its notices show only inside Settings. Nothing here is released. Amended the same day by [`ADR-0360`](ADR-0360-message-requests-by-how-they-reached-you-undo-and-fewer-cards.md): no 80% alert, no What's new card, the notifications card waits for alerts, and the stranger notice moved to message requests.
- **Date:** 2026-12-22
- **Decided by:** operator (the area, one at a time by priority, one button, dismissible where safe, returning if still true, short copy); the agent (the sources, the times, what stays where).
- **Builds on:** ADR-UIUX-0019 (one registry), ADR-0354 (guest bar), ADR-0356, ADR-0358, ADR-0340 (construction phase).
- **Design sources read in full:** the documents and ADRs `tools/design_gate.py needs` lists for `apps/web/src/{core,copy,join}` and `packages/om-ui/src/home` (client, discovery, delivery and UX domains), [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md), [`AGENT_ARCHITECTURE_RULES.md`](../docs/process/AGENT_ARCHITECTURE_RULES.md), [`AGENT_UX_BRIEF.md`](../docs/ux-design/AGENT_UX_BRIEF.md), ADR-UIUX-0019, ADR-0340, 0347, 0354, 0356, 0358. **Not read:** the original constitution documents (digest used).

## Context

An owner learned that a Beacon update was ready, or that the free daily allowance was running out, only by opening Settings > Your Beacon.

## Decision

1. **One area** at the top of the chat list carries the alerts OM itself raises. It is in the flow, never over chats. It shows **one** alert: a line without a full stop, at most one action button, details behind an info button, and "Not now" where putting it away is safe.
2. **One registry**, `apps/web/src/core/systemAlerts.ts`. Its order is the priority. A new system alert is a new row there, with how long it may be put away and the decision that owns it.

| Priority | Alert | Button | "Not now" |
|---|---|---|---|
| 0 | Your Beacon is unusually busy (added 2026-12-25, [`ADR-0391`](ADR-0391-unusually-busy-beacon-and-the-move.md)) | Move | 4 hours |
| 1 | New messages are waiting (free use 97%) | none | no |
| 2 | Today's free use has probably run out: the Beacon is silent and was at 80% or more when last heard from (added 2026-12-22, ADR-0358 amendment 2) | none | 4 hours |
| 3 | Your Beacon isn't answering (added 2026-12-22, ADR-0358 amendment) | Repair (opens Settings > Your Beacon) | 1 day |
| 4 | Guest: finish setting up by a day, or the place has ended | the setup sign-in | no |
| 5 | Photos and files are waiting (90%) | none | 4 hours |
| 6 | Beacon update is ready | Update (opens the setup sign-in; amendment of 2026-12-28) | 3 days |
| 7 | Guest: finish setting up | the setup sign-in | until OM is next opened |

A new day's free-use reading is a new occurrence, so yesterday's "Not now" does not hide it.

3. **What it costs.** The area reads only the owner's own Beacon, with the setup secret already on the device, and only while the chat list is on screen: free use at most every 15 minutes, the update check at most every 6 hours (and again when the list is reopened while an update is offered, so the offer goes once done). The update check also reads OM's signed release list, as the Settings card does. Nothing new leaves the device and nothing is pushed. Guests are never asked to read either.
4. **What stays where it is.** Security notices (the linked-device strip) are reserved interface and are never queued or put away. What other people send (requests, invites, group invitations) is not OM speaking. These stay where they are: the notifications ask (ADR-0360) and the "messages are waiting to send" and "not connected" bars, which belong on every screen and not only the chat list.

## Consequences

- An owner is told about an update and about free use without opening Settings. The Settings cards are unchanged.
- The guest bar moved into the area and now has "Not now", as ADR-0354 decision 7 describes it ("dismissible, back at next launch"). Its first line lost its full stop.
- The info button's details (`InfoMore`) never actually hid, on every screen that uses it, because a style rule overrode `hidden`. Fixed with this change.
- A free-use step reached while OM is closed is shown at the next open; there is no push for it.

## Amendment 2026-12-28: "Update" opens the sign-in

Operator, 2026-12-28, from an Android phone: "Would it be better, if we can reduce the taps and update goes to the login screen
right away?" The button had opened Settings > Your Beacon scrolled past the card, so the second button was above the screen.

1. **Update** goes to Settings > Your Beacon and the sign-in opens from the card there, with no second press. The card is where a
   failure, "Check again" and the result show, and the return from the sign-in lands on it. A newer OM is still put in place
   first where one is out (ADR-0358). Leaving the sign-in with Back shows the card with its button.
2. **What the card said before the sign-in** (what happens, the account-wide permission of ADR-0130 rule 2, help for calls
   where the sign-in asks for it, which account) is behind the alert's info button. Cloudflare's own page lists the permission
   again before the person allows it. Nothing is changed or deployed without that sign-in.
3. **Repair** still only opens the card: a silent Beacon has several possible causes, and the card says so before the press.
4. **A page starts at its top.** A Beacon card an alert leads to is on the page at once. Opening a Settings page starts at
   the top, and scrolls only to a thing further down than the middle of the screen. Once the update is done, the card's heading
   is the result.

Design sources read for this amendment: the `client_endpoint_distribution` and `ux_accessibility_personalization` documents
and ADRs `tools/design_gate.py needs` lists for these paths, [`AGENT_UX_BRIEF.md`](../docs/ux-design/AGENT_UX_BRIEF.md),
ADR-0358, ADR-0359, ADR-0381; the summaries of discovery_first_contact, relay_reachability and
provider_deployment_supply_chain. Tests:
`apps/web/e2e/beacon-update.spec.ts`, `SystemAlerts.test.tsx`, `BeaconUpdate.test.tsx`.
