# Fuzz harness for the six scopes' decoders

Date: 2026-12-11. Scopes: the six authorized on 2026-11-23 (ADR-0268). Engineering evidence only; off in every release. A short libFuzzer run is not the ADR-0251 release budget, and nothing here is independent review.

**Result:** nine targets ran 90 seconds each under AddressSanitizer with debug assertions and overflow checks, about 16 million inputs in all, with no crash, hang or leak. The harness found one real cost problem, fixed here: every scope decoder rebuilt its schema registry from JSON on each call.

## What was built

- `om_core::scope_fuzz_entry` (only with both `fuzz-entry`, which `production` refuses under R-072, and `scope-engines`): seven byte-slice entry points.
  - **Decoders:** `services` (ServiceControlState, ServiceInstallation, RepresentationGrant), `bridges` (BridgeControlState, ForeignIdentityLink), `plugins` (PluginControlState, PluginPackageManifest, PluginCapabilityGrant) and `spaces` (SpaceControlState, PublicationControlState, PublicationEvent). Each product decoder must accept only bytes the registry accepts, and any body the registry accepts must re-encode to exactly its input. `lan` runs the product frame decoder against the codec's own LAN frame check.
  - **State machines:** `plugin_confirm` drives the plugin host's confirm, perform, new invocation and terminate against a model of the ADR-0287 rule (a perform needs a confirmation for exactly that destination, content and installation, once). `components` drives the `local_component` registry against a model (control device only, no reuse, a bound of 64, revocation permanent, notices never hidden).
- `verification/prototypes/scope-fuzz/`: a standalone cargo-fuzz crate with those seven targets plus `archive` (the archive reader) and `matrix` (the Matrix bridge parsers), and `gen_seed_corpus.py`, which builds `seeds.json.gz` (1334 seeds) from the scopes' vectors. `run_fuzz.py --suite scope` runs it on a budget.
- `crates/om-core/tests/scope_fuzz.rs`: replays every seed against its expected verdict, each within one second, and runs 2000 mutations per target. It runs in `make core-check`.

## The finding

`from_body` in the services, bridges, plugins, spaces and publication modules, the event checks in the bridge, service and component authorship paths, and `lan_frame::decode` each called `Registry::load_w1/w3/w4()`, which parses the registry JSON every time, about a tenth of a second per body in a debug build. A peer could make a device spend that for every hostile body it sends. The decoders now use `Registry::w1/w3/w4()`, built once per process. The registries are read-only after they are built, so behaviour is unchanged; the seed replay went from 149 seconds to under one, and the decoder targets from about 15 to about 9,000 inputs a second.

## Evidence

| Check | Result |
|---|---|
| `cargo test -p om-core --features scope-engines,fuzz-entry --test scope_fuzz` | Pass (2 tests, 1334 seeds). |
| cargo-fuzz, 90 s per target, `-s address --debug-assertions`, 4 cores | No finding. Inputs run: archive 7.9 M, lan 3.0 M, bridges 1.7 M, plugins 0.9 M, services 0.9 M, spaces 0.8 M, components 0.3 M, matrix 0.2 M, plugin_confirm 0.2 M. |
| `make core-check` | Pass. |

## Not done here

A release budget for these targets was not agreed when this ran. Update 2026-12-12: ADR-0292 applies the ADR-0251 budget (24 CPU-hours per target per release candidate, libFuzzer and AFL++), and the runner's default for this suite is now 216 CPU-hours. The 90-second runs above are engineering runs. AFL++ is not wired for these targets yet.

Two seed labels were wrong in the draft and are corrected: a replayed perform is refused inside the model, so that script now counts as an accepted run, and the spaces vectors' `$set` values are now encoded as arrays.
