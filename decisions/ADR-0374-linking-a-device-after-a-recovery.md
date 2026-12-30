# ADR-0374 — Linking a device after a recovery

- **Status:** Accepted for engineering for sections 1 to 3 (they apply ADR-0190; one additive field, no frozen object changed). Section 4 was an open question; [ADR-0450](ADR-0450-linking-an-empty-device-after-a-recovery-with-the-code-alone.md) decided option B (operator, 2026-12-30), and sections 2 to 4 read with it.
- **Date:** 2026-12-24
- **Decided by:** the agent, within the job scope set by the operator: decide by the design, and never weaken what a device checks for a recovery it did not see.
- **Class:** `additive_noncritical_extension` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)). One optional field in the device-link approval.
- **Builds on:** ADR-0190, ADR-0192, ADR-0195, ADR-0202, ADR-0203, ADR-0207, ADR-0225, ADR-0229, ADR-0302, ADR-0372.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`, except that for the constitution [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md) was read and [`PRIVACY_GOVERNANCE_AUTHORITY.md`](../docs/constitution/PRIVACY_GOVERNANCE_AUTHORITY.md) was not; the summaries of the neighbouring areas; ADR-0190, 0192, 0195, 0202, 0203, 0207, 0225, 0229, 0238, 0302 and 0372. Not read: ADR-0230, 0242, 0243 and 0249.

## Context

After a recovery, adding a device failed. The approving device committed the new device to the account, and the new device then ended in "failed" with no account state. A Core test reproduced it for both kinds of recovery. The cause is one check: the new device verified the account's chain without any recovery evidence, so it refused every chain with a recovery in it. The approval carried no evidence.

The two kinds differ in what a device that was not there can check (ADR-0190 section 8):

- **A controller that was still there signed the recovery too.** The link is complete with its evidence. No waiting time is needed.
- **The safety code alone.** Every verifier must have watched the request for the full delay itself. Another device that says it waited proves nothing.

## Decision

### 1. The approval carries the evidence

ADR-0190 section 3.2 already names the device-link transfer as a carrier of the recovery dossier. The approval message gains optional key 14: the same list as in a first contact (for each recovery link the child's hash, the policy, the next policy and the request; at most 4 links). It never carries a waiting time. It is left out when the chain has no recovery, so an ordinary approval is unchanged.

Both forms of the approval carry it (inline and ADR-0195). It is sealed like the rest of the approval (ADR-0302). The approval binding does not cover it, and need not: every entry is checked against the signed chain.

### 2. The new device checks it and credits no time

It verifies the chain with the evidence and a waiting time of zero. A recovery that a controller also signed verifies. A recovery by the code alone does not. Missing, altered, repeated or unrelated evidence refuses the whole approval, and nothing is adopted. A device that joins keeps the evidence, so it can check its own chain again and pass the evidence on.

### 3. The approving device runs the same check first

It runs the new device's check when a link is asked for and again before it approves. If the new device would refuse, the answer is a plain refusal (`unsupported`), no link is shown, and the account does not change. The person reads that the account came back with the safety code alone and that OM cannot add another device to it yet.

This also refuses a chain that no longer starts at the account's first state (ADR-0203), which a new device cannot check either.

A new device on an older build ignores key 14 and still fails after the approval. Updating it before linking avoids this.

### 4. Open: a recovery with the code alone

Adding a device stays refused for such an account, and replacing the safety code does not change that, because the recovery stays in the chain. This is the usual case for a person who lost every device, so it needs a ruling.

| Option | What it means | Cost |
|---|---|---|
| A. The new device waits | It gets the evidence, watches the request for the full delay itself, and only then is it approved | Fully within the audited text. About three days (seven in the stricter profiles) for each added device, and a new pending state in linking |
| B. Treat it as a first contact | ADR-0190 ruling 1 lets a new contact credit the delay, because there is no earlier trust to protect. A new empty device is in the same position, and its owner compares the code on both screens | Immediate. Extends a waiver to the owner's own devices, which no text does today |
| C. Leave it refused | The state after this change | One device only, for good, after losing every device |

**Recommendation: B, after a ruling and a security review.** The new device holds nothing that a false recovery could take: no account, no contacts, no earlier head. Someone who can approve it already controls the account on the approving device. Contacts keep their own waiting rule and would not rely on the new device. The audited text says that every verifier that did not watch the request treats it as pending ([`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md), [`ACCOUNT_CONTINUITY_AND_CONTROL.md`](../docs/architecture/identity/ACCOUNT_CONTINUITY_AND_CONTROL.md)), and ADR-0203 section 3 asks for the recipient's own check. So B changes a security rule and is not an engineering choice. It must never apply to a device that already holds a state of the account.

