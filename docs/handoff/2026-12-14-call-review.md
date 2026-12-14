# AI review of the group-call code: findings and handoff (2026-12-14)

Written by an AI session at the owner's direction. Not an independent audit; the beta still says "not independently
audited; no security claims". Group calls stay off in every release (ADR-0300 rule 7).

Design sources read: ADR-0300 (in full), ADR-0304 rule 4, ADR-0305 (the parts on the grant, the Home and the owner
setting), the review handoff of 2026-12-12 (on branch `claude/recovery-wall-board`). Not read in full, for token budget:
[`CALLS_AND_REALTIME_MEDIA.md`](../architecture/calls/CALLS_AND_REALTIME_MEDIA.md), ADR-0293, ADR-0296 and the domain documents [`tools/design_gate.py`](../../tools/design_gate.py) lists for the touched
paths. The C-1 fix implements ADR-0300 rule 2 as written and departs from nothing.

## Scope

Direct per-device sealed frames (`packages/om-web-platform/src/calls/group-sframe*.ts`), the Room call line
(`apps/web/src/core/RoomCallHost.tsx`, `useGroupCall.ts`), the Home's forwarding room and meter
(`infra/cloudflare-home/src/sfu.ts`, `usage.ts`), the owner's "past the free allowance" setting (`index.ts`,
`@om/home-wire` `media-settings.ts`), and Core's forwarding grant (`crates/om-core/src/calls/forward_grant.rs`, the
grant receipt in `group_call.rs`). Earlier checks still stand: frames open only under the sender's own keys, sframe
open never throws, relay-only SDP and raddr stripping, transforms attach before media.

## Findings

| Id | Severity | Status | Finding |
|---|---|---|---|
| C-1 | medium | fix written, not on main | The web treated anyone this device had a name for as a contact, but Core names pending, closed and blocked relationships too, so direct candidates (IP addresses) could go to people who are not accepted contacts (ADR-0300 rule 2). Core's call view now gives a per-device `contacts` flag (an Active, unblocked relationship with that account, `is_call_contact`); the web uses only that flag. Tests: `groups_flow` `only_an_active_unblocked_relationship_counts_as_a_call_contact`; `useGroupCall.test.tsx` (a named non-contact stays relay-only). |
| C-2 | medium (design question, owner) | open | ADR-0300 rule 5 sends a call with a stranger through forwarding at one participant's Home, and the forwarding grant lets the host choose that Home's origin. When the host is a stranger, every participant's HTTPS requests and media reach a server the stranger runs (or names), so the stranger learns their network addresses. That contradicts rule 2 ("co-members who are strangers never learn each other's addresses"); ADR-0305 rule 3 accepts that the forwarder sees addresses but does not say whose forwarder. Nothing sends this today: the forwarding transport is not built (the mesh wipes `forward` keys). Before it is built, the owner should choose, for example: follow a grant only when the host is a contact (else stay on the direct mesh with relay candidates, or show the call as needing the person's own Home); or prefer the participant's own Home as the forwarder. The same transport must also refuse an origin that resolves to a loopback or private address unless the host is a contact, so a grant cannot make a browser probe the local network. |
| C-3 | low | open | `GET`/`PUT /v1/media/settings` is gated by the queue-creation admission secret. ADR-0305 says only the person who set up the service holds it, but `OM_ADMISSION` accepts several hashes; anyone else given one could raise the paid limit (up to $10,000 a month). A separate owner-settings secret would close it. |
| C-4 | low | open | In a forwarding room, a pull that switches an existing track from the low to the high layer is charged at the high rate only from its next paid minute (at most one minute under-charged). A pull that lists the same track twice is charged twice. |
| C-5 | low | open | A device's own other devices in the call are not "contacts" (no relationship with oneself), so they get relay-only candidates too. Safe; costs TURN bytes. |
| C-6 | low | open | In the group media worker any pipe error, including one peer's connection failing, closes every key and ends the call for this device (`fail`). Availability only; check when the transport is exercised in a browser. |

## Why the C-1 fix is not on main

The commit hook requires `Design-Read` to list every domain the touched paths map to: eight here (`crypto_1to1`,
`discovery_first_contact`, `identity_control_recovery`, `metadata_privacy`, `relay_reachability`,
`time_ordering_events`, `client_endpoint_distribution`, `ux_accessibility_personalization`), about 550 KB of documents.
This job read only the call ADRs above, and the trailer is an attestation of reading, so it was not written. The fix is
saved as a patch outside the repository, in the project's shared files at
`om-patches/2026-12-14-c1-call-contact-flag.patch`; it applies cleanly on main `b1768d7` and its tests pass there. A
later session that has read those domains (or a batch job that reads them once for several fixes) applies it, reruns
the checks below and commits it with the trailers.

## Deferred checks

Run once before the next release that touches this code, batched with the other work: full `make verify` (validator,
docs, phase-1 evidence, TLC), the fuzz targets, and the whole web and Home test suites. This job ran only: `cargo test`
`groups_flow` (the new test) and `groups_bridge`, clippy `-D warnings` and fmt for `om-core` and `om-wasm`, `tsc -b`,
eslint on the touched files, and `useGroupCall.test.tsx`.

## Next

1. Land the C-1 patch after the design reading above.
2. Owner decision on C-2 before the forwarding transport is built.
3. Then the forwarding transport, with the C-2 rule and its V-007 evidence.
4. The recovery wait fix (ADR-0313, `be03a51` on `claude/recovery-wall-board`) is still not on main; it needs a rebase
   onto main and the owner's yes to push, as recorded in the coordinator's memory.
