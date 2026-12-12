# ADR-0313 — A web contact's wall-assisted recovery wait may finish its final check by reading the veto board (operator decision)

- **Status:** Accepted (operator decision of 2026-12-12 05:01Z, "Yes, build it", to option 2 of [`2026-12-12-recovery-wait-gap-credit-question.md`](../docs/reports/2026-12-12-recovery-wait-gap-credit-question.md)). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** the operator; written by an AI session at the operator's direction.
- **Amends:** ADR-0154 (the final check of the web gap credit), ADR-0190 ("Not decided here" 2: the lost-all case), relay-status deviations D72 and D73.
- **Builds on:** ADR-0131 section 6 and ADR-0201 sections 2 to 5 (the Home veto board and `RecoveryVetoRead`), ADR-0190 section 7.

## Context

When someone loses every device and recovers with their recovery key, each contact waits the recovery delay (72 hours on Recommended) before it accepts the new device. A web contact counts only the time its app is open (D73, D88), so for most contacts the wait took weeks. ADR-0154 lets a Recommended web verifier also count the wall time between app runs, but only after a final check that ADR-0190 section 7 makes an answer from a live control device. In the lost-all case no such device exists, so the gap credit alone changed nothing. The veto board of ADR-0201 now gives a readable place where a live controller's veto is kept.

## Decision

1. **Process-only clocks.** A host whose monotonic clock lasts only as long as the process (a page's `performance.now`) says so with `MonotonicSample.processOnly`. The web recovery ticker sets it on every reading. Native hosts never set it and never earn wall credit.
2. **Wall credit, ADR-0154 guards unchanged.** On Recommended only, for a `processOnly` reading in a new runtime segment, a tracked recovery earns `max(0, now - high_water)` of wall time; the high-water mark only rises, so a backward clock earns nothing and a range already passed is never earned twice. Wall time inside one run is not wall credit (the monotonic clock covers it). The credit is local, never sent, never in a backup. Wall credit is used only while the monotonic credit alone has not run the delay.
3. **The Homes come from before the recovery.** When a contact first sees the request it snapshots up to four `https` Homes of the account from its own pinned relationship (`peer_relays`), never from the notice. A record with no Home (including any record from before this ADR) keeps the strict timer.
4. **The final check is a clean board read.** After the counted wait has run, the contact reads the veto board for the request at every one of those Homes. It accepts only on a later reading of the same runtime segment, when every Home answered, no answer was a full page (8 or more items, which may hide a veto) and no valid veto was found. Every valid veto on the board ends the recovery as any veto does. A refused, unanswered or unclean round is tried again after 10 minutes of the segment's own time; a new segment discards the round. The accepted record notes `timerBasis: wall_assisted`.
5. **Unchanged:** Hardened and Maximum keep the strict timer and the contact's confirmation; the in-session veto push (ADR-0190 3.3) still reaches the contact directly; a live controller can still approve at once ("That was me").

## Residual risk (accepted by the operator)

- A Home can withhold a veto that was posted. Today's Home was never a veto authority (ADR-0131 section 6); for this one case its answer is part of the acceptance rule.
- An attacker who holds the RecoveryRoot, can move one contact's clock forward by days, and whose target's live devices neither push a veto to that contact nor post one to the board in time, can get that one contact to accept early (already T-132 under ADR-0154).
- The board shows vetoes only. A superseding head still reaches the contact only by ordinary pushes.
- A request kept away from the owner's inbox draws no veto, exactly as with the strict timer.

## Consequences

- A person who lost every device can talk to their web contacts again about three days after recovering instead of weeks later.
- D72 still holds (the interval starts at the first host tick); D73 now reads "no sweep; gap credit only as ADR-0313 allows".
- Engineering: `MonotonicSample.process_only`, `PeerRecoveryRec.wall` and `timer_basis`, `Purpose::PeerRecoveryBoard`; tests in `crates/om-core/tests/recovery_peer.rs`; the loopback refuses a board read at a blocked Home.
