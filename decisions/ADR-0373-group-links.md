# ADR-0373 — Group links

- **Status:** Accepted for engineering (delegated product completion; additive wire, no frozen object changed).
- **Date:** 2026-12-23
- **Decided by:** the agent, within the job scope set by the operator, who ruled "build the proposal of ADR-0371 section 7: the group records the link"; the judgment calls are named as such.
- **Builds on:** ADR-0126, ADR-0128 (rule 6), ADR-0176, ADR-0189, ADR-0229, ADR-0290, ADR-0308, ADR-0367, ADR-0371, ADR-0372.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy`, `discovery_first_contact`, `relay_reachability`, `time_ordering_events` and `provider_deployment_supply_chain`.

## Context

ADR-0128 rule 6 lets a group record an invite link, and the frozen wire has the operations and the state for it. How a person who holds a link reaches the group was open: no link format, no request, no rule for the key (ADR-0371 section 7).

## Decision

### 1. The group's record

The frozen operations are used as they are; no operation is added.

- **`invite_link.issue`** needs `room.invite`. The entry names its author with their present incarnation, basis 1 and no uses. Core offers it only to people who hold `room.manage_admission` as well, because only their devices can let anyone in. An end date is mandatory, at most 366 days ahead.
- **`invite_link.revoke`** is a reduction, by the issuer (authorship) or any holder of `room.manage_admission`.
- **`member.admit`** may now carry the `join_ref`. It needs `room.manage_admission` as always. It is refused if the link is not in the parent state or its uses are spent; otherwise it adds one use.
- **A link leaves the state** when its issuer no longer holds `room.invite`, for whatever reason, and never comes back by itself. Turning the join rule to `invite_only` removes every link, and none can be made under it.
- **Making a link in an `invite_only` group** first sets `admin_approval` (ADR-0189 section 3). `open` stays a separate, explicit choice. Both apply to everybody who joins, not only through the link.
- **`invite_link.redeem` stays refused.** It would let any member commit an Add in an open group, which only holders of `room.manage_admission` may do today. The same outcome comes from their devices (section 6).

### 2. What the link carries

`om:group/` and the base64url of `group-link-text`: the `join_ref`, a digest of the link's own public key, one to three introduction services, the group's name as the link's maker wrote it, the end date and the group's crypto profile. A web page carries it after the `#`, which no browser sends to a server. It names no account and no ConversationID.

Whoever holds the link learns the name written in it and the Beacon address of each admin who answers it. Looking at a link asks nobody anything; only "Ask to join" does.

### 3. The request

An ordinary `MessageRequest` (ADR-0126), sealed to the request key in the link's descriptor. Its payload has the critical extension `om.critical.group-link-request.v1`: the `join_ref`, a random invitation id, the `GroupInviteConsent` of ADR-0372, the released KeyPackage and route of the asking device, and the proof of the requester's account (ADR-0229). The consent's hash is `OM-GROUP-LINK-HASH-v1` over the `join_ref` and the link key's digest, so a yes for one link is worth nothing for another, and no consent to an invitation is one to a link. The requester's own name goes in the payload's descriptor, as in any message request, and is shown as their claim.

It never becomes a contact request, and nobody becomes anybody's contact. The introduction service sees one more opaque request, as for any link.

### 4. Who holds the key, and what happens when they go

The issuer's device makes a random seed, from which the link's signing identity is derived. As for an invitation (ADR-0181), it is a composite key derived with HKDF from the seed and the first 16 bytes of the `join_ref`. That identity signs the descriptor at each introduction service, whose id is `OM-GROUP-LINK-SERVICE-HASH-v1` over the key's digest, the service and its place in the link's list; so two admins on one Beacon can both answer. The key that *reads* requests is another one: every answering device makes its own and replaces it with each ticket (ADR-0308), so nobody who knows the seed can read what waits at another admin's Beacon.

Another admin can **help answer** a link, at most two for each link. They choose it themselves, because their Beacon's address then goes into the link. Their device asks the issuer's with a `GroupLinkShare` (type 73, frame kind 15) and gets the seed in the same object. From then on both show the link with both services. Text shared earlier names only the first. A device shows the text once its own Beacon has the link, because whoever opened it before that would be told it has ended.

When someone who holds the seed is removed, leaves, or loses `room.manage_admission`, **the link is ended**, not renewed: the issuer's device revokes it at once, another answering device a minute later if the issuer's did not. If it was the issuer, the reducer has removed it already. Admins who never helped can go without any effect. An admin makes a new link when one is wanted.

The same holds for a **device**: when one that holds the seed was revoked and is taken out of the group, the link is ended, although its person stays. The other devices that answer the link know who holds the seed. A device that does not answer it cannot tell which of the maker's devices made it, so it ends the link whenever a device of the maker is taken out: the maker's remaining devices one after the other, or, if none is left in the group, the admins' devices, a minute apart. That can end a link whose key was on another device of the maker, which costs a new link and nothing else.

Whoever opens an ended link asks the issuer's service first. "Not found" there means the link is over, and nobody else is asked. So a removed admin gets a new request only if the issuer's Beacon cannot be reached or does not know of the end yet, because the issuer's device has been offline since. What they would then get is the requester's account, their name, and that they asked. They cannot admit anyone.

### 5. How a request is made and answered

The requester's device leaves its request at one service at a time: the next one an hour later, then one a day, for 14 days from the yes. Each time it first asks the issuer's service whether the link still exists; if that gives no answer, the helper whose turn it is is asked all the same. A request that is withdrawn is not sent any more. It shows "Waiting for an admin" until then. If a service is out of tickets, it tries again after 15 minutes.

