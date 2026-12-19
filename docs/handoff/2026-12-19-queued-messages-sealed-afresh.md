# Queued 1:1 messages sealed afresh after a long time offline, 2026-12-19

Picked from [`ROADMAP.md`](../../ROADMAP.md)'s construction checklist: "Messages arrive reliably, in order, while the other person is
offline" was the first row not yet solid, and it can be built and tested in the cloud workspace. Plugins and bridges were moved
after the first real release in the same push ([ADR-0345](../../decisions/ADR-0345-plugins-and-bridges-after-the-first-real-release.md)).

Design sources read: [`SEALED_SENDER_DELIVERY_PROFILE.md`](../architecture/delivery/SEALED_SENDER_DELIVERY_PROFILE.md) sections 5, 7 and 11; [`TIME_AND_EXPIRY_SEMANTICS.md`](../architecture/events/TIME_AND_EXPIRY_SEMANTICS.md) (whole);
the envelope rules of [`RELAY_AND_DELIVERY_ARCHITECTURE.md`](../architecture/delivery/RELAY_AND_DELIVERY_ARCHITECTURE.md); the Home's `sealedExpiry` and retention limits (`infra/cloudflare-home/src/rules.ts`,
`limits.ts`); the outbox, failover and `net_result` code in `crates/om-core/src/flows.rs`. Not read in full: the other documents
`design_gate.py needs` lists for `crates/om-core` (crypto, discovery, identity, metadata, the rest of relay and time). No wire object,
label, stored field or vector changes.

## The gap

Core sealed each 1:1 deposit once, when the message was written, with a wrapper that expires a week later
(`WRAPPER_TTL_S`), and resent exactly those bytes until the Home answered. So:

- a message written on a phone with no signal for more than a week was refused by the Home as `expired` when the phone came
  back, and showed as failed for good (`Rejected { expired }`, no resend);
- a message that waited six days before it reached the Home was kept there for one day only, because the Home keeps a wrapper no
  longer than its own expiry; a recipient offline that week lost it.

## Done

- `crates/om-core/src/flows.rs`: `refresh_wrappers` runs after every transition (in `maintain_relays`). A queued deposit whose
  wrapper was sealed more than a day ago (`WRAPPER_REFRESH_S`) is sealed afresh for the same route (or the peer's first sealable
  route when that one is gone), with a full week from now: a fresh `delivery_id`, the same inner envelope and EventID, so the
  recipient deduplicates as for failover. Nothing changes when the peer's delivery key ends sooner anyway.
- The same file, `net_result`: when the Home refuses a deposit as `expired` and its wrapper really has run out, it is sealed afresh
  and stays queued instead of failing the message. A second `expired` finds a fresh wrapper and fails the message as before (an
  expired deposit capability, for example), so it cannot loop.
- A message held up for less than a day keeps its exact bytes, so exact-retry idempotency at the Home is unchanged.
- `crates/om-core/src/runtime.rs`: the loopback Home can be given a wall clock (`set_home_clock`) and then refuses expired
  wrappers like the real Home.
- Tests: `crates/om-core/tests/delivery_offline_week.rs` (a message written eight days offline arrives and is stored with a full
  week; the refusal path alone; a six-hour outage resends the exact bytes). Each of the first two fails with its half of the fix
  removed. Also run: `routes`, `fan_out`, `relayset`, `first_contact`, `devices`, `direct_engine`, `chat_disappearing`,
  `attachments`.

## Still open

- Real multi-day use on real phones (after the first real release).
- Room (group) frames have their own outbox and route expiry (`group_carriage`); not looked at in this job.
- The next checklist row an agent can work on here is the guided free Cloudflare setup ("no non-technical person has finished it
  yet"): look for steps a person who cannot configure Wi-Fi would get stuck on.
