# Communities inside communities, and community-wide group rules: the choice to make first (2026-12-29)

**Ask:** "Keep building." and "Build all the unbuilt items." (operator), for the row "Communities inside communities;
community-wide group rules. Core has parts for engineering builds".

**Finding:** nothing was built. Each half needs a new signed record that is not frozen, and whether a community should
have powers over its groups at all is the operator's choice. The communities work so far (ADR-0415, ADR-0424) covers
neither half.

**Chosen 2026-12-30:** option 1, built by ADR-0441. Options 2 and 3 stay unbuilt.

## Design sources read

Read in full: [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md),
[`space-carriage.cddl`](../../spec/cddl/space-carriage.cddl), ADR-0303, 0415 and 0424, and the communities summary.
Read in part: [`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md),
[`space-publication.cddl`](../../spec/cddl/space-publication.cddl), [`group.cddl`](../../spec/cddl/group.cddl), Core's
`space_binding.rs`, `space_control.rs` and `groups/flow/community.rs`. Not read: the other documents the design gate
lists for community code (crypto, identity, metadata, UX and the rest). Whoever builds reads them first.

## How it is today

- **Communities inside communities.** A community's signed state can already list another community as a child
  (child kind 3). The design makes a link official only when the child accepts it too, and the child's state has no place
  for that acceptance (ADR-0424). Nesting gives no authority in the design: it only organizes.
- **Community-wide group rules.** The design has a group opt in, and name what its one parent community may manage
  (profile, joining, removing and banning, roles, deleting others' messages, topics). Core can check a delegated action
  against such a binding in engineering builds. The group's own record of the binding
  (`space_authority_binding`, reserved in [`group.cddl`](../../spec/cddl/group.cddl), ADR-0176) is not frozen.

## Options

**1. Only the removal step (recommended).** When the maker removes someone from a community, offer to remove them from the
community's groups that the maker still runs.

- Uses the maker's existing admin power in each group. No new wire object and no new authority.
- Adds to ADR-0424 ("Their groups do not change"), so it needs the operator's yes.
- Groups run by someone else are not touched.
- Size: about one job.

**2. Community powers over groups.** Each group's admins choose to let the community manage named things.

- Freezes the group's binding record, then builds delegated actions, both ways to end the link and the screens.
- Everyone in such a group needs the update.
- Size: several jobs.

**3. Communities inside communities.** Start with communities the same person made.

- A new signed acceptance from the child community, and a way to show and join a child community.
- Organizing only: no powers and no automatic joining.
- Size: one or two jobs.

**4. Leave all of it for later.**

Options 2 and 3 are large for something with no users yet ([`ROADMAP.md`](../../ROADMAP.md), "Fit the phase").

## Where did authority go?

Option 1: nowhere new. Option 2: to the community's maker, only over what each group's admins grant, until either side
ends it. Option 3: nowhere; a nested community only lists.
