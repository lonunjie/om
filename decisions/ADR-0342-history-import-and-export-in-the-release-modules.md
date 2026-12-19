# ADR-0342 — History import and export is packaged into both release Core modules and turned on with the other built features (packaging, by delegation)

- **Status:** Accepted (by delegation, 2026-12-19, under the operator's direction in [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md): every built feature ships on with the first real release, and decision 7 lists import and export as "packaging work, not a gate"). Packaging only: no Core rule, frozen wire object, registry row, domain-separation label or audited text changes, and no security claim is added. The beta keeps saying "not independently audited; no security claims".
- **Amended by:** [ADR-0347](ADR-0347-dev-stage-maturity-gates-belong-to-the-stability-phase.md) (2026-12-19, operator): its release obligations for outside evidence (independent review, second implementations, foreign importers, real-device runs) are due before the stability phase, not before construction-phase or first real releases.
- **Date:** 2026-12-19
- **Completes:** [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md) decision 7, first bullet, for `portability` only (import and export with archives). The other scope engines in that bullet stay engineering only.
- **Does not amend:** [ADR-0256](ADR-0256-authorize-portability-engineering.md) point 4. Gate V-014 stays open and is due before the first real public release (see "Release obligation" below).
- **Design sources read:** ADR-0340 (whole); ADR-0256 (whole); the status, decision and consequence lines of [ADR-0310](ADR-0310-adopt-oma-enc-1-encrypted-portable-archive.md), [ADR-0329](ADR-0329-archive-passphrase-screens.md) and [ADR-0333](ADR-0333-archive-recovery-key.md); ADR-0341 (the same packaging pattern); the code this changes (`crates/om-wasm` features and its `portability` command, [`packages/om-core-wasm/build.mjs`](../packages/om-core-wasm/build.mjs), `apps/web/src/core/loadCore.ts`, `canary.ts`, `RealApp.tsx`, the history host, `vite.config.ts`, `src/host/scope/release-guard.ts`, `build/plugin.ts`). **Not read in full:** [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../docs/architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md), [`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md), ADR-0097, ADR-0125, ADR-0263, and the client, crypto, discovery, identity and metadata documents `design_gate.py needs` lists for `apps/web`, `crates/om-wasm` and `packages/om-core-wasm`. Nothing here touches what they govern: the archive reader and writer, their wire and the Import and export screens are unchanged; only which modules carry the command and which builds offer the screen.

## Context

Export and import of a person's own history (`om-archive-v1`, plain and OMA-ENC-1 protected, ADR-0256, ADR-0263, ADR-0310) were built and shown at Settings > Import and export, but only in the engineering build: the `portability` bridge command sat behind `scope-engines`, which `om-core` refuses to combine with the production marker, and the history host lived under `src/host/scope`, which the release guard refuses in any non-dev bundle. So no release build could let a person take their chats with them, which the constitution names as their escape path (C-12, C-17).

Unlike the other scope engines, the portability command is stateless: it takes the host's facts and returns a plan, an archive or a read-only view. It needs no scope engine in `om-core`, no runtime clock and no host composition over the Home. The history host reads only this identity's own chats through the public Core queries, and files go through the browser's own picker and download.

## Decision

1. **Both release modules carry the archive command.** `crates/om-wasm` gets a `portability` feature (the archive reader and writer and the `portability` command); `scope-engines` includes it, so the engineering artifact is unchanged. [`packages/om-core-wasm/build.mjs`](../packages/om-core-wasm/build.mjs) adds it to the base module (`om_wasm.wasm`) and the groups module (`om_wasm_groups.wasm`). There are still exactly two release modules, so the release guards, lazy groups loading and the module table need no change.
2. **On in production and release builds.** `apps/web/src/core/canary.ts` adds `PORTABILITY_ON` (true in every non-dev bundle; a dev bundle turns it on with `VITE_OM_PORTABILITY=1`, an ordinary dev flag in the R-072 list). `loadCore.ts` gives the running client a `history` engine when the flag is on and the started module answers the archive registry; the engineering entry keeps composing its own over the scope module. `RealApp.tsx` builds Settings > Import and export from it.
3. **The history host leaves the scope folder.** `src/host/scope/portability.ts` moves to `src/host/portability/portability.ts`, and the browser file host moves from `src/dev/` to `src/core/browserFiles.ts`. The scope release guard is unchanged and still refuses every module under `host/scope` and the scope Core artifact in a release bundle.
4. **Protection cost and floors do not move.** A release module offers new protected exports only at the product cost (Argon2id, 64 MiB, 3 passes, the backup file's and the app lock's) and refuses the committed vectors' insecure test cost at the header (ADR-0310 item 5). Nothing is sent anywhere: an export is a file the person saves, an import is a file the person picks, and the import is a read-only view that grants no authority (ADR-0097, ADR-0256 point 6).
5. **Size.** Each release module grows by about 400 KB raw (base 9,804,544 to 10,204,350 bytes; groups 12,017,698 to 12,417,496). The groups-minus-base delta that ADR-0187 budgets is unchanged (+2,213,146 raw). That delta was already over its baseline before ADR-0341; the batched pre-release check owns that finding.

The status lines of ADR-0310, ADR-0329 and ADR-0333 say release builds do not carry the portability engine; that described packaging at the time and is superseded by this decision. Their decisions are unchanged.

## Release obligation (unchanged)

ADR-0256 point 4 still holds: before the first real public release offers archive export or import, V-014 needs its evidence: two independent implementations round-trip the archive (the reference prototype and `crates/om-archive-reader` already read the frozen vectors), and the OMA-ENC-1 profile has the independent review ADR-0310 says is still required. Foreign-network importers are not built and not offered. `om-open-beta-1` does not add `portability` to its scopes. If that evidence is not in when the operator calls the first release, the operator decides whether to switch `PORTABILITY_ON` off for it or accept the gap in an ADR. `packages/om-core-wasm/src/portability-release.test.ts` now runs the archive command over each shipped module.

## Where did authority go?

Nowhere new. An archive is the person's own copy of data they already hold, and importing one grants nothing the live control state does not already grant (ADR-0256 point 6). What changed is which modules carry the command and which builds offer the screen.

## Consequences

- A person on a release build can export their chats (readable or as an OM archive, plain or protected with a passphrase or recovery key) and open an archive read-only.
- First load is about 100 KB (gzip) heavier (estimated from the raw growth, as ADR-0341 measured for a similar one).
- Left from ADR-0340 decision 7: same-Wi-Fi delivery, plugins, Room topics, services and bots, bridges and moderation, communities and publications still need a production scope artifact and a host over the real Home.

Design-Departures: ADR-0256 point 3(b) ("no production build offers it"): production builds now offer portability, by the operator's ADR-0340 decision 7, which classes this as packaging, not a gate. ADR-0256 point 4 is not changed.
