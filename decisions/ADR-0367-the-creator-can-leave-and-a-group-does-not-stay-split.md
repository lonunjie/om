# ADR-0367 — The creator can leave, and a group does not stay split

- **Status:** Accepted for engineering (delegated product completion; additive).
- **Date:** 2026-12-23
- **Decided by:** the agent, within the job scope set by the operator; the judgment calls are named as such, with the alternatives.
- **Builds on:** ADR-0121, ADR-0122, ADR-0128, ADR-0163, ADR-0173, ADR-0176, ADR-0189, ADR-0331, ADR-0366.
- **Design sources read:** the documents of the domains `client_endpoint_distribution`, `crypto_1to1`, `discovery_first_contact`, `identity_control_recovery`, `metadata_privacy`, `relay_reachability`, `time_ordering_events` and `ux_accessibility_personalization`, [`GROUP_COMMIT_AND_STATE_CONVERGENCE.md`](../docs/architecture/groups/GROUP_COMMIT_AND_STATE_CONVERGENCE.md), and [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md).

## Context

ADR-0366 left two gaps open. The creator of a group is its only governance principal, and the state rules refuse a group without one, so the creator could not leave: the request was refused by everyone and the group stayed closed on the creator's device. And two changes made from one state split a group for good.

## Decision

### 1. The creator hands over, then leaves

1. **Two steps, both existing operations.** The person first chooses who takes over. Core gives that member the `Admin` role (`control.role.assign`) and adds them to governance (`control.governance.set`, now built), with their devices first in the coordinator succession. Then the creator leaves as anyone does. Governance is never empty and no frozen object changes.
2. **Stopping halfway is safe.** After the first step both people are in charge and the group works as before. Leaving is simply asked again.
3. **`governance.set` as Core applies it:** only a member who sits in governance may make it (the capability is protected, so the role alone is not enough); every principal is a member and a person; one approval stays enough, because no build collects a second (`quorum_not_supported`); a change after which nobody could hand out the whole `Admin` role is refused `last_admin`; a `reducing` claim that adds authority is refused, as ADR-0176 asks of the receiver. Every member is told who is now in charge.
4. **Core refuses a leave it knows everyone will refuse**, before anything is sent, so it no longer closes the group on the device that asked.
5. **Alone in a group, leaving ends it** on that device: there is nobody to tell.
6. **On screen,** Leave group first says "Choose who takes over" when Core reports that this person is the only one in charge, says what the person chosen will be able to do, and then asks the usual leave question. Nothing is chosen for them.

**Alternatives not taken:** an empty governance set (the wire object is 1 to 64 principals, and the state rules need one); choosing the successor for the person (it hands over authority nobody asked to give).

**Contradiction in the design, open:** SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION ("Orphaned governance") says self-leave continues when governance would be orphaned. ADR-0176 section 3, rules 11 and 12, make such a state invalid. This record follows the frozen rules.

## Consequences

- **A client that predates this change refuses `governance.set`** (`unsupported_operation`) and does not advance past it. It reads later changes as belonging to a state it does not know, so in that group it stops following until it is updated and added again. Only a handover causes this.
- The creator's devices stay last in the coordinator succession after they leave. They are not members, so nothing is asked of them.
