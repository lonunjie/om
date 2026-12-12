# ADR-0292 — Fuzz CPU-hour budget for the six scopes authorized on 2026-11-23 (delegated; additive)

- **Status:** Delegated design decision (additive). This ADR never amends audited text: it adds a figure where the build plans name an "agreed budget" and give none.
- **Date:** 2026-12-12
- **Scope:** the evidence slices of the `portability`, `local_delivery`, `services_bots`, `plugins`, `bridges` and `communities_publications` build plans (ADR-0256 to ADR-0261).

Each of the six build plans asks for fuzzing of the scope's decoders "under the agreed CPU-hour budget" and none sets it. ADR-0251 set that budget for expressive media.

1. **The ADR-0251 budget applies.** 24 CPU-hours per target, per release candidate that offers the scope, on a current commit, with two tools: libFuzzer through `cargo-fuzz` and AFL++, each running the full per-target budget.
2. **The targets** are the decoders and boundaries OM itself ships for these scopes: today the nine targets of `verification/prototypes/scope-fuzz` (services, bridges, plugins and spaces decoders, LAN frames, the plugin confirmation and `local_component` state machines, the archive reader and the Matrix bridge parsers) and the LAN frame and recovery targets that already exist. A decoder added to a scope joins the list.
3. **Engineering runs are not release evidence.** A shorter run during engineering is recorded as such. A lower budget needs a new ADR; a higher one may be set locally at any time.
