# Plugins: the settings screen's host now runs on Core

Date: 2026-12-12. Scope: `plugins` (ADR-0259), the host part of slice 8 of [`2026-11-23-plugins-build-plan.md`](2026-11-23-plugins-build-plan.md). Decision: [`ADR-0298`](../../decisions/ADR-0298-plugin-settings-host-over-core.md). Engineering only; off in every release (ADR-0268). Nothing here is independent review.

**Result:** the plugin settings screen can be fed by Core instead of sample data. A host service reviews, installs, follows a publisher's newer releases, updates within the old permission ceiling, revokes grants and removes a plugin, all through the real control chain in the engineering Wasm module. Core now describes what a release asks for, so the install review shows Core's reading of the exact body being installed.

## What was built

- `om-wasm` `plugins_do`: a `describe` command (decode a control state, accept nothing) and release facts in `chain.view`. `@om/core-wasm` `createPluginEngines` gained `describe` and the typed facts.
- `apps/web/src/host/scope/plugins.ts`: `createPluginsService` over `PluginEngines`, a host-supplied `PluginSource` (what the host verified about the offered plugin) and a profile-private `PluginStore`. Composed by `createScopeServices` only when the engineering entry supplies it.

## Evidence

| Check | Result |
|---|---|
| `packages/om-core-wasm/src/plugins.test.ts` | Pass (53 tests), including `describe` on the frozen genesis and release facts after an update and a revocation. |
| `apps/web/src/host/scope/plugins.test.ts` | Pass (6 tests) over the real module and the frozen ADR-0266 corpus: install, follow, update with `ui.message_action` held back, remove; stale, invented and untrusted-anchor installs refused; a revoked release shown after a restart; content capabilities off without site isolation; sends and plugin UI refused. |
| `vitest run src/host/scope` | Pass (69 tests). |
| `tsc -b`, `eslint` | Pass. |

## Dev page over the real Core

The dev harness (never a release build) shows the same screen over this host at `?plugins=real`. `apps/web/src/dev/realPlugins.ts` loads the engineering module and the frozen corpus by glob, so a harness build without the module still builds and the page says how to make it. The sample's trust anchor is the corpus genesis, described by Core. The page is one site, so it runs with site isolation off and the content permission shows as off with the reason. A dev-only button puts release 2 (P15) on offer to try the update review. `apps/web/src/dev/realPlugins.test.ts` runs that loader over the real module: install, content permission held off, update to release 2.

## Still open in this scope

- The plugin frame runtime, which is what would render plugin trees, ask for send confirmations and offer grants (V-010).
- Signed grant records for capabilities beyond the ceiling.
- Syncing a plugin installation as account state, with the notice on the account's other devices that ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE.md §2 requires for plaintext read with egress. Each of these blocks any release of plugins.