An answering device checks everything before anything changes:

1. The link is one it answers, is in the group's state, has not ended and has uses left; and this person holds `room.manage_admission`.
2. The requester's account proof verifies, every released credential and route belongs to it, and the consent is signed by one of those devices, answers this link and covers every KeyPackage.
3. The yes is at most 14 days old and not from the future, and this device has not seen the person removed since.
4. The person is not in the group, not blocked in the group, and not blocked by this admin.
5. This device can prove every present member to the newcomer (ADR-0189 section 1.4).

Then the request waits for that admin's yes, or is let in at once under `open`. A yes lets a person in once: the same request sent again waits for a new one. An older request of the same person does not replace a newer one. The admin's device commits the Add as itself. At most 32 requests of one link wait on one device (a judgment call).

The requester accepts a Welcome only for a request of theirs that waits, only if its state holds the link they asked with, and only from someone that state lets admit.

### 6. Letting people in at once

Under `open` nobody new gains authority: the Commit is still authored by a holder of `room.manage_admission`, whose group chose this beforehand. What replaces their look is the list above plus one more rule: a person whom this device remembers as removed from the group waits for a yes even then. It remembers the last 64 changes of the members, so this is a help and not a ban; to keep someone out, block them in the group.

### 7. Counting

`uses` is in the state, so two admins who let someone in at the same time make two Commits on one parent. ADR-0367 keeps one. The other is not made again: that person's KeyPackage is used up, and their request goes with the branch. On the branch that counts the limit is never exceeded. A person let in only on the branch that lost is not in the group; they leave what they see of it and ask again. A use is not given back when the person leaves.

### 8. What a link can cost a Beacon

A link uses a rotating ticket like a published address: 16 uses, at most 14 days, replaced when it is spent and at least 10 minutes old. While the app is open its device collects a link's requests at most once a minute.

| For one link, on one answering Beacon, in a day | At most |
|---|---|
| Requests to join that are accepted | 2,304 (16 every 10 minutes) |
| Reads of the descriptor by those who asked | 2,304 |
| New tickets and descriptors | 288 |
| Collecting, with the app open all day | 1,440 |

Together about 6,300, or 6 percent of the 100,000 requests of a free account. Above that, the Home's own limits refuse: reads of one descriptor at one in five seconds after 20, 256 requests waiting. A refused request still costs one. Nobody can prevent that for an address that is known, with a link or without one; ending the link does not take the address back.

A person makes at most 16 asks for one link. Made-up accounts cost an attacker little: they can fill the 32 places and spend the tickets. The admin ends the link, which clears its list.

## Cases

| Case | What happens |
|---|---|
| A link leaks or is posted publicly | Whoever has it can ask. Under `admin_approval` nobody gets in without a yes; under `open` anyone does, until the uses are spent or an admin ends it. |
| No admin online | The request waits at the service, and the person sees that. After 14 days it is over and they can ask again. |
| An admin says no | Kept on that admin's device alone, for 14 days from the no; the person is not told. Another answering admin may still say yes. |
| Already in the group | Said on the spot, without asking anyone. |
| Blocked, full, spent | The request is dropped. The person is not told and waits in vain. |
| The link has expired | An expired link is refused by the opener's app and by the reader; an answering device then takes it out of the state. |
| Older app opens it | It does not know `om:group/` and says the link is not one of OM's. |
| Older app in the group | It refuses the three operations and stops following the group until updated, as with ADR-0371. |

## What each party can do

- **A holder of the link** can ask, and pass the link on. They learn no member's name.
- **An answering admin** learns the requester's account, claimed name and device route before they are in the group. They can keep a request to themselves; the person's device then asks the next one.
- **The maker** can write any name in the link. The person sees the group's real name when they are in.
- **An introduction service** can withhold a request or say "not found". It cannot read or make one.
- **Two admins together, or an admin and a requester,** can do no more than an admin alone can with an invitation.

## Alternatives not taken

- An ordinary invitation link of one admin: ADR-0371 section 7.
- One reading key shared by all admins: a removed one could read on.
- Renewing the key by itself after a removal: every shared copy would stop working without anybody having chosen it.
- All admins answer by themselves: it would publish the address of a Beacon whose owner was not asked.
- Counting on the Home: it would learn that requests belong to a group.

## Not covered

- One device answers for its account; the issuer's other devices see the link, can end it, and cannot show its text.
- A helper joining later is not in text shared before.
- When a group moves to another crypto profile (ADR-0330), text shared before asks with a KeyPackage of the old one, which is refused; the link shows a new text.
- A device that is not a control device needs the account head its control device gave it (ADR-0189); without it neither asks nor answers.
- No model was made: the ordering is that of ADR-0367, and nothing here adds an ordering question.

## Known limits

Found in the independent review of 2026-12-23 and left as they are:

- A new link that waits behind another Commit can turn another admin's simultaneous `invite_only` back into `admin_approval`, because making a link sets it (section 1).
- If the maker's device is offline for more than 14 days, the link's descriptor at the maker's Beacon runs out. Whoever opens the link may then be told that it has ended, although an admin helps to answer it.
- The app offers links only to admins, but the state takes them from anybody with `room.invite`. Somebody with a changed app can fill the 256 places, until an admin ends those links or takes the right away.
- All links on one device share one list of 64 requests that arrived and were not looked at yet; a flood through one link can crowd out another.
- When the maker's revoked device was the only one that answered the link, the group ends the link, but no other device knows the descriptor to take it off the maker's Beacon. It stays there until it runs out, at most 14 days. Whoever opens the link in that time can still leave a request, which nobody can grant; whether the revoked device can read it depends on that Beacon refusing the device.
