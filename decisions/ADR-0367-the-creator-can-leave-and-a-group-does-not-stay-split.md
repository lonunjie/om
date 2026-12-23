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

1. **What is kept.** For each group, a device keeps the last parents it moved on from: the state, the devices as they were, and the rank of the Commit it merged. There are never more than the group's `past_epoch_window` (default 2, at most 8), and with them the hashes of its last 64 Commits and the changes it made itself. No old epoch secret is kept.
2. **How a late Commit is judged.** Its parent is looked up among those. Its binding and intent must be signed by devices that were in the group at that parent and are still authorized now, and the state it claims must be what the intent produces there. If it then sorts before the Commit merged there, the device is on a losing branch. If it sorts after, it is ignored without an error. Arrival order, relay order and clocks play no part.
3. **A Commit that is signed correctly but that the MLS engine cannot read** is treated the same way. Refusing it would leave the device behind for good if others could read it.
4. **A removal that may turn out to have lost** (ADR-0173 rule 5): the removed device keeps this record after it closes the group, unless its person asked to leave.
5. **A Commit older than the window is not judged.** The device stays where it is until somebody adds it again.

### 4. A device on a losing branch keeps working (amends ADR-0173 rule 3)

ADR-0173 rule 3 says such a device sends nothing. Checked against the model, that rule can leave a group in which nobody may act: the author of the winning Commit vanishes, everyone else saw the Commit, and all of them wait. The rule is therefore changed. The device **asks to be added again and keeps using its present branch, sending included**, until that has happened. If nobody answers, it carries on. Section 5, rule 6, has the one exception. A device that waits does not answer others. One that has given up may.

**Alternatives not taken:** stopping, as first written (the deadlock above); keeping old epoch secrets to follow the other branch (it weakens forward secrecy for every group to repair a rare race).

**Evidence.** [`GroupConverge.tla`](../verification/tla/GroupConverge.tla) models this beside [`GroupCommit.tla`](../verification/tla/GroupCommit.tla), which is unchanged. It has three devices. In the runs that pass, honest devices end on one branch while a device on the winning branch is there to answer; if there is none, the rest still agree with each other; a removed device never regains the group through a recovery; and nobody outranks their own removal by the coordinator. Five mutations, among them the old "stop" rule, each fail as expected.

**Bounds of that evidence.** Three devices, at most three changes beyond the modelled removals (two where a device misbehaves), and one lost Welcome. Two larger runs, with an equivocating coordinator beside another member's removal and with three changes and a vanishing coordinator, were stopped unfinished with no violation found, and are not counted.

**What remains.** Devices can stay on different branches for as long as no device on the winning branch answers. Each person then sees a group that works, but messages from people on the other branch do not arrive. A device whose split lies further back than the window is not brought back by itself (config `GroupConverge_risk_window` shows it). A person who may remove others can still remove everyone who works and then vanish; that needs no race.

### 5. How a device is added again

Two frame kinds are added, in the way ADR-0331 added its own. No existing frame, struct, label or rule changes meaning, and a released client drops an unknown kind without harm.

1. **The request** (`readd_request`, kind 12) is a `GroupReaddRequest` (object type 70) signed by the device: the conversation, a random 16-byte request id, the epoch of the shared parent, the hash of the Commit it wants to be on, a fresh KeyPackage and its current route. It carries no credential and no account head: everyone in the group already holds both. It goes to one device at a time: first the one that made the wanted Commit, then those of people who are in governance or hold everything the `Admin` role grants (rule 4 believes them whatever has changed since), then the coordinator succession, then the rest.
2. **Who answers.** Only a device that merged that Commit, does not wait itself, has no change of its own under way, and holds the requester **in its own roster**, still authorized. Nobody else can be added this way, so a removed person cannot use it. Anything else is dropped without an answer, and the requester tries the next device.
3. **The answer** is a recovery Commit (`recovery`, kind 13: the frozen kind 3 binding, the MLS Commit and the request) to every device, and a Welcome to the requester. The Commit takes out exactly the old leaf of that device and adds exactly the KeyPackage in the signed request. Every receiver checks that. The group's state does not change.
4. **The Welcome is the existing `welcome` frame, on the group's own route, with the request id in `invite_id`.** This breaks no rule for that field: an invitation's Welcome only ever arrives on the invitation's own route. The device accepts it only for a request of its own that is still open, only if the state is the wanted Commit's result or a later version, only if a device of a person who is in the group there signed it, and only if this person is in it as the same member. Until all of that holds, nothing changes and the old branch stays in use. Then the old branch is dropped, its secrets with it. **A later version is believed only as far as its signer could have made it alone** at the wanted Commit's result, the last state this device can prove. Someone in governance there, or with everything the `Admin` role grants there, is believed. Anyone else may only have added people, if they could admit there and with roles they could give; everything else, from the name to the roles, must be as it was, and nobody may be missing. An answer that goes further is refused (`welcome_state_unproven`), the present branch stays in use, and another device is asked at once. The one refused is not asked again until all the others were.
   A bigger Welcome than one frame holds goes through a BlobStore, as an invitation's does (ADR-0317, ADR-0336). A recovery Commit that does not fit in one frame goes the same way: `frame-body-large.inner_kind` gains 13 (additive: no released client knows kind 13), with the same limits, the same single-use key and, after opening, the same checks as the inline frame.
