# ADR-0288 — Typing hints on the open direct channel: engineering build of ADR-0204 / ADR-0235 (delegated; additive)

- **Status:** Delegated design decision (engineering only; additive). Typing hints stay behind the engineering `local_delivery` capability flag, off in every release. ADR-0235's release conditions are not discharged here: the independent different-vendor metadata ruling and the TYPE-04 transport evidence remain open.
- **Date:** 2026-12-11
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.")
- **Scope:** the Core rules, the wire frame, the device-local switches and the reference UI for typing hints on a direct channel that is already open. No Home API, relay, sync, export, event or Room change.
- **Builds on:** ADR-0204 (typing accepted with gates), ADR-0235 (metadata ruling, TYPE-01..04), ADR-0158 (LAN channel and pair seed), ADR-0194 (additive frame kind 8), ADR-0257 (engineering authorization of `local_delivery`), ADR-0181 (UI-11 single-use confirmations).

## Design sources read

The design gate (`python3 tools/design_gate.py needs`) for this change set named nine domains: client_endpoint_distribution, crypto_1to1, discovery_first_contact, identity_control_recovery, metadata_privacy, provider_deployment_supply_chain, relay_reachability, time_ordering_events, ux_accessibility_personalization. Every document and ADR it listed was read in full, the constitution through its digest. The ones that shaped this decision: ADR-0204, ADR-0235, ADR-0158, ADR-0194, ADR-0257, ADR-0181, ADR-0185 and HOME_WAKE_CHANNEL, METADATA_THREAT_MODEL, SECURITY_PRIVACY_PROFILES, MESSENGER_BASELINE_V1, TIME_AND_EXPIRY_SEMANTICS, CANONICAL_ENCODING, ENDPOINT_COERCION, the ux/ documents and UI_CORE_PLATFORM_CONTRACT.

## Context

ADR-0204 accepted typing hints with gates and ADR-0235 set the metadata rules and the test vectors, but nothing was built. ADR-0235 leaves three things to the implementation: how the two switches are stored and confirmed, how a hint frame fits next to the frozen LAN frame registry, and how Core decides that a channel qualifies.

## Decision

1. **Two switches per identity profile, both off.** `send` ("let them see when I'm typing") and `show` ("show when they're typing") are independent and device-local in that profile's Core state. They default to off, survive a restart, never enter sync, export or backup, and one never turns the other on. Turning either off always works.
2. **Maximum Privacy asks with a Core-minted ticket.** At Maximum, a change that turns a direction on is refused the first time with a single-use ticket. The confirm surface shows that activity timing is shared with the contact and sends the same change again with that ticket. Core binds the ticket to the exact change and the switches it was refused against, spends any outstanding ticket on the next change attempt whether or not it matches, and lets it lapse after five minutes. This is UI-11's rule (ADR-0181) applied engine-locally, because the switches are a scope-engine command, not a platform intent; a UI flag that only says "acknowledged" would let any caller skip the warning. At Hardened and Custom the request itself is enough, and since the direct channel is unavailable at every level above Recommended (ADR-0158 section 9), no hint flows there anyway.
3. **Core decides whether a channel qualifies.** A hint may be sent or shown for a conversation only when all hold: the privacy level allows the direct channel at all (rank 0), the 1:1 relationship is active and not blocked, the pair seed that binds the direct channel exists (ADR-0158 section 3), and the matching switch is on. A Room, an invite-seeded channel or an unknown conversation never qualifies. The receiver checks the channel's contact itself; a frame that does not qualify or does not parse is dropped silently.
4. **A hint never opens anything.** Typing runs only on a direct channel already open for another reason. It never opens a connection, never deposits to or polls a Home, never asks for a wake or push, and never retries. Nothing is persisted, logged, synced or turned into an event.
5. **Timing.** The sender sends a start at most every 4 seconds and a stop only while a start may still show. The receiver shows a start for 8 seconds after the last accepted start, on its own monotonic clock, ignores starts that come faster than 4 seconds, and keeps no peer time.
6. **Its own frame struct, frozen frames untouched.** The frame is ADR-0235's `{0:1, 1:9, 16:1|2}` (`a3000101091001` start, `a3000101091002` stop), added to [`lan.cddl`](../spec/cddl/lan.cddl) as `lan-typing`. In the registry it is a separate `LanTypingFrameV1` with its own one-value kind enum `lan_typing_frame_kind`, so `LanFrameV1`, `lan_frame_kind` and their frozen vectors stay byte-for-byte as they were. The codec tries the typing struct first and otherwise checks `LanFrameV1`. Typing is deliberately not part of the generic frame encoder: only the typing path builds it. The Python prototype and the Rust codec carry the TYPE-01 vectors (30 accepted, 210 refused).
7. **Shown only in the open conversation.** The indicator is a plain line in the conversation view that is open, never in the list, a notification, a badge or a background task, and it is announced politely to assistive technology. A hint is only started from the composer and only shown on screen, so it is foreground-only as ADR-0235 requires; it never wakes a closed app (ADR-0185).

## What stays open

- ADR-0235's release gate: the independent different-vendor metadata ruling and TYPE-04 (inspection of the real direct session and packet captures with and without typing). A mock channel does not discharge it.
- Release of `local_delivery` itself (two independent implementations over a real LAN, ADR-0257).

## Consequences

Engineering builds can try typing hints end to end on the LAN direct channel. Release builds are unchanged. The Core tests cover TYPE-02 and TYPE-03 (`crates/om-core/src/typing.rs`, `crates/om-core/tests/typing_core.rs`), the codec covers TYPE-01 (`crates/om-codec/tests/lan_typing_vectors.rs`), and the host and UI tests cover the switches, the Maximum ticket and the indicator.
