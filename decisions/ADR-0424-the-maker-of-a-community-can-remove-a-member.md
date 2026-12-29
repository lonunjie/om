# ADR-0424 — The maker of a community can remove a member

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** operator instruction 2026-12-28 ("build all the unbuilt items").
- **Scope:** `groups`, `reference_client_ui`. No wire object, registry or CDDL change.
- **Amends:** ADR-0415 "Not built" (the maker removing members).
- **Amended by:** ADR-0441 (rule 1: the maker may also take them out of the groups the maker runs).

## Decision

1. **Removing.** The maker takes a member out on the Community page, after a second press. The next version of the state no
   longer lists them; it is sent to them too, so their device forgets the community (ADR-0415 point 7). Their groups do not
   change: a group's admins decide who is in it.
2. **Staying out.** The maker's device keeps the removed accounts and does not answer their requests to join. Only the maker
   puts them back ("Add back"), which sends them the community again. Leaving by one's own choice is not removal: that
   person can press "Join community" again.
3. **The maker's other devices** learn the removed accounts from the maker's next version they receive: whoever it no longer
   lists is kept out by them too. This also keeps out, until added back, someone who left on their own before a change from
   another device. A device linked after a removal does not know of it.
4. **What the maker sees.** The people in the community, by this device's contact name, or as "Someone".

## Not built, and why

- **Approval by the maker before someone joins** stays the operator's choice (ADR-0415).
- **More than one community admin.** Two admins changing the community at the same moment need the freeze and resolution the
  design gives (SPACES "Space control-state convergence"), and the frozen state names only one previous version, so a
  resolution cannot be written yet. It needs a design decision first.
- **Members in none of its groups** (needs delivery over 1:1 chats) and **communities inside communities** (the child
  community's own "yes" has no place in its state yet).

## Where did authority go?

To the maker, over their own member list only, as ADR-0415 already gives them.
