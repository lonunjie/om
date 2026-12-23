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

**What a released client does.** A build from before this accepts such an edit and can send one. No released screen offers it: they edit only the `Member` role, which lies inside an admin's ceiling. It takes an appointed admin with a client that edits a role reaching further. If it happens, a device with this rule refuses the Commit (`role_exceeds_ceiling`) and stays on the state before it, while devices without the rule move on. Later changes are held for a parent it never reaches, it cannot open messages of the new epochs, and it says nothing. The two-branch repair (ADR-0367) does not apply, because a refused Commit is not a branch, and updating does not help. A new invitation alone does not bring the device back either: it still holds the old group and refuses the Welcome (`wrong_conversation`), so the old group would first have to go from that device. This is read from the code, not run.

### 4. Removing an owner

With a threshold of one, which is all Core collects, any owner can remove any other, the creator included. That is the frozen rule for co-equal governance principals. The last owner cannot be removed.

### 5. Admin approval

Under `join_rule` `admin_approval` an accepted invitation now waits for an explicit yes from a device that may admit (ADR-0189 section 3 words it "an admin approves each new person"). Before, it was added at once. A returning device of a person already in the group does not wait. A no sends nothing.

### 6. Recent changes

A local list: the announced setting changes and who was added or removed, at most 64 of each, only what this device saw happen. A device that joined later has no earlier entries.

## Size

The people cap rises from 32 to 512, the number the frozen object allows. The device cap decides, and it is **256 devices** (about 128 people with two devices each) on both settings of larger Rooms. It was set to 128 while every queued copy of a change held its own Commit. 250 people with two devices each do not hold.

### A queued body is stored once

The outbox keeps one item per destination, and a body that goes to several is written once: a later item names the earlier one that carries it (`same`). This covers Commits, Welcomes, moves, recovery and application ciphertexts, in the stored record and in what Core hands the host. Each body's bytes are unchanged, a record written before this loads as it was, and the state is still one record written whole, so a crash leaves either the step before or the step after with the exact bytes. A build from before this cannot read a queue that uses `same`. A large Commit still goes up as one blob and each device gets a pointer.

### Measured

Profile 4 (hybrid post-quantum), release build, one x86-64 desktop, native code. **A browser running WebAssembly was not measured** and is slower. The tree was built by batch adds, so it is as blank as it gets: the worst case, which leaf refreshes (ADR-0331) reduce. "Stored" is what the committing device holds for one group while one change is queued (engine record, journal Commit, outbox, one route per other device), built from the measured sizes and written with the same serializer Core uses; the rest of the profile's state comes on top. "Write" is the time to serialize it, without the disk. Command: `OM_SIZE=256 cargo test -p om-core --release --features groups-openmls --test groups_load size_of -- --ignored --nocapture`.

| Devices | Join: make / apply / joiner | Change Commit | Stored (of which routes / engine / outbox) | Write | Writes to send one change |
|---|---|---|---|---|---|
| 128 | 28 / 18 / 25 ms | 159 KB | 5.3 MB (2.6 / 2.0 / 0.4) | 28 ms | 0.7 GB, 4 s |
| 200 | 41 / 28 / 37 ms | 244 KB | 8.1 MB (4.1 / 2.9 / 0.5) | 40 ms | 1.6 GB, 8 s |
| 256 | 51 / 33 / 47 ms | 310 KB | 10.2 MB (5.3 / 3.6 / 0.7) | 56 ms | 2.6 GB, 14 s |
| 500 | 102 / 59 / 91 ms | 597 KB | 19.6 MB (10.3 / 6.8 / 1.3) | 108 ms | 9.8 GB, 54 s |

The last column is computed, not measured: the host reports each destination done on its own, and each report rewrites the whole state, so it is (devices - 1) times "Stored" and times "Write".

### Why 256

There is no fan-out at the Home yet (ADR-0332 is a design only), so the sending device does the sending. Storing the Commit once ended the growth of the stored size with the square of the group, but not that of the bytes rewritten while sending: the state grows with the group (routes and engine record) and is written once per destination. This holds for every message too, not only changes. At 256 a send costs about 14 s of serialization natively; at 500 about a minute, several in a browser, and that is judged not workable. The queue bound is 2048 frames, eight events at the cap.

