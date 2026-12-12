# ADR-0307 — Room-scope carriage wire: ConversationEvent kinds 19 and 20 (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive wire freeze). Engineering only: both kinds are W4 values, which no release decoder accepts. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-12
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-12 ("Complete as many as you can autonomously. Make the best decisions to reach our goal for this messaging app.").
- **Implements:** [ADR-0303](ADR-0303-room-scope-data-travels-in-the-room.md) rule 6 and slice 2. **Builds on:** ADR-0165 (additive registries), ADR-0176 (W1 group wire and the event-body overlay), ADR-0262 (services wire), ADR-0264 (bridges wire), ADR-0269 (head observation).

## Decision

1. **Kinds.** `event_kind` 19 is `scope.control_head` and 20 is `scope.installation`. Both are marked W4 in `enum_value_waves`; [`om-w1-event-bodies.json`](../spec/registries/om-w1-event-bodies.json) dispatches their bodies but does not list them in `enum_values`, so a W0, W1 or W3 decoder rejects them as later-wave values (`value_range`) and only a W4 decoder accepts them.
2. **Bodies** ([`room-scope.cddl`](../spec/cddl/room-scope.cddl), `om-numeric-fields.json`):
   - `ScopeControlHead = {0: head_kind, 1: signed_head}`: head kind 1 is a `ServiceControlState` (type 48), 2 a `BridgeControlState` (type 54); `signed_head` is the exact bytes of one `SignedEnvelope` of that type.
   - `ScopeInstallation = {0: record_kind, 1: signed_record, ? 2: signed_head}`: record kind 1 is a `ServiceInstallation` (type 50), 2 a `BridgeMapping` (type 55); `signed_record` is its exact `SignedEnvelope` bytes and `signed_head` the control head it cites, so a receiver can check it without another fetch.
   - Each byte string is 1 to 61440 bytes, which keeps the whole event under the 64 KiB `ConversationEvent` limit. A control head larger than that cannot be carried in a Room; none of the services or bridges vectors comes near it.
3. **Exact bytes, checked by the receiver.** The embedded envelopes are carried as byte strings, not as nested CBOR, so the bytes a controller signed reach every member unchanged. The carriage layer checks only the outer shape; the receiver (ADR-0303 slice 3) decodes each envelope under the W4 registry and verifies it as ADR-0269 rule 2 says. The member who sent the event adds no trust to it.
4. **Capability.** Both kinds carry `required_capabilities ["om.room.scope.v1"]`, so a client without the capability refuses the event as a whole. CDDL cannot express this; Core enforces it on receive.

## Evidence

[`verification/prototypes/room-scope-wire/run.py`](../verification/prototypes/room-scope-wire/run.py) builds [`room-scope-wire-vectors.json.gz`](../verification/vectors/room-scope-wire-vectors.json.gz): 6 positive vectors (service and bridge heads, a head at the size limit, a service installation with and without its head, a bridge mapping) and 24 negatives (missing or out-of-range kind, empty, oversized or mistyped bytes, unknown keys, and a head event carrying an installation body). The embedded service objects are the canonical ADR-0262 vectors. Under a W4 registry the V-005 Rust codec and the Node strict harness agree with every verdict, error class and re-encoding; under the W1 overlay and the plain W0 registry both reject the two kinds as later-wave values; the Rust `cddl` 0.10.7 and Ruby `cddl` 0.12.14 tools agree with all 28 CDDL-expressible verdicts. The product codec replays the file under `Registry::load_w4` and rejects both kinds under W0, W1 and W3 ([`room_scope_vectors.rs`](../crates/om-codec/tests/room_scope_vectors.rs)).

## Limits

One agent family wrote the generator, the registry entries and the CDDL; the two codecs and the two CDDL tools share no code with it or each other, which is not independent review. Signatures in the embedded objects are the structural placeholders of the services-wire vectors; the bridge envelopes are opaque bytes at this layer.

## Departure

None from audited text.
