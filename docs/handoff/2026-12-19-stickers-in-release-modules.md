# Stickers and reactions in the release modules, 2026-12-19

Picked from [`ROADMAP.md`](../../ROADMAP.md)'s construction checklist. The only ✗ row (phone apps in a store) needs paid store
accounts and signing, which are the operator's. Of the rows an agent can finish here, stickers and reactions are what an
everyday person expects first, and the job was self-contained packaging (ADR-0340 decision 7).

Design sources read: ADR-0340, ADR-0250 (decision and constraints), and the build, loader and release-guard code. Not read in
full: ADR-0251 to ADR-0255, [`EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md`](../architecture/ecosystem/EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md) and the other documents `design_gate.py needs`
lists for `apps/web` and `packages/om-core-wasm` (see ADR-0341).

## Done

- [`packages/om-core-wasm/build.mjs`](../../packages/om-core-wasm/build.mjs): the base and groups modules build with `expressive-media`; the scope module does not.
- `apps/web/src/core/canary.ts`: `EXPRESSIVE_MEDIA_ON` (production and release builds, or `VITE_OM_EXPRESSIVE_MEDIA=1` in a dev
  bundle). `loadCore.ts` passes it over whichever module starts and no longer loads the separate expressive artifact.
- `vite.config.ts` and `build/modules-table.ts`: no third module in the compiled-in table; `VITE_OM_EXPRESSIVE_MEDIA` joins the
  R-072 dev-flag list (a production build with it set refuses).
- `packages/om-core-wasm/src/expressive-fuzz.test.ts`: the browser-path fuzz runs over each shipped module, and checks the engine
  stays off when the runtime does not ask for it.
- ADR-0341; ADR-0340 decision 7 notes it; the roadmap row is updated.

Targeted tests run (all pass): core-wasm `expressive-fuzz`, `expressive`, `core`, `attachments`, `groups`, `groups-driver`;
web `tsc -b`, `src/update/modules.test.ts`, `src/dev/expressive.test.tsx`, `build/release.test.ts`, `build/size-budget.test.ts`;
a production `vite build` passes [`check-groups-module.mjs`](../../apps/web/build/check-groups-module.mjs) and the pre-signing `siteProblems` guards; a production build with
`VITE_OM_EXPRESSIVE_MEDIA=1` refuses.

## Left

- V-012 evidence before the first real release (ADR-0250 point 4, ADR-0341): full fuzz budget on the shipped modules, pack
  manifest and signature vectors across two independent implementations. Until then `om-open-beta-1` does not list
  `expressive_media`.
- The ADR-0187 size budget (groups minus base) was already over its baseline on main before this change; this change leaves the
  delta as it was. For the batched pre-release check.
- `src/update/modules.ts` still accepts an optional `expressive` table entry; the web app no longer writes one. Harmless; remove
  when convenient.
- Not tried in a real browser here: the picker and reaction UI over the release module (their unit tests pass).