The next steps towards 512, none of them taken here: report a batch of destinations done in one write; keep routes and the engine record in records of their own; and trim the journal, which also keeps the last 16 finished changes with their Commit (about 10 MB more at 256 on a device that made them, not in the table).

### Requests

For one message in a group of `n` devices: the sender makes `n - 1` deposits (255 at the cap), one to each other device's Home. Each receiver's Home takes one deposit per device it holds, and each device drains and acknowledges. A Beacon hosting `g` guest devices of one group takes `g` deposits per message, with no sharing between them, and `g` drains. A guest mailbox holds 64 items or 1 MiB (ADR-0354), so for a guest device away while the group writes more than 64 frames, the Beacon refuses the later deposits. A change too large for one frame is stored once as a blob and each device gets a small pointer. These counts are read from the code, not measured against a running Home.

## Alternatives not taken

- Per-person restrictions as narrower roles: ADR-0128 and the permissions design say restrictions are explicit restriction state, not roles.
- A local block list that refuses to invite a removed person again: it would bind only one device and look like a group rule.

## Consequences

- The third kind needs wire work and an operator decision, and is cheapest before the first real release.
- Titles and rights travel as role definitions that every client already understands.

## Amendment 2026-12-24: several deposits in one write, and 512 devices

The device cap with larger Rooms on rises from 256 to **512**. With them off it stays 256, which is also profile 3's registry limit. No wire object is added or changed, and receivers still read only the registry limit.

### What changed

- The host reports up to 64 deposits done in one call, so Core writes its state once for all of them. It starts at one and doubles with each report that was stored, and starts again at one after a report that was not: a page that closes early keeps most of its progress, and a full disk does not make every try repeat 64 deposits. That is about six more writes per session than the figures below. A report lost to a crash or an error means those deposits (at most 64) are made again, and receivers drop the repeats.
- Sealing a queued frame to a device no longer runs a transaction, because it changes nothing in the state. Welcome and re-add frames, which can create a route, still do. Batching the reports alone was not enough: the same transaction for each destination cost as much as the report (21 s for a message and 52 s for a change at 500 devices).

### Measured

Profile 4, release build, native x86-64 (Intel Core i7-11800H, 13 GB of memory, with other builds running at times), real Core calls on a group of that size with one other device per person. **No phone and no browser running WebAssembly was measured.** Disk, network, the wasm boundary and the journal's finished changes are not included. "Written" is what Core handed the host to store; the memory figure is the rise of peak resident size over the start of the send. Command: `OM_SIZE=500 OM_BATCH=64 cargo test -p om-core --release --features groups-openmls --lib drain_of -- --ignored --nocapture` (`OM_BATCH=1` for the old reporting).

| Devices | Send | Before: time / written | After: time / written | State with the queue | Memory rise after |
|---|---|---|---|---|---|
| 256 | message | 11.2 s / 2.3 GB | 0.3 s / 37 MB | 9.2 MB | not recorded |
| 256 | change | 19.8 s / 2.5 GB | 2.0 s / 58 MB | 9.8 MB | not recorded |
| 500 | message | 39 s / 8.9 GB | 0.9 s / 142 MB | 17.9 MB | 43 MiB |
| 500 | change | 73 s / 9.5 GB | 7.3 s / 189 MB | 19.0 MB | 2 MiB |
| 512 | message | not run | 0.9 s / 146 MB | 18.3 MB | 67 MiB |
| 512 | change | not run | 7.8 s / 193 MB | 19.5 MB | 17 MiB |

So a send at 512 now costs less than a send at 256 did when 256 was chosen. The joining times and the Commit size of the table under "Size" still apply.

### What stays limited

- The queue bound is still 2048 frames: four events at 512 devices (eight at 256).
- The finished changes the journal keeps add to the state on a device that made them (about 10 MB at 256, so about 20 MB at 512).
- Each message is still one deposit per other device, 511 at the cap. A guest mailbox's limits under "Requests" are unchanged.
- Routes and the engine record are still inside the one state record.