## The second controller's status (ADR-0225)

ADR-0225 warned that a second controller could report a used safety code as "ready" once linking works. It does not, and since the amendment below there is no second controller before the code is replaced. The devices from before the recovery may still know the code, so the recovered device does not pass the recovery kit on until the code is replaced. Until then the second controller has no kit and reports recovery as off. After the replacement it gets the new kit. Tests cover both.

## Groups after a recovery (known limit)

A group carries no proof that crosses a recovery: ADR-0229 section 2 rules that out, and the account-head field has no place for the evidence. So this is a limit and not a fault to repair here. Core tests show what happens, also when a controller signed the recovery:

- **Someone who never met the recovered person** holds the change that adds them, stays at the earlier state of the group, and sees that a group update waits for more information. The wait ends when the two become contacts. If they do not in time, the update is dropped.
- **A newcomer** to a group with a recovered member they never met waits in the same way.
- **People who are contacts** of the recovered person are not affected, and the way back into a group (ADR-0207) is unchanged.

The device that adds a person cannot know who has met whom, so it does not refuse. A refusal would also close the way back of ADR-0207.

One case is refused earlier now. A device kept its old proof of a contact after that contact's recovery and treated it as good, although every receiver ignores it. It could let a newcomer in who then could not open the group. A proof that ends before the state the device holds for that contact no longer counts: the device asks for the whole proof first (ADR-0372 section 3), and lets nobody in through a member's invitation or a group link until it has it. After a recovery that proof does not come, so those two ways in stay closed for that group on that device.

The kept proof also tells a removed device from an unknown one. For devices added and removed after a recovery it cannot, so their messages are held and not refused at once. Nothing is accepted.

A way for groups to carry the evidence of a co-signed recovery would need a change to ADR-0229 and to the account-head field.

## Amendment 2026-12-24: the code is replaced before there is a second main device

Changing the recovery policy, and so replacing the safety code, takes a majority of the main devices ([`ACCOUNT_CONTINUITY_AND_CONTROL.md`](../docs/architecture/identity/ACCOUNT_CONTINUITY_AND_CONTROL.md) section 4.1). With one main device that is this device. With two it is both, and approving this change on another device is not built. A person who made a second main device while the code still needed replacing could therefore not replace it any more, and was told to approve on another device, which offers no such thing.

**Ruling.** While recovery needs a new safety code (`needs_new_key`), Core refuses to add a main device (`policy_denied`). It refuses when the approval is asked for, so no link is shown and nothing changes, and once more before it signs, for an approval opened by an earlier build. The device view says so beforehand (`newCodeBeforeMainDevice`). The person who chooses "Make this a main device" reads that the code comes first and that nothing has changed, and gets the action that makes a new one. Adding an ordinary device and removing a main device are not affected.

This adds a refusal and gives no device any authority. The majority rule stays as it is.

**Known limits.** An account that already has two main devices and a used code must remove the second one before it can make a new code. Nothing says so yet. A device whose saved code has no record behind it (status `off`) is not refused, because it may have no place to keep a record. Approving a new code on two main devices would end both limits; it needs its own ceremony.

## Second amendment 2026-12-24: the refusal names the right reason

Section 3 gave one answer for every chain a new device would refuse. It also refuses a chain with more than four recoveries, and one that no longer starts at the account's first state. Those people read that the account came back with the safety code alone, which can be untrue.

- `unsupported` now means only that: the evidence is complete and just the waiting time is missing.
- Any other chain a new device cannot check is refused with `policy_denied`. The person reads that a new device cannot check the account's full history and that nothing was changed.

To tell the two apart, Core repeats the check with the waiting time credited. The result only chooses the words. The refusal itself comes from the check without that credit, as before.

## Where did authority go?

Nowhere new. The evidence authorizes nothing by itself, no server's word is taken, and no waiting time is accepted from another device.

## Tests

- `device_link_after_recovery.rs`: links after a co-signed recovery; refuses before a link is shown after a recovery with the code alone; a second main device is refused until the code is replaced, and then both hold the new one.
- `device_link_bad_dossier.rs`: evidence left out, altered or repeated adopts nothing; the approval refuses by itself, with the account unchanged, when the early check is skipped.
- `groups_carriage_2b.rs`: the two waiting cases above, and an admin whose proof of a member is behind asks for it first.
- `devices.test.tsx`: the person sees the plain refusal.
