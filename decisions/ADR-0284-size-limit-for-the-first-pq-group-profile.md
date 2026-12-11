# ADR-0284 — Size limit for the first post-quantum group profile: 256 members (delegated; additive)

- **Status:** Delegated design decision (additive). Independent review remains required, including a human cryptographer before the profile ships.
- **Date:** 2026-12-11
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.")
- **Scope:** the size limit that [ADR-0281](ADR-0281-first-pq-group-profile-and-equal-generation-replacement.md) rule 3 leaves to the ADR-0107 trigger-3 bandwidth review. No wire, registry or audited text changes. The ADR-0107 adoption triggers are unchanged.
- **Source:** [`docs/reports/2026-12-11-pq-group-bandwidth-review.md`](../docs/reports/2026-12-11-pq-group-bandwidth-review.md) sections 3, 4 and 6; measurements in [`verification/results/pq-group-bandwidth-latest.json`](../verification/results/pq-group-bandwidth-latest.json).

## Context

ADR-0281 picks `MLKEM768X25519_AES128GCM_SHA256_Ed25519` for the first hybrid post-quantum group profile and says the trigger-3 review "sets a size limit for post-quantum groups". The review measured OpenMLS 0.10.0-rc.2 with OM's real group credential, one device per member, on the draft code point 0x0010 under the test range:

| Members (MLS leaves) | Joiner download (Welcome with tree) | Typical commit | Worst commit |
|---|---|---|---|
| 64 | 0.39 MB | 19 KB (measured) | 86 KB |
| 256 | 1.5 MB | about 24 KB (estimated) | 313 KB |
| 1000 | 6.0 MB | about 29 KB (estimated) | 1.19 MB |

The typical commit is an update in a fully populated tree. It was measured up to 64 members; the larger values add about 2.4 KB for each extra level of the tree, which is how the measured values grow. The worst commit is an update right after a batch add, as measured.

The joiner download and the worst commit, which comes right after a batch add or after many removals, grow with the number of leaves. The worst commit is about 300 KB at 256 leaves and passes 1 MB near 1000, sent to every member, which is too much for a phone on a mobile network. The wire already caps membership at 512 (ADR-0176 F-27), and the reference client's provisional cap is 32 members (G7).

## Decision

1. **Limit.** The first post-quantum group profile carries `max_group_members: 256`, written into its registry entry when the entry is allocated (ADR-0281 rule 3, report section 6). The limit counts MLS leaves: every device of every member account, and every service or bridge endpoint, because that is what the cost depends on.
2. **Admission.** While a group is on this profile, a GroupControlIntent that admits a new member account, service endpoint or bridge endpoint is refused as `group_full` when the group would then have more than 256 leaves. The intent is rejected on validation against its parent state, like the existing membership cap, so every member reaches the same result.
3. **A member's own new device is never refused by this limit.** Automatic device adds for current members (ADR-0128 rule 2) are allowed above 256 leaves, because refusing them would cut a member's new phone off from a group that member already belongs to. Removals and the wire cap of 512 members still bound the group. The reference client tells an admin when the group has passed 256 leaves this way, and new members wait until the count is back at or under the limit.
4. **Migration.** A classical group moves to this profile automatically (ADR-0107, ADR-0128 rule 8) only when it has at most 256 leaves. A larger group stays on the classical profile and every surface says that it is classically confidential, as all groups are today (R-173, R-276). A group on this profile never moves back to the classical profile to grow, because the floor is monotone (ADR-0281 rule 4).
5. **Where the check lives.** The leaf count is part of the migration check (`Registry::migration_allowed` gains the target profile's `max_group_members`) and of admission validation in `crates/om-core/src/groups.rs`. Both are written in the same change that allocates the profile entry; nothing is enforced before then because no group can be on the profile.
6. **Revisit.** The limit is checked again on a real phone under the V-022 performance budgets before the profile ships, and with the final code point and a second interoperable implementation. Raising or lowering it before the entry is allocated needs a new ADR; after allocation the entry is immutable, so a different limit needs a new profile entry.

## Alternatives considered

- *No limit:* rejected. A 1000-member group would send a commit of about 1.2 MB to every member in the worst case.
- *Count member accounts instead of leaves:* rejected. The cost follows the tree, and a member with three devices costs three leaves.
- *Refuse a member's new device at the limit:* rejected. It breaks the group for someone who is already in it, which is worse than a group running slightly above the measured size.
- *Move a group back to the classical profile when it grows:* rejected. It would be a downgrade, which the floor forbids.

## Consequences

- ADR-0281 rule 3's open size limit is decided. Report section 4's proposal is adopted with the leaf rules above.
- The reference client's 32-member cap is unchanged and stays well under this limit.
- Still open, as in ADR-0281: the final code point, interoperability between two implementations, the migration wire encoding, G-V19-4, and independent review.
