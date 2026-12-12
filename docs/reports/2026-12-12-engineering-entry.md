# The engineering build: the real app over the engineering Core, with Settings > Plugins

Date: 2026-12-12. Scope: the engineering-only adapter layer of ADR-0268, first page `plugins`. Decision: [`ADR-0299`](../../decisions/ADR-0299-engineering-entry-composes-scope-services.md). Engineering only; off in every release. Nothing here is independent review.

**Result:** `pnpm --filter @om/web build:engineering` (or `dev:engineering`) builds the full app over the engineering Core module, with the in-page loopback provider, and Settings shows a Plugins page fed by the real plugin host (ADR-0298). Before this, no entry composed the scope host, so its screens existed only on sample data.

## What was built

- `apps/web/src/dev/main.engineering.tsx`: the entry. It checks the engineering module against the digest its build wrote, loads the frozen plugin corpus, and passes `RealApp` an `engineering` input that starts Core on those bytes and builds the scoped services for each identity.
- `RealApp`, `loadCore`: an optional engineering input (module bytes, raw instance for the scoped engines). No release entry passes it. The engineering module now carries the group engine (`build.mjs --scope-engines` adds `groups-openmls`), so groups run in that build without switching modules (ADR-0299 rule 3).
- `Shell`: an optional `plugins` service; with it, Settings lists Plugins (`/settings/plugins`) and shows `PluginSettings`. Copy in `apps/web/src/copy/en.ts`.
- `vite.config.ts`: `VITE_OM_SCOPE_ENGINES` joins the test-flag list. `apps/web/src/dev/realPlugins.ts` now shares the module, corpus and sample source between the dev gallery and the entry.

## Evidence

| Check | Result |
|---|---|
| `src/core/Shell.test.tsx` | Pass (5 tests): no Plugins row or page without the service; with it, the row opens the plugin settings screen. |
| `src/dev/realPlugins.test.ts` | Pass: the module (digest-checked) and corpus loader over the real module, install, content permission held off, update to release 2. |
| `src/host/scope/plugins.test.ts` | Pass (6 tests), unchanged. |
| `vite build` (plain production) | Builds; passes the scope release guard; no engineering code or module in the output. |
| `VITE_OM_SCOPE_ENGINES=1 vite build` without the dev switch | Refused (R-072). |
| `VITE_OM_SCOPE_ENGINES=1 OM_BUNDLE_DEV=1 vite build` | Builds; the output carries the entry and the engineering module. |
| `vitest run apps/web` (from the repository root) | Pass: 537 tests, 2 skipped, after fixing this slice's own loader test, whose file stub did not handle a root-relative address. |
| `tsc -b`, `eslint` | Pass. |

Not checked here: running the engineering build in a browser. This workspace has no browser installed; the end-to-end suite for this build is still to be written.

## Second page: Settings > Import and export

The engineering build also composes the history import and export host (`createPortabilityService`, the Core history source over this identity's own chats) and shows `Portability` at Settings > Import and export (`/settings/history`). `apps/web/src/dev/browserFiles.ts` gives it the browser's own file picker (64 MiB at most, read into memory, nothing kept) and download. Evidence: `src/dev/browserFiles.test.ts` (pick, cancel, oversized file, save) and a Shell test that the row and page appear only with the service; the host's own Core tests are unchanged. Engineering and production builds checked again as above.

## Groups in the engineering module

`packages/om-core-wasm/build.mjs --scope-engines` now also enables `groups-openmls` (checked first with `cargo check -p om-wasm --target wasm32-unknown-unknown --features scope-engines,groups-openmls`). The module grows to about 13 MB, which only the engineering build loads. With it, `vitest run apps/web/src/host/scope apps/web/src/dev packages/om-core-wasm` passes (266 tests, 6 skipped).

## Still open

- Communities, connected services and bridges pages in this build. These live in Rooms, and nothing yet carries their Room operations (a service or bridge offer, admission, removal) in the Room's own group messages: the engines are driven only by the local host. That carriage is the next real piece of work for these scopes; a page over the local engine alone would show only what this device proposed.
- An end-to-end run of the engineering build in a real browser.
- Everything ADR-0298 lists as blocking a plugins release.
