# ADR-0367 — The creator can leave, and a group does not stay split

- **Status:** Accepted for engineering (delegated product completion; additive).
- **Date:** 2026-12-23
- **Decided by:** the agent, within the job scope set by the operator; the judgment calls are named as such, with the alternatives.
- **Amends:** ADR-0173 rule 3, and its summary in GROUP_COMMIT_AND_STATE_CONVERGENCE section 3.2.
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

### 2. Which of two changes counts

The order of ADR-0173 rule 1 is unchanged. Two of its inputs are now worked out by the receiver instead of believed.

1. **Direct is derived.** A Commit labelled coordinator-sequenced counts as sequenced only if its committer is the first device of the parent state's coordinator succession. Otherwise it sorts as a direct one. It is not refused: released clients label every Commit as sequenced. Without this, a member could mark a reduction as sequenced and outrank their own removal. Migration Commits keep their rank, and key updates sort as direct, as before.
2. **A reduction by anyone but the coordinator is now labelled direct** (binding kind 2). Released clients accept that kind. Ordinary changes keep their label, with the open item on sequencing below.
3. **A false claim to reduce is refused** for the five operations where the flag is only a claim (`role.define`, `role.assign`, `admission.set`, `security_policy.set`, `governance.set`), as ADR-0176 asks of the receiver: only a change that adds nothing counts. A reduction that does not claim to be one is accepted.

Two released clients, or a released one and a new one, can still order a race differently. That is no worse than before, when every race split the group.

### 3. Noticing a losing branch

1. **What is kept.** For each group, a device keeps the last parents it moved on from: the state, the devices as they were, and the rank of the Commit it merged. There are never more than the group's `past_epoch_window` (default 2, at most 8), and with them the hashes of its last 64 Commits. No old epoch secret is kept.
2. **How a late Commit is judged.** Its parent is looked up among those. Its binding and intent must be signed by devices that were in the group at that parent and are still authorized now, and the state it claims must be what the intent produces there. If it then sorts before the Commit merged there, the device is on a losing branch. If it sorts after, it is ignored without an error. Arrival order, relay order and clocks play no part.
3. **A Commit that is signed correctly but that the MLS engine cannot read** is treated the same way. Refusing it would leave the device behind for good if others could read it.
4. **A removal that may turn out to have lost** (ADR-0173 rule 5): the removed device keeps this record after it closes the group, unless its person asked to leave.
5. **A Commit older than the window is not judged.** The device stays where it is until somebody adds it again.

### 4. A device on a losing branch keeps working (amends ADR-0173 rule 3)

ADR-0173 rule 3 says such a device sends nothing. Checked against the model, that rule can leave a group in which nobody may act: the author of the winning Commit vanishes, everyone else saw the Commit, and all of them wait. The rule is therefore changed. The device **asks to be added again and keeps using its present branch, sending included**, until that has happened. If nobody answers, it carries on. A device that waits does not answer others. One that has given up may.

**Alternatives not taken:** stopping, as first written (the deadlock above); keeping old epoch secrets to follow the other branch (it weakens forward secrecy for every group to repair a rare race).

**Evidence.** [`GroupConverge.tla`](../verification/tla/GroupConverge.tla) models this beside [`GroupCommit.tla`](../verification/tla/GroupCommit.tla), which is unchanged. It has three devices. In the runs that pass, honest devices end on one branch while a device on the winning branch is there to answer; if there is none, the rest still agree with each other; a removed device never regains the group through a recovery; and nobody outranks their own removal by the coordinator. Five mutations, among them the old "stop" rule, each fail as expected.

**Bounds of that evidence.** Three devices, at most three changes beyond the modelled removals (two where a device misbehaves), and one lost Welcome. Two larger runs, with an equivocating coordinator beside another member's removal and with three changes and a vanishing coordinator, were stopped unfinished with no violation found, and are not counted.

**What remains.** Devices can stay on different branches for as long as no device on the winning branch answers. Each person then sees a group that works, but messages from people on the other branch do not arrive. A device whose split lies further back than the window is not brought back by itself (config `GroupConverge_risk_window` shows it). A person who may remove others can still remove everyone who works and then vanish; that needs no race.

## Consequences

- **Build status:** sections 1 to 3 are built. Section 4 is not yet: a device notices that it is on a losing branch and keeps working, but does not ask to be added again.
- **A client that predates this change refuses `governance.set`** (`unsupported_operation`) and does not advance past it. It reads later changes as belonging to a state it does not know, so in that group it stops following until it is updated and added again. Only a handover causes this.
- The creator's devices stay last in the coordinator succession after they leave. They are not members, so nothing is asked of them.
