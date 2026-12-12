# AI crypto review, area 6: groups

AI crypto review · 2026-12-12 · area 6 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit. The beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

- Read in full: [`GROUP_CHAT_ARCHITECTURE.md`](../architecture/groups/GROUP_CHAT_ARCHITECTURE.md), [`GROUP_COMMIT_AND_STATE_CONVERGENCE.md`](../architecture/groups/GROUP_COMMIT_AND_STATE_CONVERGENCE.md), the decision of ADR-0306, and
  (for area 1, the same day) the six domains the design gate names for `crates/om-core/src/groups/`.
- Not read in full: [`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md), [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md),
  ADR-0173, ADR-0176, ADR-0189, ADR-0281, ADR-0284 and ADR-0286. Their rules were taken from the code comments and the
  ADRs' decision sections.

## Code reviewed

- `groups/journal.rs`: preparing, receiving and accepting Commits (`group_journal_prepare`, `group_receive_commit`).
- `groups/flow.rs`: `group_commit_in`, admission, leave and removal planning (`group_admit`, `group_leave`,
  `group_remove`, `group_reduce`), and how added devices enter the Room's directory.
- `groups/endpoint.rs` (`group_heads`, `group_bind`, `group_device_authorized`), `groups/binding.rs`,
  `groups/carry.rs` (the heads a committer attaches to a Commit, D93), `groups/openmls.rs` (`inspect_commit`),
  `groups/migration.rs` and `crypto/profile.rs` (`migration_allowed`).

## Findings

### F6-1 (high, fixed): a Commit's MLS adds and removes were not compared with its intent on receipt

- **Attack.** An authorized member (an admin, or any member for an operation members may do) builds the MLS Commit
  outside its own journal. Only the sender's journal checked that the Commit's kind matches the intent; a receiver
  compared the leaves only for `device.add` and `device.remove_revoked`. So the committer could:
  1. pair a settings change (timer, role, admission) with an MLS Add of a device of an account outside the member list.
     The committer attaches a signed head for that account (D93), which every receiver accepts because the Commit adds
     a device of it. The leaf joins the MLS tree, so it decrypts every later message, but it never enters the Room's
     directory or roster, so nobody sees it. Removing the committer later leaves it in place: a hidden reader that
     outlives its author's removal.
  2. pair `member.remove` of Bob with a Commit that leaves Bob's devices in the tree (or removes someone else's). The
     roster says Bob is gone while Bob keeps decrypting.
  3. pair any change with an MLS Remove of another member's device, which silently cuts that member off.
- **Design.** "Membership-changing state is bound atomically to the MLS epoch transition so the human roster and
  cryptographic roster cannot silently diverge" ([`GROUP_CHAT_ARCHITECTURE.md`](../architecture/groups/GROUP_CHAT_ARCHITECTURE.md)); removing a person removes "all current
  Alice device leaves" (same document); [`GROUP_COMMIT_AND_STATE_CONVERGENCE.md`](../architecture/groups/GROUP_COMMIT_AND_STATE_CONVERGENCE.md) sections 1 and 4.
- **Fix (c788c3f).** The journal checks the shape for every operation: an admission adds at least one leaf and removes
  none, a removal or leave removes at least one and adds none, and every other operation adds and removes nothing. The
  flow then checks, against this device's own directory and heads, that an admission adds only devices a head of the
  admitted account proves, and that a removal or leave removes exactly that account's leaves. Our own echoed candidate
  is recognised before the check, because its author cannot open it and the engine reports no leaves for it. Tests: a
  forged admin Commit of each kind is refused on the stand-in engine and on OpenMLS, and the directory check has a unit
  test. No departure; this enforces existing design.
- **Residual.** A malicious admin can still admit an account it vouches for, openly: that is an ordinary, visible
  admission and appears in the roster.

### N6-1 (note): post-quantum groups are being built now

ADR-0306 moved the engine to OpenMLS 0.10.0-rc.2 today (stage 1); profile 3 on the draft hybrid suite, invitations
that name the profile, and the migration path are later stages. When they land, they need this review's second pass on
three points: a joiner refuses a Welcome or KeyPackage request for a lower profile than the invitation named; nothing
lets a Room move to a lower group generation (`migration_allowed` is monotone today, and the record checks in
`groups/migration.rs` are not yet called from the receive path); and the 256-member cap of ADR-0284 is enforced on
receipt as well as on admission.

### N6-2 (note): one group-call test fails on OpenMLS

`removing_a_member_from_the_room_takes_it_out_of_the_call` in `tests/groups_flow.rs` fails with `bad_journal_state`
when run with the `groups-openmls` feature, before and after the fix above. It passes on the stand-in engine. This
belongs to the group-call work, not to this review; it is noted so the call line can look at it.

## Summary

One high finding, fixed: a group member able to commit could have planted a hidden reader that survived its own
removal, or made a removal that did not remove. No other flaw found in the commit, binding and directory paths.
