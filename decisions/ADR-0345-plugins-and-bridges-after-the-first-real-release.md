# ADR-0345 — Plugins and bridges wait until after the first real release (phase scope, by delegation; amends ADR-0340 decision 7 and its consequences for these two scopes only)

- **Status:** Accepted.
- **Date:** 2026-12-19
- **Decided by:** the project's coordinating agent by delegation, under the operator's construction-phase direction of 2026-12-18 (recorded in [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md)): the first real release comes when the internals are solid for most people and only UI and UX polish is left.
- **Amends:** ADR-0340 decision 7 and its consequence "the packaging items of decision 7 are done before it", for the `plugins` ([ADR-0259](ADR-0259-authorize-plugins-engineering.md)) and `bridges` ([ADR-0260](ADR-0260-authorize-bridges-engineering.md)) scopes only. No audited design text changes; both scopes stay authorized for engineering.
- **Design sources read:** ADR-0340 in full; [`ROADMAP.md`](../ROADMAP.md); the 2026-12-19 packaging check [`2026-12-19-plugins-and-bridges-not-packageable.md`](../docs/handoff/2026-12-19-plugins-and-bridges-not-packageable.md). Not read in full: ADR-0259, ADR-0260, ADR-0266 and the plugin and bridge architecture documents; this decision changes when the scopes ship, not what they are.

## Context

The 2026-12-19 check found that neither scope can be packaged for a release build: no plugin runtime runs plugin code, and no bridge endpoint exists for a person to run. A release build carrying either would show a screen that does nothing. ADR-0340 had them on the list of packaging work to finish before the first real release. Neither is needed for an everyday person to set OM up, talk to people and keep their history, which is what "solid for most people" means in the roadmap.

## Decision

1. **Plugins and bridges are not part of the first real release.** They are no longer on the list of packaging work that must be done before it, and the roadmap's construction checklist does not count them. They stay off in release builds, as today.
2. **Their engineering continues when it is the most useful work left**, under the same authorizations and release obligations (ADR-0259, ADR-0260). They can join any later release once they work end to end.
3. **The plugin-frame hosting question stays open and goes with them.** ADR-0266 rule 10 requires plugin frames on a different registrable domain from the app; nothing yet decides whose domain that is (a project-run domain would be a project-hosted service, C-01; serving from each person's own Home is not in the design). It is a question for the operator, not decided here.

## Where did authority go?

Nowhere. This moves two scopes later; it grants nothing and removes no protection.

## Consequences

- The roadmap's "Leaving Construction" table lists plugins and bridges under a separate "After the first real release" line, so they no longer block Finishing.
- ADR-0340 decision 7's other items are unchanged.

Design-Departures: none.
