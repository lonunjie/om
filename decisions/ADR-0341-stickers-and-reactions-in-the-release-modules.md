# ADR-0341 — Stickers and reactions are packaged into both release Core modules and turned on with the other built features (packaging, by delegation)

- **Status:** Accepted (by delegation, 2026-12-19, under the operator's direction in [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md): "we just include everything in the release"). Packaging only: no Core rule, frozen wire object, registry row, domain-separation label or audited text changes, and no security claim is added. The beta keeps saying "not independently audited; no security claims".
- **Amended by:** [ADR-0347](ADR-0347-dev-stage-maturity-gates-belong-to-the-stability-phase.md) (2026-12-19, operator): its release obligations for outside evidence (independent review, second implementations, foreign importers, real-device runs) are due before the stability phase, not before construction-phase or first real releases.
- **Date:** 2026-12-19
- **Completes:** [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md) decision 7, second bullet (expressive media "not yet packaged for a release build").
- **Does not amend:** [ADR-0250](ADR-0250-authorize-expressive-media-engineering.md) point 4. Gate V-012 stays open and is due before the first real public release (see "Release obligation" below).
- **Design sources read:** ADR-0340 (whole); ADR-0250 (decision, constraints and consequences); the build and loader code this changes ([`packages/om-core-wasm/build.mjs`](../packages/om-core-wasm/build.mjs), `crates/om-wasm` feature `expressive-media` and its `Init` command, `apps/web/src/core/loadCore.ts`, `canary.ts`, `RealApp.tsx`'s expressive host, `vite.config.ts`, `build/modules-table.ts`, `build/release.mjs`, `build/release-guards.mjs`, `build/size-budget.mjs`, `build/check-groups-module.mjs`, `src/update/modules.ts`). **Not read in full:** ADR-0251 to ADR-0255, [`EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md`](../docs/architecture/ecosystem/EXPRESSIVE_MEDIA_CONTENT_PACKS_AND_ENTITLEMENTS.md), and the client, crypto, discovery, identity and metadata documents `design_gate.py needs` lists for `apps/web` and `packages/om-core-wasm`. Nothing here touches what they govern: the expressive engine, its wire and its UI are unchanged; only which module carries it and which builds switch it on.

## Context

Stickers, custom emoji and reactions were built under ADR-0250 but lived in a third Core artifact, `om_wasm_expressive.wasm` (production marker, group engine and the `expressive-media` bridge commands). A dev bundle built with `VITE_OM_EXPRESSIVE_MEDIA=1` loaded it in place of both signed modules. The release pipeline never built or signed it, and the release guards and the ADR-0187 size budget expect exactly two modules, the base Core and the groups module. So no release build could offer reactions, which people expect in any messenger.

The `expressive-media` feature in `crates/om-wasm` only adds bridge commands; the expressive engine itself is already compiled into `om-core` in every build, and the runtime turns it on only when it asks for it at `init` and Core reports it present (`expressive_available`).

## Decision

1. **Both release modules carry the expressive commands.** [`packages/om-core-wasm/build.mjs`](../packages/om-core-wasm/build.mjs) adds `expressive-media` to the base module (`om_wasm.wasm`, for one-to-one chats) and to the groups module (`om_wasm_groups.wasm`, for Rooms too). The engineering scope module is unchanged. There is still exactly one base and one groups module, so the release guards, the lazy groups loading (ADR-0187) and the compiled-in module table need no change; the third table entry for an expressive module is no longer written.
2. **On in production and release builds.** `apps/web/src/core/canary.ts` adds `EXPRESSIVE_MEDIA_ON` (true in every non-dev bundle, ADR-0340 decision 2), and `loadCore.ts` passes it to the runtime over whichever module starts. A dev bundle still turns it on with `VITE_OM_EXPRESSIVE_MEDIA=1`, which is now an ordinary dev flag in the R-072 list (a production build with it set refuses to build). The separate expressive artifact is no longer loaded by the web app; `build:wasm:expressive` stays as a name and builds the same features as `build:wasm:groups`.
3. **Privacy defaults do not move.** Nothing new is fetched or sent: a sticker or pack is data a person chooses to send or import (ADR-0250 point 5), there is no catalog, default fetch address or entitlement code, and `shared_blob` stays off by default.
4. **Size.** The base module grows by about 400 KB raw and 96 KB gzip (measured on this build: 9,405,479 to 9,804,544 bytes raw). The groups-minus-base delta that ADR-0187 budgets is unchanged by this decision (+2,213,154 raw, +663,083 gzip, against +2,213,210 and +661,299 before). That delta was already over the ADR-0187 baseline on main before this change; the batched pre-release check owns that finding.

## Release obligation (unchanged)

ADR-0250 point 4 still holds: before the first real public release offers stickers and reactions, V-012 needs its evidence on the shipped parsers, now inside the two release modules: the agreed fuzz budget (ADR-0251) completed with no unresolved crash, ContentPack manifest and signature vectors agreeing across two independently written implementations, the frozen wire with two-codec vectors, and the parsers under continuous fuzzing. `om-open-beta-1` does not add `expressive_media` to its scopes. If that evidence is not in when the operator calls the first release, the operator decides whether to switch `EXPRESSIVE_MEDIA_ON` off for it or accept the gap in an ADR. The browser-path fuzz suite (`packages/om-core-wasm/src/expressive-fuzz.test.ts`) now runs over each shipped module.

## Where did authority go?

Nowhere new. The expressive engine keeps the authority ADR-0250 gives it, and Core still refuses what it refused in the engineering artifact. What changed is which modules carry it and which builds switch it on.

## Consequences

- One-to-one chats get stickers and reactions on the base module without loading the group engine; Rooms get them once the device has the groups module.
- First load is about 96 KB (gzip) heavier.
- Left from ADR-0340 decision 7: the scope engines (same-Wi-Fi delivery, plugins, import and export, bridges and the rest) still need a production scope artifact and a host over the real Home.

Design-Departures: none.
