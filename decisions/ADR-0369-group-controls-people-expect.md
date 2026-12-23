# ADR-0369 — Group controls people expect

- **Status:** Accepted for engineering (delegated product completion; no new wire object and none changed).
- **Date:** 2026-12-23
- **Decided by:** the agent, within the job scope set by the operator; the judgment calls are named as such.
- **Amends:** the 32-person product cap (ADR-0335) and the 512-device cap of this client (ADR-0324 rule 3, ADR-0340); see "Size".
- **Builds on:** ADR-0122, ADR-0128, ADR-0176, ADR-0189, ADR-0366, ADR-0367.
- **Design sources read:** the documents and ADRs of the domains `crypto_1to1`, `discovery_first_contact`, `groups`, `identity_control_recovery`, `metadata_privacy`, `provider_deployment_supply_chain`, `relay_reachability` and `time_ordering_events` that the design gate lists, and [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md).

## Context

People who move to OM from another messenger should not lose controls they are used to. A client that does not know an operation stops following a group, so controls are cheapest to add before the first real release.

## Decision

Build every control that the frozen wire can already express. Report the others; do not invent wire objects for them.

### 1. The table

"Built" means Core does it now; screens are a separate job. "Design, no wire" means a design document or the capability registry names it, but no frozen object can carry it.

| Control (as people know it) | Where it stands |
|---|---|
| Name, description | Built. |
| Group photo | Frozen (`group-profile` field 1, `avatar_ref`); not built: what the reference names and where the photo is stored is not decided. |
| More than one owner; hand over; remove an owner | Built: an owner is a governance principal (`control.governance.set`). |
| Admins: choose each right; custom title | Built: a role of the person's own (`control.role.define`, `control.role.assign`). |
| Add other admins, no further than one's own rights | Built (the delegation ceiling). |
| Members may: send, send photos and files, react, add people, pin, change name | Built (the `Member` role). |
| Members may make polls, apart from sending | Not in the design: a poll needs `room.post`. |
| What one person may not do | Design, no wire (`control.restriction.set`/`lift`). |
| Pause a person for a time | Design, no wire (`control.restriction.timeout`/`untimeout`). A timeout ends only by a committed lift (ADR-0122 rule 10). |
| Slow mode | Design, no wire (`control.slow_mode.set`). |
| Remove | Built. |
| Remove and block; list of blocked people | Design, no wire (`control.member.ban`/`unban`). |
| Remove a person's recent messages | Built: one action over `moderation.redact`. |
| An admin approves each new person | Built for people an admin's own device invited. |
| A member's invitation completed by an admin | Frozen (`admit_request` frame, kind 5), not built. |
| Invite links, their limits and revoking; join requests from a link | Operations frozen (`control.invite_link.*`); how a person who holds a link reaches the group is not in the design: no link format and no request object. |
| Recent changes: who changed what | Built from what each device saw. |
| Disappearing messages, protection level, history | Built before. |
| Topics | Built in Core before (engineering builds). |
| Calls: who may start one | Frozen capability `room.start_call`; follows "who can send" and is not offered apart. |

Not offered, by design of OM:

- **An admin who hides who they are from members.** Every change in a group is signed and visible to its members.
- **A spam filter run by a server.** No server can read a group.

### 2. Admin rights are a role of the person's own

The `Admin` role stays "everything". Choosing rights defines a role for that one person, holding what it takes to speak plus the chosen rights, and assigns it beside `Member`. Its display name is the title; `admin` stands for no title. A person with such a role is shown as an admin. Roles nobody holds are used again, so the 128-role bound is not reached by churn.

### 3. A role edit obeys the ceiling in both directions (tightening)

ADR-0366 ruled that nobody takes away a role they could not have given. `control.role.define` checked only the new definition, so a holder of `room.manage_roles` could narrow another person's role below their own reach. Core now also requires the existing definition to lie inside the editor's ceiling. This removes authority and adds none.

### 4. Removing an owner

With a threshold of one, which is all Core collects, any owner can remove any other, the creator included. That is the frozen rule for co-equal governance principals. The last owner cannot be removed.

### 5. Admin approval

Under `join_rule` `admin_approval` an accepted invitation now waits for an explicit yes from a device that may admit (ADR-0189 section 3 words it "an admin approves each new person"). Before, it was added at once. A returning device of a person already in the group does not wait. A no sends nothing.

### 6. Recent changes

A local list: the announced setting changes and who was added or removed, at most 64 of each, only what this device saw happen. A device that joined later has no earlier entries.

## Size

The people cap rises from 32 to 512, the number the frozen object allows. The device cap decides, and it is **128 devices** (about 64 people with two devices each), down from 256 and 512. 100 and 250 people with two devices each do not hold.

### Measured

Engine only, profile 4 (hybrid post-quantum), release build, one x86-64 desktop, native code (a browser running WebAssembly is slower and was not measured). The tree was built by batch adds, so it is as blank as it gets: the worst case, which leaf refreshes (ADR-0331) reduce. Command: `OM_SIZE=200 cargo test -p om-core --release --features groups-openmls --test groups_load size_of -- --ignored --nocapture`.

| Devices | Join: make / apply / joiner | Join Commit / Welcome | Change: make / apply | Change Commit | Send / open 200 B |
|---|---|---|---|---|---|
| 200 (100 people) | 49 / 34 / 53 ms | 246 KB / 287 KB | 41 / 29 ms | 244 KB | 13 / 13 ms |
| 500 (250 people) | 108 / 68 / 103 ms | 598 KB / 700 KB | 87 / 66 ms | 597 KB | 32 / 33 ms |

Cryptography holds at both sizes. Sending does not.

### Why 128

There is no fan-out at the Home yet (ADR-0332 is a design only), so the sending device queues one frame per other device, and a queued change holds the whole Commit in hex in each copy. From the measured Commits and that structure (computed, not measured on a device):

| Devices | Stored while one change is queued |
|---|---|
| 128 | about 40 MB |
| 200 | about 98 MB |
| 500 | about 600 MB |

A browser keeps and rewrites this state, so 128 is the largest size judged workable. The queue bound was 256 frames, which no group above 257 devices could use at all; it is now 1024, so eight events can wait at the cap. Storing a Commit once for all its destinations would remove the growth with the square of the size; it changes a local record only and is the next step towards 512.

### Requests

For one message in a group of `n` devices: the sender makes `n - 1` deposits (127 at the cap), one to each other device's Home. Each receiver's Home takes one deposit per device it holds, and each device drains and acknowledges. A Beacon hosting `g` guest devices of one group takes `g` deposits per message, with no sharing between them, and `g` drains. A guest mailbox holds 64 items or 1 MiB (ADR-0354), so for a guest device away while the group writes more than 64 frames, the Beacon refuses the later deposits. A change too large for one frame is stored once as a blob and each device gets a small pointer. These counts are read from the code, not measured against a running Home.

## Alternatives not taken

- Per-person restrictions as narrower roles: ADR-0128 and the permissions design say restrictions are explicit restriction state, not roles.
- A local block list that refuses to invite a removed person again: it would bind only one device and look like a group rule.

## Consequences

- The third kind needs wire work and an operator decision, and is cheapest before the first real release.
- Titles and rights travel as role definitions that every client already understands.
