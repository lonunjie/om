# Same-Wi-Fi delivery in the release modules (Core half), 2026-12-19

Picked from [`ROADMAP.md`](../../ROADMAP.md)'s construction checklist after import and export ([ADR-0342](../../decisions/ADR-0342-history-import-and-export-in-the-release-modules.md)):
same-Wi-Fi delivery was the next built feature that only the engineering build carried. Packaging it is two halves; this job
landed the Core half ([ADR-0343](../../decisions/ADR-0343-same-wifi-delivery-in-the-release-modules.md)).

Design sources read: ADR-0340, ADR-0336, ADR-0339 (with both amendments), ADR-0341, ADR-0342 in full; ADR-0158 sections 9 and 10;
ADR-0268 rules 1 and 5; constitution digest C-15, C-29; the code changed. Not read in full: the rest of ADR-0158 and ADR-0268,
ADR-0321, ADR-0323, ADR-0334, and the domain documents `design_gate.py needs` lists (see ADR-0343).

## Done

- `crates/om-core`: new feature `local-delivery` (allowed with `production`); the LAN key-fetch module, responder and requester
  slots, the kind-21 grant and the envelope listing and intake moved to it from `scope-engines`, which now includes it. The
  `lan_async_key` and `lan_async_key_session` integration tests run under `local-delivery` alone.
- `crates/om-wasm`: new feature `local-delivery`; the LAN and typing commands moved from `bridge/scope.rs` to `bridge/lan.rs` with
  their own per-profile handles (`lan_handles`, cleared on profile open and close). The monotonic clock import comes with
  `local-delivery`. `lan_first_contact` stays in the scope module (ADR-0268 rule 5).
- [`packages/om-core-wasm/build.mjs`](../../packages/om-core-wasm/build.mjs): both release modules build with `local-delivery`.
- Tests: `lan-delivery.test.ts` and the grant suite of `lan-async-key-transfer.test.ts` now also run over each built release module
  (`RELEASE_WASMS` in `test-support-lan-signal.ts`).

Targeted tests run (all pass): `cargo check` and `clippy` of `om-wasm` with the release features under `om-core/production`; `cargo test -p om-wasm --features local-delivery --lib`; `cargo test -p om-wasm --features scope-engines --lib --test scope_engines`; `cargo test -p om-core --features local-delivery --test lan_async_key --test lan_async_key_session`; core-wasm `lan-delivery`, `lan-async-key-transfer`, `groups`, `core`, `lan-typing`, `host-clock` over both new release modules. `portability-release` protected-export cases need Node 24 (`crypto.argon2Sync`); this workspace has Node 22, so they were not run. The engineering scope module was not rebuilt (its Rust tests pass).

## Left (next job)

- **Web host in release builds.** Move `nearby.ts`, `nearby-link.ts`, `local-link.ts`, `lan-direct.ts`, `typing.ts` (and their
  tests) from `apps/web/src/host/scope/` to a new `src/host/lan/` (the scope release guard refuses `host/scope`); keep
  `host/scope/index.ts` re-exporting them for the engineering entry. Add `LOCAL_DELIVERY_ON` to `canary.ts` (dev flag
  `VITE_OM_LOCAL_DELIVERY`, in the R-072 list). In `RealApp`, compose nearby, typing, local-link and the direct-transfer driver
  over the release module's raw instance (today `onInstance` is passed only with `engineering`) the way
  `src/dev/main.engineering.tsx` does: grant refresh once per identity, "Connect now" with QR, `onLink` binding typing and
  `lan-direct`, typing switch commits through `runEngineStep`. `createScopeEngines` is plain TypeScript over `core.call`, so it
  can be used as is or narrowed to the LAN engines. Then check `build/release`, `build/size-budget`, the release guard tests and a
  production `vite build` with [`check-groups-module.mjs`](../../apps/web/build/check-groups-module.mjs).
- Real two-device run over real Wi-Fi (operator; ADR-0336, ADR-0339 consequences).
- Batched pre-release check: full verify, fuzz, TLC, the size budget (each module grew 425,787 bytes raw; the groups delta is unchanged).
