# ADR-0335 — Rooms reach people in signed releases at the tested size; larger Rooms, group calls and other scopes stay off (operator; additive)

- **Status:** Accepted (operator, 2026-12-15). Changes what a signed web release offers; no wire, crypto, registry or Core change. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-15
- **Decided by:** the operator ("Yes you can add it. you can also turn on the rooms thing and all the other jobs that you completed and deemed good.", 2026-12-15), applied by a thread session under the operator's delegation of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Amends:** [ADR-0301](ADR-0301-rooms-hidden-in-signed-releases.md) decision 4 (the reviewed one-line change it named is made here). Waives, for the `om-open-beta-1` release only, [ADR-0177](ADR-0177-authorize-groups-engineering.md) point 2 (the V-004 two-implementation partition harness, the V-009 corpus on every conforming implementation and the V-019 interoperable migration block any beta release of groups). Those items stay open as pre-release items for any later release that makes claims.

## Design sources read

Read in full: ADR-0301. Read in part: ADR-0177 (points 2 and 3), ADR-0314 (decision 3 and consequences), ADR-0324 (title and context), and the validator's ADR-0130 release-gate check. Not read for this change: the other documents and ADRs the design gate lists for `client_endpoint_distribution`, `discovery_first_contact`, `relay_reachability` and `ux_accessibility_personalization`. The change turns on entry points that every engineering build already has and adds nothing new a person can do there.

## Context

ADR-0301 kept Rooms out of signed releases until their gates passed or were waived, and said the intended moment was when new Rooms start on the post-quantum profile. New Rooms now start on profile 3 (ADR-0306), capped at 256 devices with a client cap of 32 members. The second batched pre-release check of 2026-12-15 ([`2026-12-15-prerelease-batch-2.md`](../docs/handoff/2026-12-15-prerelease-batch-2.md)) passed TLC, Core, every wasm variant, the web tests (including the two-real-Core group suites), both CDDL tools on the group wire and a fuzz smoke. No public release gate in [`machine/public_release_gates.jsonl`](../machine/public_release_gates.jsonl) applies to the `groups` scope.

## Decision

1. `ROOMS_IN_RELEASE` is true, so a signed release offers Rooms exactly as engineering builds do: profile 3, the 256-device limit, the client cap of 32 members. `om-open-beta-1` lists `groups` among its scopes, with this ADR as its waiver record.
2. The larger-rooms switch (`largeRooms`, profile 4, 512 devices) stays off in every release. ADR-0314's consequences and ADR-0324 require a phone measurement under the V-022 budgets at 512 and 2,000 leaves before profile 4 ships, and none has been made.
3. Rooms of 2,000 devices (Home fan-out, ADR-0332) stay design only.
4. Group calls stay off (`VITE_OM_GROUP_CALLS` unset in releases): the forwarded-call browser run of ADR-0305 has not been done.
5. Link previews stay a per-device setting, off by default (ADR-0327); on-under-Recommended still waits for PR-007.
6. The scope engines behind capability flags (local delivery, services and bots, plugins, bridges, portability, communities and publications) stay off in releases: their gate evidence (the fuzz CPU-hour budgets, second implementations, real-device runs) is not in.

## Consequences

- The next signed release offers Rooms. Nothing is released by this ADR; signing stays the operator's step.
- Rooms made by beta users are post-quantum (profile 3); a later move to profile 4 is the in-place limit raise of ADR-0328.
- An invitation from a beta user can now be answered by another beta user; the ADR-0301 consequence about unanswered invitations no longer applies to releases.

Design-Departures: ADR-0177 point 2 (waived above for `om-open-beta-1`).

## Amendment (2026-12-18, ADR-0340)

Construction phase: this ADR's release gate is now evidence gathered after release, due before the stability phase, not a blocker for the first real release. See [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md) for what ships on and what stays off.
