# Communities: build plan (2026-12-28)

A first version was built the same day ([ADR-0415](../../decisions/ADR-0415-communities-first-version.md)); it differs from this plan where that record says. The operator asked for communities ("Build everything"), and the shape to aim for is WhatsApp's: an
announcements group plus linked groups. This note fits that shape to the design and orders the work.

**Design sources read:** in full, [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md),
[`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md),
[`space-publication.cddl`](../../spec/cddl/space-publication.cddl) (the Space objects). **Not read:**
[`MESSENGER_BASELINE_AND_ECOSYSTEM_QUEUE.md`](../process/MESSENGER_BASELINE_AND_ECOSYSTEM_QUEUE.md), ADR-0083.

## Where the design differs from WhatsApp

- A community is a Space. Joining it joins **no** group, and joining a group joins no community. So "Join community"
  may also join the announcements group only if the screen says so and the person presses for it.
- "No Space-wide giant MLS roster". An announcements group holding every member is one, and a group is capped at 512.
  So make it **optional** (offered, not required), and keep the community's membership in the Space state.
- A linked group is official only when the community **and the group** both say so. Either side can unlink.

## What exists

Core checks signed community state (`space_control.rs`, `space_binding.rs`, `community_directory.rs`); the engineering
module exposes it (`crates/om-wasm/src/communities.rs`); preview screens are in `packages/om-ui/src/communities/`.
Nothing in Core writes or signs a community, and nothing sends one to anyone.

## Choices to record in an ADR before code

1. **Carrier.** A new group event kind that holds one signed `SpaceControlState`, sent inside the announcements group,
   as kind 19 does for service heads (ADR-0307). Without an announcements group, send it over each member's 1:1 chat.
2. **The group's "yes".** A second new record, committed by a group admin, naming the Space. `space_authority_binding`
   is not frozen. A plain link needs no delegated powers, so leave delegation out of the first version.
3. **Link evidence** (`space-child-link` key 3, bytes of no stated format): the bytes of that record from choice 2.
4. **Joining a linked group:** the existing group link with admin approval.

New kinds are permanent registry entries: write the CDDL, the registry lines and both codecs' vectors first.

## Order, each step whole and hidden until the last

1. ADR, CDDL, registries, vectors.
2. Core: make and sign a community, carry it, tell newcomers, link and unlink a group. Tests with three people.
3. Module and platform API, then screens: new community, community page, add a group, join a group. Phone sizes.
4. Browser test, then turn it on in release builds with a note in the handoff.
