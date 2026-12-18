# ADR-0340 — Construction phase: no public release until internals are solid; when one ships, every built feature ships on and maturity gates become evidence gathered after release (operator decision)

- **Status:** Accepted (operator decision, 2026-12-18). Changes when OM releases, which built features a release build offers, and when maturity evidence is due. No Core rule, frozen wire object, registry row, domain-separation label or audited text changes. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-18
- **Decided by:** the operator, 2026-12-18: "since we are in beta/dev mode now, we just include everything in the release"; "we don't send any info without user consent. That's a main constitution of OM that should not break."; and then "Let's not keep building releases that are half-baked. [...] for an actual release, id rather have them when we have a truly usable product. [...] We are now working on internals. It's like a house were are still on the main construction phase. You don't invite guests then."
- **Amends (release-gate sections only):** [ADR-0217](ADR-0217-authorize-calls-engineering.md) point 4, [ADR-0300](ADR-0300-group-call-media-routes-direct-first-then-self-hosted-sfu.md), [ADR-0314](ADR-0314-rooms-past-256-devices-one-hybrid-tree-not-the-combiner.md) consequences, [ADR-0324](ADR-0324-room-profile-4-larger-limit-behind-a-switch.md), [ADR-0335](ADR-0335-rooms-in-signed-releases.md) decisions 2, 4 and 6, [ADR-0338](ADR-0338-forwarded-group-call-browser-run.md), [ADR-0339](ADR-0339-lan-files-over-an-open-channel.md) decision 7.
- **Design sources read:** ADR-0217, ADR-0335, ADR-0339 in full; the release-gate parts of ADR-0300, ADR-0314, ADR-0324 and ADR-0338; [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md) rule C-31 (no telemetry for analytics; diagnostics local, redacted and user-exported by default); the web build (`vite.config.ts`, `build/release.mjs`, `build/release-guards.mjs`, `src/main.tsx`, `src/core/loadCore.ts`, `src/core/Shell.tsx`, `src/core/HelpScreen.tsx`), [`packages/om-core-wasm/build.mjs`](../packages/om-core-wasm/build.mjs) and the `production`/`scope-engines` compile guard in `om-core`. The domain documents that `design_gate.py needs` lists for `apps/web` (client distribution, UX and the rest) were **not** read in full; this decision adds no authority, key, label, stored field or wire object.

## Context

OM has no users yet. Signed builds kept many finished features off until maturity evidence arrived: a phone measurement at 512 devices, a second browser engine and a native runtime for calls, runs on two real devices over real Wi-Fi. That evidence needs people using the features, and people only use what a release offers. At the same time OM's internals are still being built, and a release that half works helps nobody. The operator compared it to a house: guests come in the finishing phase, not during construction.

## Decision

1. **Construction phase now.** OM makes no new public release (0.2.0 stays the published beta; the frozen 0.2.1 is not released) until its internals are solid for most people and the remaining work is UI and UX polish. Version numbers inside the repository may move freely; a public release is the operator's call.
2. **When the first real release ships, every built feature ships on.** No Labs page, per-feature opt-ins or release channels yet; those belong to a later stability phase. The web app reads this from one compile-time value, `__OM_CANARY__` (true in every non-dev bundle), in `src/core/canary.ts`, so production and signed release builds already offer every feature switched on below. Dev, harness and e2e bundles keep their own flags, so those runs are unchanged.
3. **Maturity gates become post-release evidence.** Phone measurements (V-022 budgets at 512 leaves), the second browser engine, the native runtime, reconnect and real-device runs (V-007 for calls, the ADR-0339 two-device run) are gathered from early users and are due before the stability phase, not before the first real release. They are not waived: each stays open in its ADR and gate ledger.
4. **The constitution does not move.**
   - Nothing is sent without the person's consent (C-31: diagnostics stay local, redacted and user-exported by default). A future crash or usage report is off by default and offers "ask each time" or "always send"; it is not built now.
   - Settings that reveal something and start off for privacy keep their default: link previews stay a per-device setting, off by default (ADR-0327).
   - The beta line "not independently audited; no security claims" stays, and `om-open-beta-1` keeps `claims: []`.
5. **On in production and release builds (this decision):** Rooms (already, ADR-0335); one-to-one calls (ADR-0217); group calls, direct mesh up to 4 devices and forwarded past 4 through a host this device knows (ADR-0300, ADR-0305, ADR-0338); larger Rooms on profile 4, up to 512 devices (`largeRooms`, ADR-0324, ADR-0330). `om-open-beta-1` adds `calls` to its scopes, with this ADR as its waiver record.
6. **Not built, so off:** Rooms of 2,000 devices (Home fan-out, ADR-0332) are design only.
7. **Built but not yet packaged for a release build, so off and listed** (packaging work, not a gate):
   - The scope engines: same-Wi-Fi messages, files and typing hints (`local_delivery`, ADR-0336, ADR-0339), plugins, import and export with archives (`portability`), Room topics, services and bots, bridges and moderation, communities and publications. They run only in the engineering Core artifact, which `om-core` compiles without the `production` marker (a compile error forbids combining them), and only under the engineering host with the in-page test provider and an in-memory plugin store. A release build needs a production scope artifact in the signed module table and a host composition over the real Home.
   - *(Packaged on 2026-12-19 by [ADR-0341](ADR-0341-stickers-and-reactions-in-the-release-modules.md): both release modules now carry it, and it is on.)* Expressive media (stickers and reactions, ADR-0250): a separate Core artifact that replaces both signed modules at start. The release pipeline does not build or sign it, and the release guards and size budget expect exactly the base and groups modules.
8. **Reporting a problem.** Settings > Help and feedback > Report a problem opens a prefilled GitHub issue on `lonunjie/om` in the person's browser with only the app version and a coarse platform ("Chrome on macOS", no versions). OM itself sends nothing; the person sees and submits the form.

## Where did authority go?

Nowhere new. Each feature keeps the authority its own ADR gives it; Core still refuses every call, group and profile step it would refuse in an engineering build. What changed is which build offers them, and that maturity evidence is collected after release instead of before it.

## Consequences

- No release is made or prepared by this ADR. The first real release, when the operator calls it, offers calls, group calls and larger Rooms without further work; the packaging items of decision 7 are done before it, and the full pre-release check runs then.
- Moving to the stability phase (channels, Labs, full maturity gates) is the operator's decision and gets its own ADR.

Design-Departures: ADR-0217 point 4, ADR-0335 decisions 2, 4 and 6, ADR-0339 decision 7 (release gates moved to post-release evidence by operator decision; local delivery itself stays off until packaged).
