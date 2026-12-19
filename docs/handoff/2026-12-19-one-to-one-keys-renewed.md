# 1:1 routes and delivery keys renewed before they end, 2026-12-19

Roadmap row: "Messages arrive reliably, in order, while the other person is offline". Decision:
[ADR-0350](../../decisions/ADR-0350-one-to-one-routes-and-delivery-keys-renewed.md). Follow-up to the open line "1:1 delivery keys (90 days) were not
checked for renewal" in [`2026-12-19-room-routes-renewed.md`](2026-12-19-room-routes-renewed.md).

Design sources read: [`MULTI_RELAY_AND_DELIVERY_RESILIENCE.md`](../architecture/delivery/MULTI_RELAY_AND_DELIVERY_RESILIENCE.md) in full; [`SEALED_SENDER_DELIVERY_PROFILE.md`](../architecture/delivery/SEALED_SENDER_DELIVERY_PROFILE.md) sections 4 and 5
and the expiry rules of section 7; ADR-0346; the 1:1 route, key, RelaySet and ack code. Not read in full: the other documents
`design_gate.py needs` lists for `crates/om-core`.

## Found

A 1:1 route entry and its delivery key lasted 90 days and nothing renewed them. A probe that ran a chat day by day refused
the send on day 90: every chat older than three months stopped working in both directions.

## Done

- `flows.rs`: `renewal_due` (any published route, or its newest key, has under 45 days left), `renew_routes` (next RelaySet
  version, same routes with 90 days from now, a fresh key per route, sent with `send_set`), `resend_set` (the same signed
  record every `SET_RESEND_MS` = 6 days until acked), `prune_ended_keys` (ended keys go once a newer key for the route is
  held). All run from `maintain_relays` before its early return for hosts with no offers.
- `on_relayset_ack` clears `set_resend` for that version or later (also on a multi-device view); `on_relayset` acks again
  a record it already holds when it is the effective one.
- `state.rs`: `Relationship.set_resend: Option<SetResend>` (skipped when `None`, so stored state is unchanged until a
  renewal).
- `runtime.rs` (loopback only): `drop_expired_queued`, a Home that forgets wrappers past their expiry.
- Tests (`crates/om-core/tests/delivery_quiet_months.rs`): a chat run daily for 200 days delivers both ways on days 100
  and 200 and holds at most two receive keys per side; a contact whose phone is off from day 40 to day 80 (the renewal on
  day 45 expires at the Home) still reaches the other side on day 95. The first fails without renewal, the second without
  the resend. Also run: the om-core unit tests, `routes`, `relayset`, `fan_out`, `device_link`, `peer_head`,
  `delivery_offline_week`, `first_contact`, `devices`, `direct_engine`, `recovery_peer`, `prekey_rotation`,
  `lan_delivery_loopback`; clippy and rustfmt clean.

## Still open

- Both sides away past day 90 (a phone off for about three months): neither can seal to the other; needs the reachability
  repair path or a fresh introduction.
- Renewal runs on a maintenance pass, so a device that is never opened does not renew; the first pass after opening does.
- The web host needs no change (no new host call); a real multi-month run on two devices is the stability-phase evidence.
