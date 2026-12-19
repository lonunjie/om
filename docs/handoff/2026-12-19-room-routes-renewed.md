# Room routes renewed before they end, 2026-12-19

Follow-up to [`2026-12-19-room-messages-queued-across-an-epoch-move.md`](2026-12-19-room-messages-queued-across-an-epoch-move.md), which found that per-Room routes were never renewed
before their 30-day end. Decision: [ADR-0346](../../decisions/ADR-0346-room-routes-renewed-before-they-end.md). Roadmap row: "Messages arrive reliably, in order, while
the other person is offline".

Design sources read: ADR-0189 section 1.3, ADR-0142 section 9, the route code (`groups/carriage.rs`, `groups/carry.rs`),
the carriage status in `engine.rs`, the host driver (`packages/om-core-wasm/src/groups-driver.ts` and the Room mint in
`runtime.ts`), the Home's grant limits and the provider's Room mint. Not read in full: the other documents
`design_gate.py needs` lists for `crates/om-core`. No wire object, label, registry entry or vector changes; no stored
field added.

## Done

- `MyRoute::renew_due` (half the route's life plus a spread of up to a fifteenth, from the key id; day 15 to 17 for a
  30-day route) and `GroupCarriageRec::renewal_due` / `current`. The carriage status lists a Room in `route_owed` when
  the device has no current granted route or the current one is due, so the host's existing pass mints and sends it.
- `carry_route_update_out`: with no removal owed it only mints (a renewal), so the older route keeps receiving until its
  own end; after a removal it still replaces and retires as before.
- `carry_route_update_in`: a record that is not newer is skipped (not a frame failure); a device that renewed late gets
  one answer with the member's current route (`carry_route_answer`); a device whose fresh route was minted after its
  old one ended has its signed record passed on, once, to the rest of the roster beside the member's own route
  (`carry_route_relay`).
- Room offers: Core drops offers that cannot give a route half its life (`supply_room_routes`), and a mint takes the
  longest-lived offer within the preferred priority (`carry_take_offer`).
- Tests (`crates/om-core/tests/groups_carriage_2b.rs`): `a_quiet_room_renews_its_routes_and_still_delivers_after_the_first_ones_end`,
  `a_device_away_across_the_others_renewals_comes_back_and_both_ways_deliver` and
  `a_device_away_past_its_route_end_comes_back_through_one_member`. The second fails without the answer, the third
  without the pass-on; the first fails without renewal. Also run: `groups_carriage_2b` (fake engine and stock OpenMLS),
  `groups_carriage`, `groups_flow`, `groups_loopback`, `groups_core`, `groups`, `recovery_attempt`, the `om-core` unit
  tests; clippy clean.

## Still open

- A device away about four weeks or more can know no live route of anyone; it needs a `route_update` over the 1:1 lane
  to a contact in the Room (a lane wire addition), which the pass-on would then spread. Not built.
- Dropped stale offers are not revoked at the Home; their grants end on their own.
- 1:1 delivery keys (90 days) were not checked for renewal.
- Next roadmap item worth an agent's time on this row: real multi-day use on two devices (the "no real multi-day use
  yet" note), or the lane path above.
