# Room pages for topics, services and bridges (ADR-0303 slice 4)

Date: 2026-12-12. Scope: `communities`, `services_bots` and `bridges` over `groups`, in the engineering build only
(ADR-0268, ADR-0299). Release builds show nothing new. No security claim.

## What was built

- **Client views.** `GroupApi` gains two optional queries, `topics(ctx, room)` and `scope(ctx, room)`, over Core's
  Room state (slices 1 and 3). The runtime offers them only when started with `roomScope: true`, and the web app passes
  that only with the engineering module (`apps/web/src/core/loadCore.ts`), which only the engineering entry supplies.
  A release client has neither method, so no screen can show them; a release groups module reads them empty and its
  Core refuses every topic step.
- **The page.** A Room's settings sheet shows a "Topics, services and bridges" section (`RoomScope`) when the client has
  both views. It lists the Room's topics with their status, creates a topic, and marks one resolved, reopened or
  archived where Core says this person may (`canManage`). It lists the services and bridges the Room carries: the head
  version, how many endpoints are usable, the Room's installations or mappings, and a plain sentence when two competing
  updates froze one. Every step goes through the Action Registry (`group-create-topic`, `group-set-topic-status`) and
  Core, which checks it exactly as every member will; a refusal is said in words. A title over Core's 256-byte bound is
  caught before it is sent.
- **Another member's changes.** The section reads nothing of its own: it re-reads Core's Room state on the change feed
  (ADR-0209). Core builds that state from the Room's messages on every device, so a topic another member created or
  closed appears as soon as the frame arrives.
- **A gap closed on the way.** The simulator in `@om/core-harness` did not handle the slice 1 and slice 3 intents, which
  broke `tsc -b`. It now refuses them with `not_in_this_build`, as a release Core does.

## Checks

- Two real engineering Cores with OpenMLS over the in-memory carriage
  (`packages/om-core-wasm/src/room-scope.test.ts`): Alice creates a topic and resolves it; Bob's own Core shows both,
  without the right to manage it, and refuses Bob's own status change. A runtime not started for the engineering build
  has neither view; a release groups module, even one built before these queries existed, reads them empty.
- The page (`packages/om-ui/src/groups/RoomScope.test.tsx`): absent without the views; another member's topic, service
  and bridge appear after the change feed fires; create, resolve and a refusal go through the registry; the long title
  is held back; axe finds nothing.
- Registry parsing of both new actions, including bad titles and statuses.

## Not built

- Adding a service or bridge to a Room from this page: Rooms cannot yet admit a service or bridge as a member
  (ADR-0303 slice 3 notes), so the page only shows what the Room carries.
- The Communities page still takes its Room views from its host; feeding it these same views is a later step.
