# ADR-0301 — Rooms stay out of signed releases until their release gates pass (delegated; additive)

- **Status:** Delegated design decision (additive). Built 2026-12-12.
- **Date:** 2026-12-12
- **Decided by:** the coordinating agent under the operator's delegation of 2026-12-12 ("Complete as many as you can autonomously. Make the best decisions to reach our goal for this messaging app."), when the operator asked for the next beta release ("Release it").
- **Scope:** what a signed web release offers of groups (Rooms). No wire, crypto or Core change.
- **Builds on:** ADR-0177 point 2 (pre-release items block any public or beta release of groups), ADR-0187 (the groups module ships in every build and loads on first use), [`release-declaration-proposal.md`](../docs/operator/release-declaration-proposal.md) option A, ADR-0281 and ADR-0284 (the first post-quantum group profile).

## Design sources read

The design gate named four domains for the code change: client_endpoint_distribution, discovery_first_contact, relay_reachability, ux_accessibility_personalization. Read in full: ADR-0177, the release declaration proposal (its groups and calls sections), [`CUTOVER.md`](../deploy/CUTOVER.md), the deploy kit README's release section and the code this change touches (`Shell.tsx`'s groups entry points, `RealApp.tsx`'s groups loader, `vite.config.ts`). Read in part: ADR-0187 and [`RELEASE_WAVES_AND_SCOPED_ENGINEERING_UNLOCK.md`](../docs/process/RELEASE_WAVES_AND_SCOPED_ENGINEERING_UNLOCK.md) (sections 1 to 4). Not read for this change: the other documents and ADRs the gate listed for those domains. The change removes entry points from one kind of build and adds nothing a person can do.

## Context

The live site serves 0.0.12. Since ADR-0187 there is no build flag for groups, so a release built from `main` would put Rooms in front of everyone. ADR-0177 point 2 says the V-004, V-009 and V-019 pre-release items block any public or beta release of groups, and none is recorded as met. The operator also wants post-quantum groups soon (ADR-0281): Rooms made now would be classical and would later need a migration.

## Decision

1. A build made by `build/release.mjs` for signing (`OM_RELEASE_BUILD=1`) compiles `__OM_RELEASE_BUILD__ = true`. `src/core/roomsRelease.ts` then makes `ROOMS_OFFERED` false while `ROOMS_IN_RELEASE` is false.
2. With `ROOMS_OFFERED` false the app offers no way into Rooms: no New group button or Omnibar action, no groups loader, and no held invitations, rejoin requests, invitations or group status on the Chats page. The groups module still ships in the release (ADR-0187 is unchanged); nothing loads it.
3. Every other build keeps Rooms: dev, harness, the end-to-end builds and a plain `pnpm build`. Engineering and the groups end-to-end runs are unchanged.
4. Releasing Rooms is a reviewed one-line change of `ROOMS_IN_RELEASE`, with an ADR that records the gates passed or waived. The intended moment is when new groups start on the post-quantum profile.

## Consequences

- 0.2.0 and later releases stay inside the `om-open-beta-1` declaration, which offers no `groups` scope.
- Someone on an engineering build could still send a Room invitation to a release user; the release shows nothing for it, and the invitation expires as an unanswered one would.

Design-Departures: none.
