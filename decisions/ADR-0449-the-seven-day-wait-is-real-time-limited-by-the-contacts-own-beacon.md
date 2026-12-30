# ADR-0449 — Hardened and Maximum Privacy wait 7 days in real time, limited by the contact's own Beacon (operator decision)

- **Status:** Accepted (operator decision of 2026-12-30: "Yes build both", to a 7-day wait and to counting closed time with it). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-30
- **Decided by:** the operator; written by an AI session at the operator's direction.
- **Amends:** ADR-0154 rule 3 (the web gap credit was Recommended only), ADR-0313 decision 5 (Hardened and Maximum kept the strict timer), R-340.
- **Builds on:** ADR-0313 (the final veto-board check), ADR-0190 (the contact flow), [`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) 10.6 (7 days for Hardened and Maximum Privacy).

## Context

The design has always given Hardened and Maximum Privacy a 7-day wait (RECOVERY_AND_BACKUP_POLICY 10.6). Core used 72
hours for every level. A 7-day wait alone would not have worked on the web: a Hardened or Maximum contact counted only
the time its app was open, so seven days of wait would have taken months of ordinary use. The operator asked why it
could not be real time, and whether that brings weaknesses. The one weakness is the clock: a web app sees the phone's
wall clock, and whoever can set it forward can end the wait early.

## Decision

1. **7 days.** A safety code made while the level is Hardened, Maximum Privacy or Custom sets the policy delay to 7
   days. Recommended stays at 72 hours. A code that already exists keeps its wait until a new one is made, and a
   completed recovery keeps the policy it had.
2. **Closed time counts on every level.** A `processOnly` contact earns ADR-0154 gap credit on every level, under the
   guards of ADR-0313 unchanged (the Homes it knew before the recovery, then one clean read of every veto board). A
   Hardened or Maximum Privacy contact must still press "Yes, it's them".
3. **The contact's own Beacon limits the count.** The contact's own Beacon is a Home it receives this person's messages
   on that is not one of the recovering account's Homes. The reference Home answers `GET /v1/time`
   ([`home-api.md`](../spec/protocol/home-api.md) 3.8). The contact asks when it first sees the request, and again when
   its phone says the wait has run. The counted wait is the phone's count, but no more than the larger of the time that
   passed on that Beacon and the time the app itself measured while running.
4. **The Beacon never adds time.** A Home's clock can only hold a wait back, so ADR-0131 section 6 and ADR-0147 ("Home
   time never credits elapsed time") hold as written.
5. **Fallbacks.** A contact with no Beacon apart from that account's Homes, or whose Beacon is too old to answer
   `GET /v1/time`, goes by the phone's clock, as Recommended contacts have since ADR-0313. A Beacon that does not answer
   holds the wait at what the app measured and what the Beacon last confirmed.

## Why not a public time service

The secure forms (NTS, Roughtime) need raw network sockets, which a web app does not have, and a third party's HTTPS
clock would be a new service that learns when a recovery is pending. The contact's own Beacon is already trusted with
its mail, keeps synchronized time, and the request carries nothing.

## Residual risk

- A contact with no Beacon of its own, or an old one, can be made to accept early by someone who can move its phone's
  clock forward and keep every veto away from it (T-132). Under Hardened and Maximum Privacy the person still has to
  confirm.
- Recommended contacts gain the same Beacon limit, so T-132 narrows for them.
- The veto board keeps items 14 days. A contact whose app stays closed longer than that may not see a veto there
  (already so under ADR-0313).
- A contact that is a guest on a third person's Beacon asks that Beacon the time, which tells it nothing beyond that a
  device asked.

## Consequences

- A person on Hardened or Maximum Privacy who makes a new code gets their account back with web contacts about 7 days
  after recovering, each contact confirming.
- Release note: accounts keep their 72-hour wait until they make a new safety code; contacts need the update; a Beacon
  needs the update before it can limit the clock.
- Engineering: `HARDENED_DELAY_SECONDS`, `NetCall::BeaconTime`, `WallAssist.own_*`, `Purpose::PeerRecoveryClock`,
  `GET /v1/time`; tests in `crates/om-core/tests/recovery_peer.rs`; model in
  [`verification/bounded/recovery_timer_adr0154.py`](../verification/bounded/recovery_timer_adr0154.py).
