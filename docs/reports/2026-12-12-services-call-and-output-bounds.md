# Services: tool calls per invocation and outputs per root are bounded

Date: 2026-12-12. Scope: `services_bots` (ADR-0258), slices 5 and 6 of [`2026-11-23-services-bots-build-plan.md`](2026-11-23-services-bots-build-plan.md). Decision: [`ADR-0297`](../../decisions/ADR-0297-service-call-and-output-bounds.md). Engineering only; off in every release (ADR-0268). Nothing here is independent review.

**Result:** the two loop limits that the V-011 prototype had and the product lacked are now in the product: 8 tool requests per invocation, refused ones included, and at most 3 outputs per root invocation with no repeat. The two single-service loop cases of the V-011 corpus now replay against product code and pass.

## What was built

- `service_broker::Flow` counts every request (`request`, `fetch`, `propose`) and refuses the ninth with `CallBudget`.
- `service_automation::OutputGuard` admits an output under a root invocation only if the same output was not posted under that root and fewer than 3 were. It remembers 256 roots per service and forgets the oldest first.
- `plugin_component::author` runs every component event through the guard before anything is signed. The identity is the event's conversation, kind and body, so a fresh event id or clock does not make a repeat new.
- `om-wasm` reports `call_budget` from `service_broker_request`.

## Evidence

| Check | Result |
|---|---|
| `tests/service_broker.rs` | Pass (11 tests), including refused requests counting toward the budget and the per-root output guard with its eviction. |
| `tests/service_injection_corpus.rs` | Pass: the 43 non-loop cases as before, plus `loop_repeated_output` (1 of 6 identical sends posted) and `loop_send_budget` (3 of 10 posted). |
| `tests/plugin_component.rs` | Pass (20 tests), including a repeat with a new event id refused before signing. |
| `make core-check` | Pass. |

## Still open in this scope

The three loop cases that need two live services (bots mentioning each other) are covered by the hop limit and the service-origin rule in unit tests, not by a two-service replay. The host screens (slice 8) and independent review (slice 9) remain.
