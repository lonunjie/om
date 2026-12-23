# ADR-0371 — Blocking, pausing, limits and slow mode in groups

- **Status:** Accepted for engineering (delegated product completion; additive wire, no frozen field changed).
- **Date:** 2026-12-23
- **Decided by:** the agent, within the job scope set by the operator, who ruled that nobody who moves to OM should lose a control they are used to; the judgment calls are named as such.
- **Builds on:** ADR-0121, ADR-0122, ADR-0128, ADR-0173, ADR-0176, ADR-0286, ADR-0331, ADR-0367, ADR-0369, ADR-0372.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy`, `discovery_first_contact`, `relay_reachability`, `time_ordering_events` and `provider_deployment_supply_chain`; by search only: [`DECENTRALIZED_ABUSE_MODERATION.md`](../docs/architecture/safety/DECENTRALIZED_ABUSE_MODERATION.md); not read as documents: ADR-0173, ADR-0286, ADR-0331.

## Context

The capability registry has named these operations since the design was written (`control.member.ban` to `control.slow_mode.set`), and ADR-0122 and ADR-0128 rule how they end. The wire did not have them. An operation added after people rely on the first release makes older apps stop following a group that uses it, so the wire comes now.

## Decision

### 1. Seven operations

| No. | Operation | Arguments | Takes away? |
|---|---|---|---|
| 17 | `member.ban` | person, optional `until` | always |
| 18 | `member.unban` | person | never |
| 19 | `restriction.timeout` | person, `until` | always |
| 20 | `restriction.untimeout` | person | never |
| 21 | `restriction.set` | person, kinds (1 post, 2 upload, 3 react, 4 links), optional `until` | always: it only adds kinds |
| 22 | `restriction.lift` | person, kinds | never |
| 23 | `slow_mode.set` | seconds, 0 to 86400; 0 is off | never |

Operations that take away are reductions in the sense of ADR-0173: they outrank an ordinary change made at the same moment. Setting what is set, or lifting what is not, changes nothing and is no error.

### 2. Where it is kept

In `GroupControlState`, through its extension point (key 23), as the **critical** extension `om.critical.group-moderation.v1`: who is banned, who is in a timeout, who is limited and how, and slow mode. At most 256 people in each list. The extension is absent when nothing is set, so a group that never used a control has the same bytes as before. Every member holds this list: everyone in a group can see who is blocked, paused or limited there.

Critical, because an app that ignored it would let a blocked person back in.

### 3. Additive

No frozen field, type or meaning changes. The enum of operations gains values and the extension registry a row, as ADR-0286 and ADR-0331 did for binding kinds. The two frozen negative vectors for "the next unused operation" move from 17 to 24.

An app that does not know this refuses the operation number and the state: it stays at the last state it understands and stops following that group until it is updated. That is the known price of any new operation, and the reason for the date of this one.

### 4. Who may do what to whom

- `room.ban_member`, `room.timeout_member`, `room.restrict_member` and `room.set_slow_mode`, as the registry says. Banning someone who is a member also takes them out in the same Commit, and needs `room.remove_member` as well (judgment call: a ban must not be a way around that right).
- Nobody does any of this to themself, and nobody lifts their own.
- Someone in charge of the group can be banned, paused or limited only by someone else in charge (ADR-0122 rule 9). **`member.remove` now follows the same rule**; until now any admin who could remove people could remove the owner.
- A state in which everyone in charge is paused is refused, as is one that holds a banned member.
- An admin with chosen rights (ADR-0369) gets all four with the right to remove people. It is one decision for the person who gives it, and in other messengers too it is one right (judgment call).
- These capabilities are in the `Admin` role of every **new** group. A group made earlier does not get them: nobody there holds them, and adding them would be authority nobody gave. Its screens do not offer the controls.

### 5. What every receiver enforces

Authority is judged at the sending epoch (ADR-0121), so all of this holds from the Commit on, on every device, whatever the sender's app does:

| Control | Enforced |
|---|---|
| Ban | The person's devices lose the group keys. No Commit can admit that account: not an invitation, a member's invitation (ADR-0372), a returning or added device, an earlier Commit made again, or a link. |
| Timeout | They hold no capability: no message, reply, file, reaction, vote, call or invitation, and no admin action. They still read, take back their own messages, and leave. |
| Limits | `post` stops messages, replies, polls and starting calls; `upload` files; `react` reactions and votes. They win over every role. |
| Limit on links | A message, edit or poll with a link in it is refused. A link is formatted link text, or text with `http://`, `https://` or `www.`. A bare name such as `example.org` is not caught. |
| **Slow mode** | **Not enforced: a courtesy of the sender's own app.** |

Slow mode cannot be enforced by receivers. The only times they have are the sender's own claim and their own arrival times, which differ from device to device; refusing by either would show different conversations to different people. So the value is part of the group's signed state, every honest app waits, and an admin can pause someone whose app does not. That is enforced. People who may delete others' messages do not wait (judgment call).

A ban covers an account. Someone who makes a new account is a new person to the group, and has to be let in like any other.

Messages sent before the Commit that arrive a little later are still accepted, as after a removal (ADR-0121).

### 6. How a timeout ends

By a Commit, never by a clock (ADR-0122 rule 10, ADR-0128 rule 12). `until` is what people are shown, as "until about"; it is authority for nothing. When it has passed, the device of any admin who may lift it does so. Devices take turns by DeviceID, one about every minute, so that they do not all commit at once; if two do, ADR-0367 settles it. The same goes for a ban or limit with an `until`. If no such device is online the timeout stays until one is.

An `until` may be at most 366 days ahead on this app's screens (judgment call); without one, a ban or limit stays until somebody lifts it.

A timeout or limit names the person, not one membership. It stays when they leave, so leaving and coming back does not end it.

### 7. Group links: not decided here

A link that lets many people ask to join was to be an ordinary invitation link of one admin, which would name the group. It does not fit, for four reasons:

1. **An ordinary invitation link works once** and for 7 days. It has no use limit to raise. The only reusable form is a published address (ADR-0290), which is a public name, one for a person and not one for each group, with a ticket of at most 16 uses at a time.
2. **It would be a second rule beside the design's.** ADR-0128 rule 6 has the group itself record a link (`invite_link.issue`): an opaque `join_ref`, its uses counted in the group's state, ended by any admin, and ended when its issuer loses the right. A link known only to one admin's devices has none of that.
3. **Everyone who opens it becomes a contact of that admin**, because the introduction service leads to a 1:1 conversation and nothing else. Neither side asked for that.
4. **It stops with one person.** While that admin is offline nobody is answered, and when they leave the group the link leads nowhere, without saying so.

Until this is decided, a person who is not a contact is invited in two steps: the ordinary link, then the group. A stranger who holds such a link learns the admin's chosen name and Home address, and nothing about any group.

Proposed, for a decision of its own: the group records the link as ADR-0128 says; the link carries only the `join_ref`, a key and the introduction services of the admins who serve it; a request is sealed to the key those admins share for that link, proves the requester's account, and becomes a join request that waits for a yes. It needs a new request object, a reusable introduction ticket that is not a published name, and a rule for who holds the link's key when an admin is removed. A blocked account is refused there as everywhere.

## Consequences

- No new ordering question arises: the operations are ordinary intents under ADR-0173 and ADR-0367, so no model is added. The reducer rules are covered by unit tests, a property over random sequences, and vectors checked by independent validators.
- Every member learns who was banned, paused or limited, and by whom. The group's people already learn removals the same way.
- A paused admin's device cannot help the others: it does not complete joins or lift timeouts.
