# ADR-0380 — A person's other device joins their groups

- **Status:** Accepted for engineering (additive wire, no frozen object changed; one new validity rule, used only where every member's app has said that it accepts it).
- **Date:** 2026-12-24
- **Decided by:** the operator chose option A of ADR-0378 section 5: the device already in a group adds the member's other device, without approval by default, and a group that asks for an administrator's approval still waits for it. How it is done is the agent's, within that choice.
- **Class:** `new_capability` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)). One new object (type 74), one new operation in the lane between an account's own devices, and a second way for the existing `device.add` and `device.remove_revoked` to be valid.
- **Amends:** ADR-0207 (who may add or remove a member's device) and ADR-0378 (section 5).
- **Builds on:** ADR-0128, ADR-0173, ADR-0189, ADR-0229, ADR-0367, ADR-0372, ADR-0378, ADR-0379 (P-09, ease of use without giving up security).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `crypto_1to1`, `identity_control_recovery` and `metadata_privacy`; the summaries of `discovery_first_contact`, `relay_reachability`, `time_ordering_events` and `ux_accessibility_personalization`; ADR-0207, 0367, 0372, 0378 and 0379.

## Context

A group appeared only on the device that made or joined it. The design already says that a member's new authorized device joins without approval by default ([`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md), "New device for an existing group member"). The Core accepted `device.add` only for a device that came back through a recovery.

Every member's device decides by itself whether a group change is valid. If some accept a change and others refuse it, the group splits. So the new rule may be used only when every app in the group knows it.

## Decision

### 1. How a group learns that every app accepts the rule

A device says which rules its app accepts in a small object, `GroupRuleSupport` (type 74): the group, the rule numbers (1 is this decision) and whether it wants the same from the receiver. It travels only as an ordinary encrypted message inside the group. MLS authenticates the device that sends it, so nobody can forge or change a statement. Somebody who controls delivery can delay one, and nothing more. An app from before this decision drops it.

- **Silence means no.** A device makes the change only when *every* other device in the group has said that it accepts rule 1. A device its account already took out does not count.
- Only a device with something to do asks: one whose account has another device, or an administrator's device that was asked to add one. It asks those it has not heard from, again after one minute, then after twice as long each time, up to six hours.
- A device answers only the one that asked, at most once a minute, and only if the account state it holds proves that device.
- What was heard is kept for the devices now in the group. Whoever joins later is asked too.

A group with one older app in it stays as it is, and in one piece. When that app is updated the rest follows by itself.

### 2. The rule

In addition to ADR-0207, these are valid:

| Change | Made by | Where |
|---|---|---|
| `device.add`, authorization kind 4 (account evidence) | another device of the same member | `new_device_policy` automatic |
| `device.add`, authorization kind 1 (capability) | a device of someone who may invite and let people in | `new_device_policy` admin_approval |
| `device.remove_revoked`, authorization kind 4 | another device of the same member | always |

The committer need not be the group's coordinator. The change names a signed state of the member's account by generation and hash. It is valid when that state is one the receiver has verified, either its newest or an earlier one on the way to it, and:

- for an add, the state lists the device as active, the account is not in a safety freeze, and the device is not in the group;
- for a removal, the state lists the device as revoked or quarantined, and the device is in the group.

ADR-0207 asked for exactly the newest state. That would split a group whenever an account moves on while a change travels. A receiver that already knows that the added device was taken out since accepts the add as everybody does, and the device is then removed. The device that makes the change always uses the newest state it holds, and drops its change if a newer one arrives first.

A receiver keeps the latest 16 states of each contact's account that it checked itself, also those from before a recovery it accepted. They only answer which earlier state a change names, and only if the newest state it holds names them, step by step, as its past. They are never shown to anyone as a proof, so no group carries a proof that crosses a recovery (ADR-0229).

Blocking a contact changes nothing about which changes are valid. A member's device checks every group change against the state it holds of a blocked person's account as well. Otherwise it would refuse what everybody else accepts and stay behind.

The change carries the account's newest signed state. A receiver that still cannot check the named state holds the change and asks for it. It never guesses. A change or Welcome that names a device of the receiver's own account that it has not heard of yet waits the same way.

### 3. The handover between the two devices

The device in the group invites the other one, and that one answers by itself. Both use the objects of ADR-0189 and ADR-0372 (invitation, signed offer, answer with KeyPackage and signed consent), with the account as both inviter and invitee. They travel in the lane of ADR-0378 as its operation 5. The Welcome comes as for anyone else.

- This covers groups made or joined before the link and after it.
- An unanswered invitation is repeated on the times of section 1.
- With three or more devices, those in the group take turns by device id, ten minutes apart, so that they do not all add the same device.
- A device takes a group only from an active device of its own account, and never a group it is already in.

**D153 is replaced for this case only.** A group invitation or answer that another device merely copied from a chat with a contact is still ignored.

### 4. Groups that ask for approval

The member's device sends the offer and the answer to one administrator's device at a time, exactly as for a member's invitation (ADR-0372). The administrator sees that a member wants to use the group on another device, and says yes or no. The administrator's device checks every signature itself and makes the change. An administrator's own other device needs no second person. An administrator's app from before this decision does nothing with the request.

### 5. A device that was taken out

- It is never invited, and an invitation or answer still open ends.
- If it is in a group, another device of the same account removes it at once when every app accepts the rule. The coordinator's device does so under ADR-0207 in any case: at once for its own account, and after one minute for others. ADR-0128 rule 2 asks for this removal; until now it happened only as part of a rejoin.
- The old device of an account that came back through a recovery still goes with the review of ADR-0207.

### 6. What a person sees

Nothing, when it works: the group is there on the other device. While it is not, the group's page says why in plain words: whose app is too old or has not been opened, that an administrator has to approve it, that the group has a service in it, or that the other device has not answered.

## Default chosen, and the operator's option

A group with a device that never answers keeps waiting. The alternative is to go on without devices that have been silent for a long time. That would reach more groups. A person who comes back with an old app would then be cut off from the group and have to be invited again. **The safe default is to wait.** The page names who it waits for, so people can ask them to update, or remove somebody who left for good.

## Limits

- A changed app could make the change without waiting for everybody. Only members with older apps are affected: they stay behind, as with any change they cannot read.
- An app that goes back to an older version after its statement is such a member too.
- Someone who cannot verify the asking person's account does not answer, so the group waits. A block does the same: a blocked person's question gets no answer. A change that person made is still checked and followed (section 2).
- New messages only: what was said in the group before the device joined does not come with it ([`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md), history policy).
- If the only device of a member in a group is taken out before it could add another, that member has to be removed and invited again.
- Devices linked by an old version that share no chat have no lane (ADR-0378, "Limits").
- A group with a service or bridge in it cannot take new devices yet (ADR-0309).

## Privacy

Members already see each other's devices in the group's encryption. A statement tells them one thing more: that an app is new enough. A Beacon sees a few more messages of the usual size.

## Tests

`crates/om-core/tests/groups_carriage_2b/own_devices.rs`: groups joined before and after linking; several groups; approval, refusal, and an administrator's own device; one member with an older app who then updates; a device taken out before, during and after its add; two devices linked in quick succession; other changes at the same time; an account that moved on after a recovery; a member who blocked the person who made the change.
