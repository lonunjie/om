# Plugins and bridges checked for release packaging: not ready, 2026-12-19

Picked from [`ROADMAP.md`](../../ROADMAP.md)'s construction checklist after same-Wi-Fi delivery
([ADR-0343](../../decisions/ADR-0343-same-wifi-delivery-in-the-release-modules.md)): the job was to put the built plugin support
into both release Core modules and the production web build, the same way as ADR-0341 to ADR-0343, or bridges if plugins were
not ready. Neither is ready, so nothing was packaged and no ADR was taken. The roadmap rows now say what is missing.

Design sources read: ADR-0340 decision 7; the plugins build plan ([`2026-11-23-plugins-build-plan.md`](../reports/2026-11-23-plugins-build-plan.md)), the slice 5 report
([`2026-12-11-plugins-slice5.md`](../reports/2026-12-11-plugins-slice5.md)), the plugin settings host report ([`2026-12-12-plugin-settings-host.md`](../reports/2026-12-12-plugin-settings-host.md)), the V-010 runtime spike
README; ADR-0266 rule 10 and the isolation list in [`PLUGIN_AND_APP_EXTENSION_ARCHITECTURE.md`](../architecture/ecosystem/PLUGIN_AND_APP_EXTENSION_ARCHITECTURE.md); the bridges build plan
([`2026-11-23-bridges-build-plan.md`](../reports/2026-11-23-bridges-build-plan.md)); the code named below. Not read in full: the domain documents `design_gate.py needs` lists for
plugin code (client distribution, crypto, discovery, identity and the rest), ADR-0259, ADR-0260, ADR-0268, ADR-0287, ADR-0298.
No design-bound file changed.

## What exists

- **Plugins.** `om_core::plugin_control` and `plugin_host` (release chains, grants, update ceilings, taint, the confirmation bound
  to the exact action, budgets) and `plugin_component` (scope-engines only); the `PluginsDo` command in the engineering artifact;
  the settings host `apps/web/src/host/scope/plugins.ts` and `PluginSettings` in `om-ui`. The only plugin on offer is the ADR-0266
  corpus sample (`apps/web/src/dev/realPlugins.ts`), held in memory.
- **Bridges.** `om_core::bridge_*` (control, fidelity, identity, provenance, Room state), the `om-bridge-matrix` sans-IO adapter
  for a Matrix test network, and the Room bridge views in `apps/web/src/host/scope/bridge.ts` with `denyAll` authority.

## Why it was not packaged

A release build carrying either would show a person a screen that cannot do anything, which the operator ruled out ("no
half-baked" releases, ADR-0340 and the roadmap rules):

- **Plugins.** The host says it itself: "The plugin frame runtime is not built yet, so nothing here runs plugin code, renders a
  plugin tree or sends for it." Missing, in build-plan order: the web plugin runtime (slices 3, 6 and 7 on the PWA side: a sandboxed
  frame or worker on a *different registrable domain*, a component-to-core transpile because no browser runs the Component Model,
  exact-origin `MessageChannel` binding); the DeviceVault signer for a plugin's own `local_component` (slice 5 left it as a trait);
  and a way to install a real plugin, by direct link or share (no catalog, C-01). Without a source, a release build's Settings >
  Plugins would have nothing to install.
- **Bridges.** A bridge runs as a replaceable endpoint outside the client, with no project-hosted gateway (C-01). Build plan
  slice 6 (the reference adapter running as an endpoint against a real foreign network) is not built, and the web host grants no
  bridge authority. A release build would show bridge state with nothing to connect.

Packaging only the Core half (as ADR-0343's first slice did) was considered and not done: it would grow each signed module for code
no release build can reach, and the build plan keeps plugin host code unreachable in any build until the adversarial suite passes
on the PWA runtime.

## Open question for the operator (design is silent)

- **Which site serves plugin frames?** ADR-0266 rule 10 and the plugin architecture require a different registrable domain from
  the app, with no same-site fallback. Nothing decides whose domain that is: one the project runs would be a project-hosted
  service (C-01), while serving frames from each person's own Home is not in the design either. This needs a decision before the
  web plugin runtime can be built.

## Next

The plugin runtime is the next real internal for plugins, after the question above. For bridges, slice 6 (a reference endpoint a
person can run) comes first. Neither is needed for a person to set OM up and talk to people, so the operator may also choose to
leave both out of the first real release; that is their call, not this note's.
