# A device back after four weeks or more gets back into its Rooms, 2026-12-19

Roadmap row: "Messages arrive reliably, in order, while the other person is offline". Decision:
[ADR-0351](../../decisions/ADR-0351-room-route-sent-over-the-one-to-one-lane-after-a-long-absence.md). Closes the first "Still open" line of
[`2026-12-19-room-routes-renewed.md`](2026-12-19-room-routes-renewed.md) (ADR-0346 residual).

Design sources read: ADR-0346 in full, ADR-0207 (kind 18 precedent), ADR-0189 1.1 and 1.3 as the code implements them,
the Room and 1:1 renewal handoffs, the lane and route code (`groups/carriage.rs`, `groups/carry.rs`,
`flows/group_lane.rs`, `engine.rs` `group_lane_flush`), [`spec/cddl/group-transport.cddl`](../../spec/cddl/group-transport.cddl) and the W1 event tables. Not read
in full: the other documents `design_gate.py needs` lists for `crates/om-core` and `spec/`.

## Found

A device away from a Room about four weeks or more knew only ended routes, and its own had ended: it minted a fresh one
that it could send to nobody, and nobody could reach it. The Room stayed silent for that device for good.

## Done

- Wire (additive, W1): relationship-lane kind 21 `group.route_refresh`, body `{0: conversation-id, 1: signed
  GroupRouteRecord}`, capability `om.group.route.v1`. In [`group-transport.cddl`](../../spec/cddl/group-transport.cddl), `om-numeric-fields.json`
  (`GroupRouteRefreshBody`, event_kind 21, wave W1) and [`om-w1-event-bodies.json`](../../spec/registries/om-w1-event-bodies.json); six new vectors (one positive, five
  negatives) in `group-transport-vectors.json.gz` from [`gen_group_transport_vectors.py`](../../verification/prototypes/group-transport-wire/gen_group_transport_vectors.py); every older vector is unchanged.
- Core: `LaneBody::RouteRefresh` and `GroupWire::RouteRefresh`. `carry_route_update_queue` adds, through
  `carry_route_refresh_out`, one lane item per contact in the Room (at most `MAX_ROUTE_REFRESH_CONTACTS` = 3) when the
  device knows no live route of any other roster device; it rides `lane_out` and `group_lane_flush` like an Accept.
  `carry_lane_in` hands kind 21 to `carry_route_refresh_in`: the record must be signed by the lane's author device, which
  must be in the roster under the contact's account; then it is the device's own `route_update` (learn, answer, pass on),
  and the replies go into the outbox in the same step.
- Test (`crates/om-core/tests/groups_carriage_2b.rs`):
  `a_device_away_from_day_10_to_day_60_comes_back_over_the_one_to_one_lane`: Bob is away from day 10 to day 60 while Alice
  and Carol renew daily; on day 60 his frames wait, the lane carries his route to both, both answer, all three talk on day
  60, and ordinary renewals up to day 80 send nothing over the lane. It fails without the lane item. Also run:
  `groups_carriage_2b`, `groups_carriage`, `groups_flow`, `groups_loopback`, the om-core unit tests, om-codec
  (`group_transport_vectors` replays the new vectors), `cargo check -p om-wasm`; clippy and rustfmt clean; `make check`.

## Still open

- The two prototype codecs and the two CDDL tools (`verification/prototypes/group-transport-wire/run.sh`) were not
  re-run; batch them with the full check before the first real release.
- A device with no contact in the Room cannot use this path (it can be invited again).
- ADR-0350's open case, both 1:1 phones off for about three months, also cuts this lane. Not built. A cheap shape when
  it is picked up: on the first pass after a long absence, a device whose 1:1 seal fails for lack of a live key could ask
  through its discovery address (name@domain) for the contact's current RelaySet, or fall back to a fresh introduction;
  a Room member reachable by both cannot help, since a route_update names only Room routes.
