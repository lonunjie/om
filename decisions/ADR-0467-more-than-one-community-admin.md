# ADR-0467 — More than one community admin

- **Status:** Accepted
- **Date:** 2027-01-02
- **Decided by:** accepted by operator delegation (operator instruction 2027-01-01 to build more than one community admin).
- **Scope:** `groups`, `reference_client_ui`. One new registered critical extension on `SpaceControlState`. No frozen wire
  object, CDDL or assigned registry value changes.
- **Amends:** ADR-0415 (one maker), ADR-0424 "Not built" (more than one community admin). Audited text is unchanged.
- **Design sources read:** SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION "Governance" and "Space control-state convergence",
  ADR-0086, ADR-0122.

## Decision

1. **Admins.** A community's admins are the accounts in its `governance`, with threshold 1. Each can do for the community
   what its maker could: list and unlist groups they may speak for, rename it, answer requests to join, remove members and
   add them back, and make or remove admins. The maker is an admin like the others. At most 64.
2. **No power over groups.** Being a community admin gives nothing in any group. Listing a group still needs that group's
   `room.manage_profile`.
3. **Off by default.** Nobody becomes an admin unless an admin picks them, from the community's members, and confirms.
4. **Ending it.** An admin can remove another, who stays a member, or step down while another admin remains. The last admin
   cannot step down. An admin steps down before leaving. Handing the community over is making an admin, then stepping down.
   Only admins are shown who the admins are.
5. **The change log.** The frozen state names one previous version. The new critical extension
   `om.critical.space-control-log.v1` lists the latest 32 changes, newest first: the versions each one followed (two or
   more for a resolution, which is how it references the competing heads), who made it, whether it added anything, and what
   it added or removed. An app that does not know the extension refuses the state.
6. **Two changes at once.** A device keeps every version that none of the others follows. No time, arrival order or
   provider picks between them. The community is **on hold** when two of them differ in what they added (admins, groups or
   the name), or when together they leave no admin. Letting someone join carries no authority and never puts it on hold. While on hold, admins can still remove members, remove groups, remove admins, step down and leave
   (ADR-0122 rule 1). Nothing can be added or renamed, and requests to join wait. What both sides added since they parted
   is not in force, except that people who joined stay. Versions that only one side added to, or only removed from, combine
   by themselves.
7. **An admin taken out cannot add.** If one side removed the admin who signed the other side's latest version, only the
   removals of that other version count. The signature, not what the log says, names that admin.
8. **Resolving.** An admin who was one before the versions parted, and whom neither side removed, picks which version to
   keep. Removals from every side stay. The resolution follows all the competing versions and is the next version.
9. **Who accepts what.** A version that follows a held one counts if an admin of the held versions signed it. A competing
   one counts if its signer was an admin where they parted. A version further ahead than the log reaches, with no shared
   version, counts only from a current admin. Anything else is dropped.

## Limits

- A removed admin who kept an old version can, within 32 changes, still sign removals against it (ADR-0122 rule 1), and
  so can remove members, groups and other admins. Where that leaves no admin, as when two admins remove each other, nobody
  can resolve it: a new community is made. A removed admin can block, never take over (ADR-0122 rule 8).
- A change reaches the members its signer shares one of the community's groups with. Others are reached by an admin who
  does, at that admin's next change.
- A new admin learns who was removed only from the versions they received and the log.
- A group names one admin to people outside the community. When that one stops being an admin, an admin who may edit the
  group's profile names themselves there (their app does it by itself). Until then new requests through that group go
  unanswered.

## Where did authority go?

To the accounts an admin picks, over the community's own name, member list, group list and admin list. None of it reaches a
group, a device, a Beacon or anyone's identity. Members observe nothing new but the admin changes inside the state they
already receive.
