# ADR-0346 — Each device renews its own per-Room route before it ends, and members help a returning device back (delivery, by delegation; fills a gap in ADR-0189 section 1.3, amends nothing)

- **Status:** Accepted.
- **Date:** 2026-12-19
- **Decided by:** the project's coordinating agent by delegation, under the operator's direction of 2026-12-18 and 2026-12-19 ("decide well", push good work; construction phase, no mature-product gates).
- **Amends:** nothing. ADR-0189 section 1.3 says a route "is replaced by `route_update` frames" and that a sender "never sends to a device whose route is missing or expired: it queues and refreshes". It does not say who refreshes a route that simply gets old, or when. This ADR answers that with the frames and records 1.3 already defines: no wire object, label, registry entry or vector changes.
- **Design sources read:** ADR-0189 section 1.3 and its threat-model note; ADR-0142 section 9; the 2026-12-19 handoff [`2026-12-19-room-messages-queued-across-an-epoch-move.md`](../docs/handoff/2026-12-19-room-messages-queued-across-an-epoch-move.md) that found the gap; the route code in `crates/om-core/src/groups/carriage.rs` and `carry.rs`, the carriage status in `engine.rs`, the host driver (`packages/om-core-wasm/src/groups-driver.ts`) and the Home's grant limits (`infra/cloudflare-home/src/queue.ts`, `limits.ts`) and the provider's Room mint (`packages/om-provider-http/src/provider.ts`). Not read in full: the other documents `design_gate.py needs` lists for `crates/om-core` (crypto, discovery, identity, metadata, relay, time domains), ADR-0214 and ADR-0229 beyond the route and queue code that implements them.

## Context

A per-Room route lasts 30 days (`ROUTE_TTL_S`, accepted by delegation on 2026-11-14). Before this ADR it was replaced only after a removal, or when it had already ended. A quiet Room with no removal stopped delivering after a month: every sender found every route ended and queued, and nobody sent a fresh one. A frame's wrapper also never outlives the route it is sealed to, so a route near its end gave each message less than its week.

## Decision

1. **Each device renews its own route.** A device owes a Room a fresh route when it has no current route with a Home grant (none, a pre-grant one, or one that ended while the device was away), or when its current route has passed its renewal point: **half its life, plus a spread of up to a fifteenth of its life** taken from its key id, so for a 30-day route day 15 to day 17. The carriage status already lists such Rooms in `route_owed`, and the host already mints a route and sends `route_update` to the roster for each one on every pass (on app open, on a send, on a wake). So renewal happens on the device's next pass after the point; nothing new runs in the background, and a device that comes back after its route ended mints a fresh one before it drains its outbox.
2. **A renewal does not cut the old route short.** Unlike a replacement after a removal, the older route is not retired: it keeps receiving until its own end, so a sender that has not yet learned the fresh route still delivers. A device therefore holds at most two routes per Room in normal use (the per-Room limit stays 4).
3. **A member answers a device that renewed late.** When a member learns a fresh route from a device that renewed well past its old route's renewal point (more than a day after the latest spread), that device was probably away and may have missed the member's own renewal: that `route_update`'s wrapper ended a week after it was sent, or with the old route it was sealed to. The member answers once with its current route, if a week has passed since it minted it or the device's old route has ended. A device that already had it learns nothing new and does not answer back, so this never loops.
4. **A member passes on the route of a device that was away past its end.** When a member learns, in that device's own frame, a route the device minted after its old route had ended, it sends the device's signed record to every other roster device, with its own current route beside it (so the copy can stand in for a queued `route_update` of its own; the outbox keeps one per Room and device). Receivers verify the record against the device's credential exactly as for a direct `route_update` (ADR-0189 1.3 already lets a Commit carry other devices' route records). A relayed copy is never passed on again. A record that does not outlive the stored one is now skipped instead of failing the whole frame.
5. **Offers that cannot give a route half its life are not used.** A Room offer kept since long ago would give a route that ends soon after it is minted and is due for renewal at once. Core drops such offers like expired ones (the host then mints a fresh one, as it already does when the pool is empty), and a mint takes the longest-lived offer within the preferred priority.

## Why this design

- It reuses everything: the `route_owed` status, the host's existing pass, `route_update` frames, route debt and the outbox. No new frame, no timer, no new host call.
- Cost stays inside the Cloudflare free tier: a device renews at most once every two weeks per Room, `N-1` frames each time, and one Home grant. In a busy Room removals renew routes anyway and the age-based renewal rarely fires; it costs only in quiet Rooms, which are small. The answers and the pass-on happen only when a device was away for a long time.
- Half-life renewal means every route a device knows when it last ran lives about two more weeks. A device away for less than that always comes back to a working Room. That matches the Home's 14-day maximum retention and the one-week message wrapper.

## Where did authority go?

Nowhere new. Each device still mints and signs only its own route, through its own Home grant. A member that passes a route on cannot change it: receivers verify the device's signature and credential. A removed member gains nothing, since removal still replaces every route with the short overlap of ADR-0189 1.3.

## Residual

- **A device away from a Room for about four weeks or more** can find that every route it knows has ended. It mints a fresh route but cannot reach anyone, and nobody can reach it. Getting back then needs a step outside the Room routes (for example a `route_update` over the 1:1 lane to a contact in the Room, which the pass-on in decision 4 would spread). That needs a lane wire addition and is left open.
- Stale offers that Core drops are not revoked at the Home; their grants end on their own (as dropped expired ones already did). The queue the provider created for such an offer idles until the Home's idle clean-up.
- 1:1 delivery keys (90 days) were not checked for renewal here.

Design-Departures: none.
