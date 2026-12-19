# A 1:1 chat comes back after both phones were off for months, 2026-12-19

Roadmap row: "Messages arrive reliably, in order, while the other person is offline". Decision:
[ADR-0352](../../decisions/ADR-0352-one-to-one-chat-back-through-a-fresh-introduction-after-both-sides-were-away.md). Closes the first "Still open" line of
[`2026-12-19-one-to-one-keys-renewed.md`](2026-12-19-one-to-one-keys-renewed.md) (ADR-0350 residual).

Design sources read: [`REACHABILITY_AND_OBJECT_REPAIR.md`](../architecture/delivery/REACHABILITY_AND_OBJECT_REPAIR.md) in full, ADR-0350 and ADR-0206 in full, the
first-contact bind, re-link and session-replacement code. Not read in full: the other documents `design_gate.py needs`
lists for `crates/om-core`.

## Found

With both phones off from day 40 to day 140, every route and delivery key each side held for the other ended on day 90
and neither could send its renewal: the chat was dead on both sides. A fresh invite between the two made a second chat,
and even that never finished: each device holds one session per peer device, so the new chat's first session was
refused (`SessionConflict`).

## Done

- `flows/recovery_peer.rs`: `unreachable(rel)` (no live entry with a live established key for the first-contact device
  or any other known device of the contact); `check_reconnect_binding` now also sets `relink` when the fresh
  introduction is from the same device as an active chat that is unreachable; `relink_is_current` accepts that case;
  `relink_replaces_session(fresh, dev)` lets the fresh relationship's first session from that device replace the held
  one while it is still being bound.
- `flows.rs`: the inbound path's `replace` flag (session replacement "only when we asked") also takes
  `relink_replaces_session`.
- Everything after that is the existing ADR-0206 re-link: the fresh relationship moves under the old conversation id,
  old messages become read-only history in the same thread, unsent ones are marked not sent.
- Tests (`crates/om-core/tests/delivery_quiet_months.rs`): both phones off day 40 to day 140, the old chat cannot send;
  then a fresh invite (`..._through_a_fresh_invitation`) or a look-up of `alice@loopback.test`
  (`..._through_an_address`) is accepted, and each side keeps exactly its one old chat, with "hello" in its history,
  delivering both ways on day 141 and still on day 240. Both fail without the change (a second chat appears). Also run:
  om-core unit tests, `recovery_attempt`, `recovery_peer`, `device_link`, `first_contact`, `discovery`,
  `delivery_offline_week`, `devices`, `fan_out`, `groups_carriage_2b`, `direct_engine`; clippy and rustfmt clean.

## Still open

- The UI does not yet say "this chat can't reach them; ask for a new invite or look up their address"; a send is
  refused as unavailable. A small view flag from `unreachable` would let it.
- If only one side is unreachable at bind time, only that side re-links (see ADR-0352 residual).
- No automatic recovery descriptor (no new invite needed) is built; the web host needs no change (no new host call).
