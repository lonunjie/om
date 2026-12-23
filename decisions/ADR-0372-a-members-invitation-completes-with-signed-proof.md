# ADR-0372 — A member's invitation completes with signed proof

- **Status:** Accepted for engineering (delegated product completion; additive wire, no frozen object changed).
- **Date:** 2026-12-23
- **Decided by:** the agent, within the job scope set by the operator, who ruled "signed evidence, additive, never an unsigned claim"; the judgment calls are named as such.
- **Builds on:** ADR-0122, ADR-0128, ADR-0155, ADR-0176, ADR-0189, ADR-0229, ADR-0367, ADR-0369.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy`, `discovery_first_contact`, `relay_reachability`, `time_ordering_events` and `provider_deployment_supply_chain` (the last four after the code was written and before it was committed; they changed nothing); and [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md).

## Context

By default everyone in a group may add people (`room.invite`), but only a holder of `room.manage_admission`, an admin, may commit the Add. A member's invitation was sent, accepted, and then nothing completed it.

The frozen `admit_request` frame (kind 5) cannot carry this. It holds an invitation id, the releases and the invited person's account head. It does not say who invited them, nothing in it is signed by the inviter, nothing the invited person signs names the invitation, and a kind 5 frame with more keys is refused by every decoder. The frozen signed intent (type 29, `control.member.admit`) signed by the inviter was considered and rejected: it names the ConversationID in clear, which an invitation must not (ADR-0189 section 1.1); it is bound to one parent state, which goes out of date while the invitation waits; and it would be an authority object signed by someone without that authority.

## Decision

### 1. Two signed objects

| Object | Signed by | Says |
|---|---|---|
| `GroupInviteOffer` (type 71) | the inviter's device | invitation id, a commitment to the group, the inviter's account, the invited account |
| `GroupInviteConsent` (type 72) | the invited person's accepting device | the hash of that offer, their account, the hashes of exactly the KeyPackages they release, when they said yes |

The commitment is `DS-HASH("OM-GROUP-INVITE-TARGET-HASH-v1", OM-CBOR([invite_id, conversation_id]))`. ConversationIDs are random 256-bit values, so the invited person learns nothing from it before they join, and can check afterwards that they were put into the group the inviter named. Neither object is authority for anything: they are evidence.

The offer travels in the invitation (event kind 15) and the consent in the answer (kind 16), each in a **non-critical** extension (`om.group.invite-offer.v1`, `om.group.invite-consent.v1`). An inviter who may let people in themself sends no offer: nothing more is signed than is needed, and an admin's invitation is byte for byte what it was.

### 2. The member asks an admin's device

The inviter's device sends a new frame, `member_invite` (kind 14): offer, consent, the releases, and the proof of the invited person's account (ADR-0229). It asks **one device at a time**, of the accounts that hold `room.manage_admission`: the group's coordinator succession first, then the others by DeviceID. The waits are those of ADR-0367: 1, 2, 5, 15 and 60 minutes, then about once a day. It ends when the person is in the group, or 14 days after they said yes. A released KeyPackage older than 7 days is replaced: the same invitation is sent again and the person's device answers by itself. That consent still carries the time of the person's own yes, so a repetition never makes a yes younger.

### 3. What the admin's device checks

All of it, before anything changes:

1. The offer is signed by a device of this group's roster that its account still authorizes, for its own account, and the commitment opens to this group.
2. The inviter is a member now and holds `room.invite` now.
3. The invited person's account proof verifies, and every released credential and route belongs to it.
4. The consent is signed by one of those devices, answers this offer, and covers every released KeyPackage.
5. The yes is not older than 14 days nor dated more than 5 minutes ahead, and this device has not seen the person removed since.
6. This device can prove every present member to the newcomer; if a contact's proof is missing it asks that contact first.

Then it commits the Add **as itself**: an ordinary `control.member.admit` signed by the admin's own device, under the admin's own capability and rights ceiling. Where `join_rule` is 2 it first waits for that admin's yes; the request is listed with who invited. A no is kept on that admin's devices alone: the member is not told, and another admin may still say yes. At most 32 requests of one member wait on one device (a judgment call).

### 4. Who the invited person accepts a Welcome from

From the inviter, as before. From another account only if all of this holds: they accepted this invitation and it carried an offer; the state in the Welcome is of the group the offer committed to (also checked when the inviter signs it); that state holds the inviter as a member; and it holds the signer as a member with `room.manage_admission`. A Welcome from an admin after the inviter left is refused: the admin refuses first, so no proof of who removed them is needed.

### 5. How it ends

| Case | What happens |
|---|---|
| No admin online | The inviter sees "Waiting for an admin". After 14 days it is over and the person can be invited again. |
| Two admins answer | The second sees the person in the group and does nothing. If both committed at once, ADR-0367 decides; the losing admin's device forgets the request. |
| The Add was on a losing branch | An inviter whose device sees that repeats the same invitation for a fresh KeyPackage and asks again. An Add that did not count is not a removal. |
| The inviter is removed, or loses `room.invite` | Every admin's device refuses. |
| The request arrives twice, or is replayed | Once is enough; after a removal it is refused. |
| The inviter became an admin meanwhile | Their device adds the person itself. |

## What each party can do

- **The inviter alone** cannot add anyone. They can ask, and can name only a person who then says yes themself.
- **An admin alone** has neither the person's KeyPackages nor their yes, and cannot add them.
- **An inviter and an admin together** can do what an admin who invites directly can do, and no more: put the person into the one group of the offer, with the devices that released a KeyPackage, within 14 days. They can lie about what cannot be proven: the group's name in the invitation is only the inviter's word, and an admin can show a newcomer a made-up copy of the group's state, as any admin who invites can today.
- **A copied offer** proves to whoever knows the group's ConversationID that this inviter asked this person into it; to anyone else, that they were asked into some group. It cannot be used for another person, group or invitation. **A copied consent** shows that a device of this account said yes to one offer. Both signatures are transferable evidence, as every signature in a group is. Copied together with the releases, by a member, they let that member ask an admin as the inviter could; the outcome is the one the inviter and the person both signed.
- **A withheld offer** (removed or not verifying) makes the invitation one that only an admin's direct invitation can complete. **A withheld consent** means nobody is added; the inviter's page says an admin has to invite them. An admin who withholds a request delays it until the next admin is asked. Nobody can turn silence into a yes.
- **An admin who holds both** still commits as themself. The Commit names the admin, is checked by every member like any Add, and shows the admin as the one who added the person.
- **A clock** only refuses. No time admits anybody.

A removal is known only to devices that saw it. An admin's device that joined later, or that no longer keeps it among its last 64 membership changes, could act on a replayed yes younger than 14 days. The member replaying it needs `room.invite`, with which they can ask the person again anyway.

## Older clients

- **Invited person older:** the extension is ignored, and the answer has no consent. Nothing is added; the inviter is told an admin has to invite them.
- **Admin older:** it drops a frame kind it does not know, and the next admin's device is asked.
- **Inviter older:** as before this ADR: the invitation stays accepted and nothing completes it.
- **Other members older:** they see an ordinary Add. Nothing in the group's state is new.

## Metadata

No server learns anything new: offer and consent are inside the one-to-one conversation, and kind 14 is sealed to one device like any group frame. An admin's device learns that this member invited this person and when they said yes. A device keeps, for each member it is no contact of, the signed account proof it was shown, so that it can show it to a newcomer.

## Alternatives not taken

- An unsigned note "invited by": the ruling forbids it, and an admin could not tell it from an invention.
- A new operation `admit_on_behalf`: older clients would stop following the group, and the admin holds the authority already.
- Giving members `room.manage_admission`: it is authority they do not have today.

## Consequences and what is not covered

- Asking uses the members' devices; nothing happens while no admin's device is online.
- Not covered: the person's KeyPackage was used on a losing branch and the inviter's device asked a second admin before it learned of that. The person can then be listed without being able to read; removing and inviting them again repairs it.
- A device that is not a control device needs the account head its control device gave it (ADR-0189); without one an admin's device cannot welcome anybody, and the next one is asked.
- No model was made: the ordering is that of ADR-0367, and an Add here is an ordinary Commit.
- Evidence: [`group-transport-vectors.json.gz`](../verification/vectors/group-transport-vectors.json.gz) (types 71 and 72, frame kind 14, both extensions, replayed by two independent codecs and the product codec) and `crates/om-core/tests/groups_carriage_2b/member_invite.rs` on both engines.
