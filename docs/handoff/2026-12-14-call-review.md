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
| C-1 | medium | fixed on main 2026-12-14 | The web treated anyone this device had a name for as a contact, but Core names pending, closed and blocked relationships too, so direct candidates (IP addresses) could go to people who are not accepted contacts (ADR-0300 rule 2). Core's call view now gives a per-device `contacts` flag (an Active, unblocked relationship with that account, `is_call_contact`); the web uses only that flag. Tests: `groups_flow` `only_an_active_unblocked_relationship_counts_as_a_call_contact`; `useGroupCall.test.tsx` (a named non-contact stays relay-only). |
| C-2 | medium | decided 2026-12-14; built on the participant's side 2026-12-14 | ADR-0300 rule 5 sends a call with a stranger through forwarding at one participant's Home, and the forwarding grant lets the host choose that Home's origin. When the host is a stranger, every participant's HTTPS requests and media reach a server the stranger runs (or names), so the stranger learns their network addresses. That contradicts rule 2 ("co-members who are strangers never learn each other's addresses"); ADR-0305 rule 3 accepts that the forwarder sees addresses but does not say whose forwarder. Nothing sends this today: the forwarding transport is not built (the mesh wipes `forward` keys). Before it is built, the owner should choose, for example: follow a grant only when the host is a contact (else stay on the direct mesh with relay candidates, or show the call as needing the person's own Home); or prefer the participant's own Home as the forwarder. The same transport must also refuse an origin that resolves to a loopback or private address unless the host is a contact, so a grant cannot make a browser probe the local network. **Decision (2026-12-14, the coordinating session under the owner's standing word):** a device follows a forwarding grant only when the host is an accepted contact of that device (Active, not blocked; Core's `is_call_contact`); otherwise the call stays on the direct mesh with relay-only candidates toward non-contacts, or ends for that device. Recorded in ADR-0305, "Whose forwarder". The private-origin refusal above is still advised as a second guard. **Built (2026-12-14):** Core drops a grant from a host who is not this device's own or an accepted contact's (`host_not_a_contact`); the web's seat client refuses a Home on a private or local address; past 4 devices with no such grant the call ends for this device after 20 seconds (ADR-0305, "The web client follows a grant"). |
| C-3 | low | fixed on main 2026-12-14 | `GET`/`PUT /v1/media/settings` is gated by the queue-creation admission secret. ADR-0305 says only the person who set up the service holds it, but `OM_ADMISSION` accepts several hashes; anyone else given one could raise the paid limit (up to $10,000 a month). A separate owner-settings secret would close it. **Deferred:** a new secret changes ADR-0305's "owner admission only", the Home's setup and the settings screen, and the owner must create it, so it needs its own ADR, not a small fix. **Fixed without a new secret:** only the media owner's admission hash opens the setting (`OM_MEDIA_OWNER`, or the only `OM_ADMISSION` hash); with several hashes and no `OM_MEDIA_OWNER` it answers `not_found`. Test: `admission.test.ts` PC-X07. |
| C-4 | low | fixed on main 2026-12-14 | In a forwarding room, a pull that switches an existing track from the low to the high layer is charged at the high rate only from its next paid minute (at most one minute under-charged). A pull that lists the same track twice is charged twice. **Fix:** a switch to a dearer layer now pays the rest of the current minute at the new ceiling at once (a cheaper one is not refunded), and a pull that lists a track twice is refused with `invalid_request`. Tests: `sfu.unit.test.ts`, `sfu.test.ts`. |
| C-5 | low | fixed on main 2026-12-14 | A device's own other devices in the call are not "contacts" (no relationship with oneself), so they get relay-only candidates too. Safe; costs TURN bytes. **Fix:** Core's `call_contacts` counts a device of this device's own account as a contact, so the one-to-one privacy level decides, as for a contact (reading ADR-0300 rule 2 as being about other people). Test: `groups_flow` `own_other_devices_count_as_call_contacts`. |
| C-6 | low | fixed on main 2026-12-14 (needs a browser run) | In the group media worker any pipe error, including one peer's connection failing, closes every key and ends the call for this device (`fail`). Availability only; check when the transport is exercised in a browser. **Deferred:** keeping a call up after one peer fails changes how the mesh reports and retries peers, which needs a browser run to test, so it goes with the forwarding transport work. **Fixed:** one pipe ending ends only that pipe; only losing the sending key ends the call. Not yet run in a browser. |

## How the C-1 fix landed

The patch was applied on main on 2026-12-14 by a later job; its commit message says which design domains were read
and which were checked only in outline.

## Deferred checks

Run once before the next release that touches this code, batched with the other work: full `make verify` (validator,
docs, phase-1 evidence, TLC), the fuzz targets, and the whole web and Home test suites. This job ran only: `cargo test`
`groups_flow` (the new test) and `groups_bridge`, clippy `-D warnings` and fmt for `om-core` and `om-wasm`, `tsc -b`,
eslint on the touched files, and `useGroupCall.test.tsx`.

The C-4 and C-5 fixes (2026-12-14) ran only: `cargo test` `groups_flow` and `chat_forward` (clippy's fix for that
test's useless `.into()` calls rode along), clippy `-D warnings` and fmt for `om-core`, `sfu.unit.test.ts` and
`sfu.test.ts`, eslint and `tsc -b` in the Home. The rest waits for the batched run above.

The forwarding job (2026-12-14) ran only: `cargo test` `group_call` and `groups_flow`, `tsc -b`, eslint on the touched
files, `mesh.test.ts`, `media-sfu.test.ts`, `GroupCallBar.test.tsx`, `useGroupCall.test.tsx`, and the Home's
`admission.test.ts` and `media.test.ts`. `tsc -p infra/cloudflare-home` needs the Workers types, which this workspace
does not generate; it waits for the batched run.

The host-side job (2026-12-14) ran only: `make check`, `cargo test` `groups_flow`, clippy `-D warnings` and fmt for `om-core`
and `om-wasm`, `tsc -b`, eslint on the touched files, and vitest on `apps/web/src/core` and `packages/om-provider-http/src`
(`Shell.test.tsx` needs the wasm build and waits for the batched run).

## Next

1. C-1 landed on main (2026-12-14).
2. C-2 decided (ADR-0305, "Whose forwarder").
3. C-4 and C-5 fixed on main (2026-12-14); C-3 and C-6 deferred, reasons in the table.
4. The participant's side of the forwarding transport landed with the C-2 rule, C-3 and C-6 (2026-12-14): Core's
   `host_not_a_contact`, `@om/provider-http` `createSfuParticipantClient`, the mesh's forwarded mode. Tests: `group_call`
   and `groups_flow` (C-2), `media-sfu.test.ts`, `mesh.test.ts`, `admission.test.ts` PC-X07.
5. The host's side landed (2026-12-14, ADR-0326): the first device in rule 5's order whose own Home offers forwarding and
   holds its admission secret creates the room (later devices wait 3 s per place), seats only its own devices and accepted
   contacts (Core refuses `forward_call` otherwise, `recipient_not_a_contact`), sends every seat a fresh grant on each roster
   change, revokes a seat on a leave or rejoin, and deletes the room when it leaves or yields to an earlier host. Tests:
   `groups_flow` `a_host_never_seats_a_device_that_is_not_its_contact`, `groupCallHost.test.ts`, `media-sfu.test.ts`.
6. Next: a browser run of a forwarded call (C-6 included) and its V-007 evidence; then the small gaps ADR-0326 lists (return
   to direct when a call shrinks, 720p for a speaker, "can't be reached privately" for devices outside the host's room).
   Group calls stay off.
