# Recovery wait: why the ADR-0154 gap credit alone does not shorten a lost-all recovery, and one question

AI crypto review follow-up · 2026-12-12 · from finding F4-1 of area 4

**Written by an AI session at the owner's direction (2026-12-12). Not an independent audit.** Nothing was built or
changed by this report.

## Design sources read

- Read in full: ADR-0154 (runtime segments and the web gap credit), ADR-0190 sections 4 to 7 and "Not decided here"
  (contact-side verification and the authenticated sweep), ADR-0201 sections 2 to 5 (Home recovery store, inbox and
  veto board).
- Read in the relevant parts: [`RECOVERY_AND_BACKUP_POLICY.md`](../architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) (verifier-local delay),
  [`TIME_AND_EXPIRY_SEMANTICS.md`](../architecture/events/TIME_AND_EXPIRY_SEMANTICS.md) section 2, [`ACCOUNT_CONTINUITY_AND_CONTROL.md`](../architecture/identity/ACCOUNT_CONTINUITY_AND_CONTROL.md) (no global
  recovery clock), relay-status deviations D73, D88 and D118.
- Code read: `flows/recovery_watch.rs`, `flows/recovery_peer.rs` (evaluation and tick), `host.rs` (`MonotonicSample`,
  the recovery `NetCall`s), `packages/om-core-wasm/src/recovery-ticker.ts`.
- Not read: ADR-0131 and ADR-0147 in full (their rules are restated in ADR-0154 and the recovery policy).

## The problem (F4-1)

When someone loses every device and recovers with their recovery key, each contact's device waits the recovery delay
(72 hours on Recommended) before it accepts the new device. On the web each contact counts only the time its own app
is open (D73, D88), so for most contacts the wait takes weeks.

## What the design already allows, and why it is not enough

ADR-0154 lets a web verifier on Recommended also count the wall-clock time between app sessions, under guards, but
only if, before accepting, it completes a final check: an authenticated refresh of the recovering account's state from
a known route, showing no veto and no newer head. ADR-0190 section 7 makes that check concrete: the contact asks the
account's **live control devices** over the session, and the check is complete when one of them answers.

In the case F4-1 is about, every device is lost, so no live device can answer. ADR-0190 says so itself ("Not decided
here" 2): such a contact falls back to the strict timer. Building the gap credit exactly as written would therefore
leave the lost-all wait unchanged. Where a live control device does exist, the owner can already approve the new device
at once ("That was me"), so the gap credit would rarely matter there either.

ADR-0190 named the fix it did not make: "a readable veto-or-head record on the Home would fix it but is new Home
surface and is not invented here."

## What has changed since

ADR-0201 (later than ADR-0190) built a veto board on the Home: a live controller that vetoes posts the signed veto
there, and anyone who knows the request digest can read the board (`GET /v1/recovery/requests/{digest}/vetoes`,
public). Core already has the `RecoveryVetoRead` call. Every veto on it is signed and checked by the reader; the Home
cannot forge one, but it can withhold one.

## Proposal (needs the owner's yes)

Let a web contact on Recommended that used the gap credit complete its final check in either of two ways:

1. as now, an authenticated answer from a live control device (ADR-0190 section 7); or
2. a read of the veto board for that request, in the current app session and after its own wait has run, at a Home the
   contact already knew for that person **before** the recovery began (from its own pinned relationship, never from
   the recovery notice, which the recovering side writes), finding no valid veto.

Everything else in ADR-0154 stays: forward-only wall high-water mark, no credit under Hardened or Maximum Privacy,
never transferred, never restored from backup, the basis recorded locally. Native apps keep the boot-session clock.

**What it costs.** An attacker who holds someone's recovery key, can move one contact's device clock forward by days,
and whose target's live devices neither push a veto to that contact nor post one to the Home board in time, could get
that one contact to accept early. ADR-0154 already accepts this risk for Recommended web contacts (T-132); option 2
replaces "a live device answered" with "the account's Home showed no veto". It also trusts that Home not to hide a
veto that was posted, which is new: today a Home is never a veto authority (ADR-0131 section 6, ADR-0201 section 3).
The in-session veto push (ADR-0190 3.3) still reaches the contact directly whenever the owner has a live device.

**What it gains.** A recovered person can talk to their web contacts again about three days after recovering, instead
of weeks later.

**Why it is not built yet.** It makes the Home's answer part of the acceptance rule, which ADR-0190 left undecided on
purpose and which the AGENTS design gate says not to decide without the operator. It also needs the contact to keep
the person's Home list from before the recovery, and a small new ADR that records the decision and its residual risk.

## If the answer is no

The strict timer stays (D73), and the gap credit is not worth building on its own: without option 2 it changes the wait
only for a verifier that a live control device can answer, where the owner can already approve at once.
