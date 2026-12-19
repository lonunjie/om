# History import and export in the release modules, 2026-12-19

Picked from [`ROADMAP.md`](../../ROADMAP.md)'s construction checklist. The only ✗ row (store apps) needs paid accounts and signing,
which are the operator's, and the ◐ rows that wait on real phones or two real devices need the operator's hands. Of the
engineering-only features (ADR-0340 decision 7), import and export is the one an everyday person expects first (take my chats with
me), and it was the only one that is stateless: no scope engine in `om-core`, no runtime clock, no host over the Home.

Design sources read: ADR-0340, ADR-0256, ADR-0341, the status and decision lines of ADR-0310, ADR-0329, ADR-0333, and the build,
loader, guard and history-host code. Not read in full: [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md), [`RECOVERY_AND_BACKUP_POLICY.md`](../architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) and the
other documents `design_gate.py needs` lists (see ADR-0342).

## Done

- `crates/om-wasm`: new feature `portability` (archive reader and writer plus the `portability` command); `scope-engines` includes it.
- [`packages/om-core-wasm/build.mjs`](../../packages/om-core-wasm/build.mjs): both release modules build with `portability`.
- `apps/web`: `PORTABILITY_ON` in `canary.ts` (dev flag `VITE_OM_PORTABILITY`, in the R-072 list); `loadCore.ts` attaches a
  `history` engine when the started module answers the archive registry (`src/core/historyEngine.ts`); `RealApp.tsx` builds
  Settings > Import and export from it. The history host moved from `src/host/scope/` to `src/host/portability/` (the scope release
  guard refuses anything under `host/scope`), and the browser file host from `src/dev/` to `src/core/browserFiles.ts`.
- ADR-0342; ADR-0340 decision 7 notes it; the roadmap has its own row for import and export.

Targeted tests run (all pass): `cargo test -p om-wasm --features portability --test portability`, and with `scope-engines` the
`portability` and `scope_engines` tests; core-wasm `portability-release` (new: plain round trip, product-cost protected export,
test-cost header refused, over each shipped module), `expressive-fuzz`, `core`, `attachments`, `groups`; web `tsc -b`, eslint on the
changed files, `historyEngine`, `browserFiles`, `Shell`, `host/portability/portability`, `host/scope/scope`, `update/modules`,
`build/size-budget`, `build/release` (signed and dev release builds); a production `vite build` passes
[`check-groups-module.mjs`](../../apps/web/build/check-groups-module.mjs).

## Left

- V-014 evidence before the first real release (ADR-0256 point 4, ADR-0342): independent review of OMA-ENC-1. Until then
  `om-open-beta-1` does not list `portability`.
- The scope-module tests (`host/portability/portability.test.ts` Core half, `scope.test.ts` Core half, core-wasm
  `portability.test.ts`) skip without `build:wasm:scope`; they were not rebuilt here. For the batched pre-release check.
- Import is the read-only view only (the Core history source has no `readOnly` stage). Same-account restore is not offered.
- Not tried in a real browser here: the Import and export page over the release module (its unit tests pass).
- Next engineering-only items (ADR-0340 decision 7): same-Wi-Fi delivery needs a production scope artifact and a host over the real
  Home, and its two-device run is the operator's; plugins and bridges come after.
