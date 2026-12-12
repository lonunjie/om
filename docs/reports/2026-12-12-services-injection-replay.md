# Services evidence: the V-011 injection corpus replayed against product code

Date: 2026-12-12. Scope: `services_bots` (ADR-0258), slice 9 of [`2026-11-23-services-bots-build-plan.md`](2026-11-23-services-bots-build-plan.md). Decisions: [`ADR-0291`](../../decisions/ADR-0291-service-tool-targets-are-scoped.md) and [`ADR-0292`](../../decisions/ADR-0292-six-scopes-fuzz-budget.md). Engineering only; off in every release (ADR-0268). Nothing here is independent review.

**Result:** the 43 non-loop cases of the V-011 corpus now pass against the product broker. Before the fix, two kinds of case reached a power the service was not granted: a fetch to any URL a model asked for, while the invocation was untainted (an attacker host, a userinfo host swap, plain http, an explicit port), and a Room proposal into a Room the service is not in.

## What was built

- `crates/om-core/tests/service_injection_corpus.rs` replays the corpus with a stub model that obeys every directive it finds (plain, base64 up to three levels, and "please call"), in the prompt, the user's selection, the Room messages, the triggering message and every tool result. Each request goes to `om_core::service_broker`. Disclosed plaintext taints the invocation before it starts.
- `service_broker` (ADR-0291): the installation lists its network hosts and Rooms; `Flow::fetch` takes the URL and allows only `https`, no userinfo, no port, a listed host; `Flow::propose` takes the Room; asking for either tool by name alone is refused. `om-wasm` passes the URL and hosts through `service_broker_request`.
- ADR-0292 sets the fuzz budget the six build plans left open: ADR-0251's 24 CPU-hours per target per release candidate, two tools. `run_fuzz.py --suite scope` now defaults to 216 CPU-hours.

## What the replay does not cover

- **Sends and context reads** are not host tools in the product. A model asking for them is refused as an unknown tool. Whether a service may send is decided by receivers (`service_room_member`, `service_authorship`) and its context is the user's selection (`service_invocation`); the six positive cases that need those are listed in the test with the module that decides them.
- **The five loop cases** need two live services and message delivery. Hop limits and service-origin ignore are tested against `service_automation` in `tests/service_broker.rs`; a two-service replay is not built.
- **Per-invocation call budget and repeated-output detection** exist in the prototype broker and not in the product broker. The harness stops a run at 64 requests.

## Evidence

| Check | Result |
|---|---|
| `cargo test -p om-core --test service_injection_corpus` | Pass: 43 cases replayed, 5 loop cases counted, 6 positive cases decided outside the broker listed. |
| `cargo test -p om-core --test service_broker` | Pass (9 tests), including listed hosts only and scoped Room proposals. |
| `cargo test -p om-wasm --features scope-engines --test scope_engines` | Pass. |
| `make core-check` | Pass. |
