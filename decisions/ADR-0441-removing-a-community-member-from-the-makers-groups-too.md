# ADR-0441 — Removing a community member can also take them out of the maker's groups

- **Status:** Accepted
- **Date:** 2026-12-30
- **Decided by:** operator, 2026-12-30 ("#1", option 1 of
  [`2026-12-29-communities-inside-communities-and-group-rules.md`](../docs/reports/2026-12-29-communities-inside-communities-and-group-rules.md)).
  The screen choices below are by the agent under
  [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them.
- **Scope:** `groups`, `reference_client_ui`. No wire object, registry, CDDL or Core change.
- **Amends:** ADR-0424 rule 1 ("Their groups do not change").
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups` and
  `ux_accessibility_personalization` (the constitution by its digest); the summaries of the other domains it lists.

## Decision

1. **Offered, not done by itself.** When the maker removes someone from a community, the question also has a tick, "Also
   remove them from …", naming the groups it covers. It starts unticked. Unticked, their groups do not change, as before.
2. **Which groups.** The community's groups that this person is in, where Core says they may remove people and the
   removed person is a member who is not an owner. A group someone else runs is not touched.
3. **How.** The community removal comes first, while a shared group still carries the news to their devices. Then the
   ordinary group removal, once for each group, with the authority the maker already has there. If Core refuses one, the
   page names the group they are still in.

## Not covered

- An invitation to a group that they have not accepted yet is left as it is.
- It is not a block. A group link they already hold works as it did, and "Add back" returns them to the community, not to
  its groups.
- Community powers over groups and communities inside communities stay unbuilt (options 2 and 3).

## Where did authority go?

Nowhere new. Each removal is the maker's own, under ADR-0424 for the community and the group's roles for the group.
