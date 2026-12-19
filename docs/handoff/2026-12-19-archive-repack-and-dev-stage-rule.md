# Archive repack and the dev-stage rule, 2026-12-19

Operator message of 11:26 Manila: offer the archive in the release; no independent review until the stability phase; add an
easy way to repack an archive from old to new; plugins come by user request.

Design sources read: ROADMAP.md, AGENTS.md, ADR-0256, ADR-0310, ADR-0340, ADR-0342, ADR-0344 in full; release-obligation
parts of ADR-0250, ADR-0341, ADR-0343; the archive specification sections 4 to 7 and 9; [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md)
sections 4, 8, 19 and 20; the gate ledger and its validator. Not read in full: the other domain documents
`design_gate.py needs` lists for `crates/om-wasm`, `packages/om-ui` and `apps/web` (see ADR-0347 and ADR-0348).

## Done

- **ADR-0347 (operator decision):** maturity gates belong to the stability phase. Every gate in
  [`machine/architecture_verification_gates.jsonl`](../../machine/architecture_verification_gates.jsonl) has `stability_criteria`, `stability_phase_adr` and `independence.stability`;
  what stays before the first real release is what the repository can do itself (`repository_check` or an independent tool
  such as a fuzzer). [`tools/validate_architecture.py`](../../tools/validate_architecture.py) and [`tools/render_gates.py`](../../tools/render_gates.py) know the phase. AGENTS.md has a "Dev-stage
  rule" section; ROADMAP.md rows, phase 4, agent rules and the plugins/bridges paragraph are updated. ADR-0250, 0256, 0310,
  0341, 0342, 0343 and 0344 carry an "Amended by ADR-0347" line. `om-open-beta-1` lists `portability`, `expressive_media` and
  `local_delivery`; `claims` stays empty.
- **ADR-0348 (repack):** `crates/om-archive-reader/src/repack.rs` (verify in full, keep manifest and payload bytes, new
  `archive_id`, recomputed integrity root, never remove protection, read back with every new key); the reader keeps the
  verified manifest bytes (`read_full`) and the writer's containers are shared (`container_plain`, `container_protected`).
  Core op `repack` in `crates/om-wasm/src/portability.rs`; `PortabilityEngine.repack`; `repackImportSource` in
  `apps/web/src/host/portability/portability.ts` (saves `<name>-updated.zip`); "Update this archive" form in
  `packages/om-ui/src/portability/PortabilityScreen.tsx` with copy in `apps/web/src/copy/en.ts`.

Tests run (all pass): `cargo test -p om-archive-reader` (new `repack` test: byte-for-byte vector reproduction, tamper, wrong
key, downgrade, weak cost); `cargo test -p om-wasm --features portability --test portability`; both release modules built
(`build:wasm`, `build:wasm:groups`) and `portability-release.test.ts` over each; web `tsc -b`, eslint on changed files,
`packages/om-ui/src/portability`, `host/scope/scope.test.ts`, `host/portability`, `build/release.test.ts`,
`build/size-budget.test.ts`, `update/modules.test.ts`, `copy/en.test.ts`; production `vite build` passes
`check-groups-module` and `check-no-harness`; [`validate_architecture.py`](../../tools/validate_architecture.py).

## Left

- The ADR-0187 size budget (groups minus base) is still over its baseline, as before this change; for the batched check.
- Not tried in a real browser: the "Update this archive" form (its unit tests pass).
- Only one format and profile exist today, so repack moves files between protection states and to fresh keys and cost; it
  becomes the path for any later profile without a new screen.