5. **After that** the device sends again what it wrote since the branches parted, and the others send it what they wrote. These are the same events, so nobody sees one twice. A deleted or disappeared message is not sent again, nor one this person may no longer send. A minute later it asks again for the changes it had made: a removal if that person is still there, anything else if it is still allowed and still changes something. A change that cannot be made any more is dropped, and the person is told in one line in the group. The minute lets the others' messages arrive first: a device opens only messages of its current epoch.
6. **A winning Commit that takes this person out** is the exception to section 4: the device closes the group at once. Nobody on that branch would answer it, and staying would keep it in a group that removed it. If that Commit loses in its turn, the device asks to be added again like any other.
7. **A removal that was only on a losing branch is no removal.** The person removed there still has the record of section 3, asks, and is back. If the admin on the losing side still wants the removal, it is made again on the branch that counts.
8. **A person added on the losing branch** gets the same invitation again (the same `invite_id`, ADR-0189 section 2). Their yes still stands, so their Core answers with a new KeyPackage without asking them. It does so only while their join is recent enough to be able to lose (`past_epoch_window` Commits).

**Timings, chosen here:** requests after 0, 1, 3, 8, 23 and 83 minutes. Then the device no longer counts as waiting, asks about once a day, and stops after 14 days.

**Bounds:** four wanted Commits per group; the last 100 own events, or 64 KiB of them, and none older than the oldest parent kept; three re-additions of one device per hour; an outbox kept half free while sending again.

### 6. What a hostile member can do

- **Knock devices off, one race at a time.** A member who may commit can publish a valid Commit at an old parent that sorts first, and so pull devices over to it. The order of ADR-0173 is not weakened to hide this. It is bounded by the window, by what that member may do anyway, and by nobody answering for a branch nobody is on: the others then stay where they are.
- **Flood.** Many such Commits cost at most four entries. An entry whose branch did not answer gives way first, so a flood delays a repair and does not grow storage. The requests it causes follow the timings above.
- **Withhold.** A member who sends a Commit to some devices only makes the rest fall behind, as before; those now ask to come back.
- **Answer with a made-up state.** Refused by rule 5.4. An ordinary member who is asked can still answer with the true state and keep the recovery Commit from the others. The device then shares a side branch with that member until another Commit it receives shows it a better one, which is not certain. Asking admins first makes this rare; it is not prevented.
- **Believed on their rank.** Someone with every `Admin` right is believed about a later state, governance included, which they could not have changed alone; a false one leaves the returning device on a branch only they share.
- **Replay a request.** It is answered once.
- **An inviter** can use rule 5.8 to put a person who has just joined on a branch of the inviter's own. That is no more than the invitation itself allowed.

### 7. Who sequences ordinary changes: still open

GROUP_COMMIT_AND_STATE_CONVERGENCE sections 3.1 and 3.2 (rule 1) and ADR-0189 section 2 give changes that remove nothing to one coordinator. Today any member who is allowed to make such a change commits it directly. **That departs from those rules** and is not changed here. It is acceptable for now because a race it causes is noticed, ordered in the same way by everyone, and repaired by section 5; the change that lost is asked for again. The cost is a repair where a coordinator would have had none. Sending such changes to the coordinator needs a route that does not exist yet.

**Alternatives not taken for sections 5 to 7:** rolling back to the saved parent (MLS cannot, without keeping old secrets); an MLS external commit (a device could then add itself, with nobody checking the roster); a fresh invitation for everyone on the losing side (it asks people again for something they already agreed to); carrying the signed intents between the two states in the Welcome (it would let an ordinary member vouch for an admin's later change, but needs a new field and a proof for changes whose authors have left); a new frame for the Welcome (it would carry the same fields).

## Consequences

- **Not covered.** The model of section 4 does not include the exception of rule 5.6, more than three devices, or messages; those are covered by tests of the built code only. A device added on the losing branch by a returning member's own request (ADR-0284) is invited again if that request is still current; otherwise its owner asks again. A person who left on a losing branch stays listed for the others until an admin removes them.
- **When only ordinary members of the winning branch are left,** they can bring a device back as long as nothing but their own admissions changed since the Commit it wants. After any other change it waits, working on its present branch, until an admin's device answers.
- **Very large groups.** A recovery Commit carries one encrypted secret for each member device that has not refreshed its leaf since it was added. By estimate, about 85 bytes each in the classical profile, which fits one frame at 512 devices, and about 1,200 bytes each in the post-quantum profile, which passes one frame at about 100 such devices. Leaf refreshes (ADR-0331) make this smaller. Neither was measured. Above one frame it travels through a BlobStore (section 5, rule 4).
- **A group with a service or bridge in it:** a device cannot come back through a Welcome there, for the same reason nobody can join one (ADR-0309, interim rule). It keeps its present branch.
- **A message can still be missed** if it arrives at a device that has just moved to the next epoch. This is older than this change and is not limited to a repair. One case is fixed here: a message still queued when its author changed the group was sent ahead of that change, and nobody could open it.
- **A client that predates this change refuses `governance.set`** (`unsupported_operation`) and does not advance past it. It reads later changes as belonging to a state it does not know, so in that group it stops following until it is updated and added again. Only a handover causes this.
- The creator's devices stay last in the coordinator succession after they leave. They are not members, so nothing is asked of them.
