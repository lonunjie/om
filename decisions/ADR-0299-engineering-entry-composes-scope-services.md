# ADR-0299 — The engineering entry runs the real app over the engineering Core and composes the scoped services (delegated; additive)

- **Status:** Delegated design decision (additive). Independent review remains required.
- **Date:** 2026-12-12
- **Scope:** the reference web app's entries (`apps/web/src/main.tsx`, `apps/web/src/dev/main.engineering.tsx`), the scope host (ADR-0268) and Settings. No wire, registry, Core or audited text changes. Off in every release (ADR-0268 rule 1).

Built and tested in [`docs/reports/2026-12-12-engineering-entry.md`](../docs/reports/2026-12-12-engineering-entry.md).

ADR-0268 says the reference web host gains an engineering-only adapter layer over the scoped engines. The scope host existed (`createScopeServices`, ADR-0298 for plugins), but no entry composed it, so its screens could be seen only on sample data in the dev gallery.

1. **One flag, dev bundles only.** `VITE_OM_SCOPE_ENGINES=1` selects the engineering entry. It is on the build's test-flag list, so a production build with it set and the dev-bundle switch unset does not build (R-072). The scope release guard already refuses the engineering module and the scope host in any non-dev bundle; a plain production build was checked to still pass it.
2. **The engineering module, checked first.** The entry loads `om_wasm_scope.wasm` and refuses it unless its SHA-256 matches the digest the module build wrote beside it. Core then starts on those bytes. The release loader path is unchanged; the entry hands the bytes in through an optional input no release entry passes.
3. **Groups in that build come from the engineering module itself.** The engineering module is built with the group engine too (amended the same day; first written as "no groups in that build"), so the Rooms that connected services and bridges live in can be opened there. The entry never offers a switch to another module, which would leave the engineering build. The release modules are unchanged.
4. **Scoped services per identity, through typed props only.** The entry builds the scoped services for each identity's captured context. `RealApp` and `Shell` see only the `om-ui` service types; they import nothing from the scope host, so the release bundle gains no scope code. A Settings page appears only when its service is supplied.
5. **First page: Settings > Plugins.** It runs the ADR-0298 host over a sample plugin from the frozen ADR-0266 corpus, in memory only, with site isolation off because the app and any plugin frame would share one site. The banner can offer the sample's release 2, to try the update review. The other scopes' pages follow in later slices on the same path.
6. **Provider.** The entry uses the in-page loopback provider, as the Core end-to-end build does, and says so in its banner. It never talks to a real Home.
