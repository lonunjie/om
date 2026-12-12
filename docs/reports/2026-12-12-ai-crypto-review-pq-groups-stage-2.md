# AI crypto review: second pass on post-quantum groups, stage 2

AI crypto review · 2026-12-12 · follow-up to area 6 (groups)

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit, and the beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

- Read: ADR-0281 (group post-quantum suite), ADR-0284 (256-device cap on a post-quantum group), ADR-0286 (group
  migration), ADR-0306 (stock OpenMLS 0.10 and profile 3), and the area 6 sources:
  [`GROUP_CHAT_ARCHITECTURE.md`](../architecture/groups/GROUP_CHAT_ARCHITECTURE.md), [`GROUP_COMMIT_AND_STATE_CONVERGENCE.md`](../architecture/groups/GROUP_COMMIT_AND_STATE_CONVERGENCE.md).
- Read: the frozen profile registry [`spec/registries/om-crypto-profiles.json`](../../spec/registries/om-crypto-profiles.json) (profile 3 pins suite 0x0010 and 256 members).
- Not read in full: [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md) and [`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md),
  which do not bear on the suite, the cap or the commit shape.

## What was reviewed

Stage 2 of the post-quantum groups work, commits 13acfe14 and 0cfe6c78: new Rooms on profile 3
(OM-Group-HybridPQ-Draft-v1, X-Wing suite 0x0010), the invitation carrying the Room's profile, the 256-device cap,
and the engine's refusal of Commits that change the group's settings. The questions asked were whether a member or
an inviter can move a Room, or a joiner, onto weaker cryptography, and whether the cap holds on arrival.

## Findings

### G2-1 (medium, fixed): the engine accepted an MLS external commit, which adds a leaf with no Add

RFC 9420 lets a client join by an external commit: it takes a GroupInfo carrying the epoch's external public key,
and commits itself into the tree through the update path. Such a Commit carries an `ExternalInit` proposal and no
Add. OM never joins this way, but the engine did not refuse it. A receiver read it as adding nothing and removing
nothing, so it passed the shape check that area 6 added (F6-1) under any intent other than admission, and the
committer's new leaf was checked only against the committer's own directory entry and attestation.

Who could use it: anyone holding a current GroupInfo, which in practice means a current member who exports one with
a modified client and hands it to a device that receivers still hold a validated head and directory entry for. The
clearest case is a removed member's device: the directory keeps its entry after the account is removed. The result
is the same kind of hidden leaf F6-1 closed: a reader the roster does not list, which survives the helper's own
removal. A current member can already leak what it reads, so the added harm is persistence and invisibility.

The test [`crates/om-core/tests/groups_openmls_external_commit.rs`](../../crates/om-core/tests/groups_openmls_external_commit.rs) builds this attack with stock OpenMLS on both
profile 2 and profile 3. Before the fix the receiver's `inspect_commit` returned
`added: [], removed: []` with the outsider as committer; after it, both reading and applying refuse with
`external_commit_refused`, and the Room carries on.

Fix (`crates/om-core/src/groups/openmls.rs`, `refused_shape`): a received Commit is refused when its sender is a new
member (`NewMemberCommit`) or it carries `ExternalInit`; when it changes settings (the existing GroupContext
extensions and ReInit refusal); and when it carries any proposal other than Add or Remove (pre-shared keys,
self-removal, custom and application-data proposals), none of which OM sends. Both `inspect_commit` and
`process_commit` apply it.

### Checked and sound

- **The 256 cap on arrival.** The admitter checks before it commits (`leaves_fit`) and every receiver checks a
  `member.admit` Commit against the cap of the profile the Room itself states, never one the sender claims. A
  member's own new device enters by `device.add`, which must name a current member at the same incarnation and is not
  capped, as ADR-0284 rule 3 requires. With F6-1 and G2-1, no other operation can add a leaf.
- **Invitation downgrade.** The invitation names the profile and the invitee makes its KeyPackage on that profile's
  pinned suite. After joining, the invitee reads the profile from the GroupContext (which the engine also checks
  against the profile's pinned suite) and refuses a Welcome whose Room runs another profile than the invitation
  named. An unknown profile is refused before any KeyPackage is made. The refusal leaves nothing behind: the engine
  is reopened from the stored record for each Core step and saved only when the step succeeds.
- **Weaker settings and ReInit.** GroupContext extensions (which carry the profile) and ReInit are refused on reading
  and applying. OpenMLS builds the staged proposal queue from inline and referenced proposals alike, so the check
  covers both; OM never stores a standalone proposal, so a reference to one fails anyway.

### Notes (no change made)

- **N-G2-1, an inviter can still offer a classical Room.** A member of an existing profile-2 Room invites to that
  Room on profile 2, as it must until migration (ADR-0286) is built. That is correct, and ADR-0284 rule 4 already asks
  the screen to say which protection a Room has; when the Room screens are built, the invitation screen should show
  it before the person accepts.
- **N-G2-2, the directory keeps a removed account's devices.** That is what made G2-1 usable by a removed member's
  device. It is harmless once G2-1 is refused, because every path that adds a leaf now checks the roster; pruning
  those entries on removal would be tidier defence in depth and can wait for the group cleanup work.

## Tests run

- `cargo test -p om-core --features groups-openmls,insecure-test-rng,test-loopback`: all 108 test binaries pass,
  including the new file (2 tests). Without the fix both new tests fail: the receiver reads the external commit.
- clippy with `-D warnings` on the touched crate, the validator and the docs check.
