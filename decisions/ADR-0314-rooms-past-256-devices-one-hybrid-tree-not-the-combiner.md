# ADR-0314 — Rooms past 256 devices: one hybrid tree with a higher limit, not the amortized combiner (delegated; additive)

- **Status:** Accepted for design (delegated design decision; additive). Design and estimates only: nothing is built, no registry entry is allocated, no wire or audited text changes. Profile 3 (ADR-0306) and the ADR-0284 limit are unchanged until the steps below are built. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** crypto agent under the operator's delegation of 2026-12-11 ("Handle them yourself. Decide well."), 2026-12-12 ("Complete as many as you can autonomously. Make the best decisions to reach our goal for this messaging app.") and 2026-12-14 ("You decide each time. If you're confident, no need to ask me. Just decide according the constitution if necessary.").
- **Asked by:** the operator, 2026-12-12, after the 256-leaf limit of profile 3: "Is there a better more scalable but still secure design?"
- **Builds on:** ADR-0281 (generations and the floor; this ADR adds one move to rule 4), ADR-0284 (the 256-leaf limit and its measurements), ADR-0306 (profile 3), ADR-0189 rule 1.6 and ADR-0142 section 5 (one sealed bucket per frame, per destination device), ADR-0176 F-27 (membership capped at 512 by the 64 KiB signed body).
- **Design sources read:** [`docs/handoff/2026-12-12-crypto.md`](../docs/handoff/2026-12-12-crypto.md), the unreviewed draft [`docs/handoff/2026-12-12-pq-combiner-draft.md`](../docs/handoff/2026-12-12-pq-combiner-draft.md) (which this ADR finishes and replaces), ADR-0281, ADR-0284, ADR-0306, ADR-0176 F-27, [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md) C-69, and the per-leaf breakdown in [`2026-12-11-pq-group-bandwidth-review.md`](../docs/reports/2026-12-11-pq-group-bandwidth-review.md). Not re-read for this job: ADR-0189 and ADR-0142 themselves (their rules are taken from the draft's citations), the delivery and BlobStore architecture documents.

## Context

Profile 3 puts every Room on one hybrid MLS tree (suite 0x0010, X-Wing) and stops admitting at 256 leaves (devices, services and bridges), because the worst commit passes 300 KB there and 1 MB near 1,000 leaves.

The coordinator asked for the amortized post-quantum combiner of the MLS working group (`draft-ietf-mls-combiner`): a classical MLS group that carries every message and commit, and a post-quantum group whose secret is fed in by a periodic **FULL** commit, forced on every add and removal, while other commits are classical-only **PARTIAL** commits.

The 12 December draft measured that against what actually limits a Room, and found two things that come before any tree:

1. **A Welcome must fit one sealed bucket** (131,068 bytes of frame, ADR-0189 rule 1.6). At about 6.05 KB per leaf for profile 3 and 3.71 KB for classical, a profile-3 Room really stops admitting at about **21 devices** today, and a classical one at about **35**. The 256 limit is not reachable yet.
2. **The sender seals one copy of every frame to every device** (ADR-0189 rule 1.2). A 200-byte message is about 1,040 bytes per copy after padding, so a Room's upload per message grows with the Room.

The bandwidth review also shows where a leaf's bytes go: OM's composite credential attestation is about 3.4 KB of every leaf, and the hybrid KEM adds about 2.4 KB per leaf (its key and, on average, one parent key).

## Estimates

All values are per member device on mobile data, extrapolated from the measured probe (OpenMLS 0.10.0-rc.2, OM's real credential) and marked "about" where calculated. N is the number of leaves (devices). The typical commit is an update in a populated tree: about 4.7 KB of leaf node plus about 2.4 KB per tree level. The rules of decision 3 are assumed (at most 16 adds per commit, a new device's first commit is an update, a monthly update per device above 256 leaves).

### One hybrid tree (profile 3 crypto, the design this ADR adopts)

| | 256 | 1,000 | 2,000 | 5,000 | 10,000 |
|---|---|---|---|---|---|
| Joiner download (Welcome with tree, sent as a large frame) | 1.5 MB | about 6.0 MB | about 12 MB | about 30 MB | about 60 MB |
| Typical commit (add, removal, update) | about 24 KB | about 29 KB | about 31 KB | about 36 KB | about 38 KB |
| Worst commit with at most 16 adds per commit | about 43 KB | about 48 KB | about 50 KB | about 55 KB | about 57 KB |
| Worst commit without that rule (batch adds) | 313 KB | 1.19 MB | about 2.4 MB | about 6 MB | about 12 MB |
| Monthly refresh: every device's own update, received by each member, per day | about 0.2 MB | about 1.0 MB | about 2.1 MB | about 6 MB | about 13 MB |
| Sender upload per 200-byte message, one sealed copy per device | 266 KB | 1.04 MB | 2.1 MB | 5.2 MB | 10.4 MB |
| Sender upload per message if the Room's Home fans out (decision 2) | about 1 KB | about 1 KB | about 1 KB | about 1 KB | about 1 KB |

Delay of post-quantum protection after a removal: **none**. A removal is a commit in the hybrid tree, so the removed device is out against a quantum attacker in the same epoch. Healing after a device's keys are stolen (without removing it) comes at that device's next own update, so within 30 days plus the time it is offline; today Core sends no periodic updates, so that heals only on removal.

### The amortized combiner, for comparison (not adopted)

Same sizes, with the best version of it: the post-quantum group's leaves carry a slim credential (DeviceID and a hash binding the classical leaf) instead of a second 3.4 KB attestation. Without that saving a joiner pays about 9.8 KB per leaf, as in the draft.

| | 256 | 1,000 | 2,000 | 5,000 | 10,000 |
|---|---|---|---|---|---|
| Joiner download (both trees) | about 1.6 MB | about 6.3 MB | about 12.6 MB | about 32 MB | about 63 MB |
| PARTIAL commit (classical only: settings, in-between updates) | about 5 KB | about 5 KB | about 5 KB | about 5 KB | about 5 KB |
| FULL commit (every add, every removal, every refresh) | about 26 KB | about 30 KB | about 33 KB | about 37 KB | about 40 KB |
| Monthly post-quantum refresh per device, per member per day | about 0.2 MB | about 1.0 MB | about 2.2 MB | about 6 MB | about 13 MB |
| Sender upload per message | unchanged | unchanged | unchanged | unchanged | unchanged |

Delay of post-quantum protection after a removal: none, because the combiner forces a FULL commit on removal. Batching removals into a later FULL commit would save a few KB per removal and open a window in which a removed device that also has a quantum computer can read the Room; that trade is not worth it.

## Decision

1. **Do not build the combiner.** It saves only on classical-only commits (about 5 KB instead of about 30 KB), and OM sends few of those: Rooms commit for membership, which the combiner must make FULL, and for refreshes, which must be FULL to heal against a quantum attacker. Every cost that binds a phone (joining, refreshes, the worst commit, upload per message) is the same or larger with it. It also needs two trees per Room, cross-checks of membership and epochs between them, an expired draft that is being revised, and pairing logic that OpenMLS does not implement, so OM would carry it alone. Under C-69 (stays independently implementable, simpler, fewer irreversible commitments) one hybrid tree wins. Revisit only if OM adds frequent updates for post-compromise healing and the draft is final and in OpenMLS.

2. **Fix delivery first, in this order; each is its own ADR before it is built.**
   1. **Large frames.** A Welcome or commit too large for one bucket is encrypted once, uploaded once to BlobStore, and each device gets a small sealed frame with its address and key (the open item of ADR-0189 rule 1.6 and ADR-0176 F-27). This lifts profile 3 from about 21 devices to its 256 limit and is the first thing to build for larger Rooms.
   2. **Fan-out by the Room's Home, chosen per Room.** The sender uploads one copy and the Room's Home delivers it to each device. This is what makes a Room past about 512 devices usable on a phone, but it tells that Home which devices are in the Room. Under C-07 and C-69 that is a metadata cost the Room's admin chooses knowingly, with plain wording on the Room; it is never the default for small Rooms.

3. **Raise the limit with the same crypto, in a new profile entry.** Once large frames are built, a new registry entry, profile 4 `OM-Group-HybridPQ-Draft-Large-v1`, is allocated: the same suite, generation, credential, commit binding and code point as profile 3, with `max_group_members: 2000`, and these rules, checked by every receiver as the ADR-0284 rules are:
   1. A commit adds at most 16 new leaves; a receiver drops a commit with more.
   2. A newly joined device's first commit is an update of its own leaf, which fills its path.
   3. Above 256 leaves, each device updates its own leaf at least every 30 days, at a random time within a day of when it falls due and when it is online.
   4. The ADR-0284 leaf rules carry over: the limit counts leaves; a current member's own new device is never refused; ADR-0176 F-27 still caps member accounts at 512.
   5. Until Home fan-out (2.2) is built, a profile-4 Room admits at most 512 leaves; the reference client enforces this as a product cap, not in the registry.

4. **A limit-only move is allowed (additive to ADR-0281 rule 4).** A Room may move from one profile to another of the same generation when the two are identical in every field except a higher `max_group_members`. Nothing about its protection changes, so this is neither an upgrade nor a downgrade; the move back to a lower limit is refused. So a profile-3 Room moves to profile 4 by the ADR-0286 migration when it needs more than 256 leaves, and new Rooms start on profile 4 once it exists.

5. **The proposed new limit is 2,000 devices** (and the existing 512 member accounts): 512 devices once large frames are built, 2,000 once Home fan-out is built. At 2,000 a joiner downloads about 12 MB once, a typical commit is about 31 KB, refreshes cost each member about 2 MB a day, and a message costs the sender about 1 KB.

6. **5,000 and 10,000 devices are out of reach of this design and of the combiner.** A joiner would download 30 to 60 MB and each member would receive 6 to 13 MB of refreshes a day, and more than 512 member accounts needs the larger-envelope profile that ADR-0176 F-27 names. Rooms that large need members that hold only their own path of the tree rather than the whole tree, or a broadcast model in which most people only read; neither is standard or in OpenMLS today. They wait for their own ADR.

## Alternatives considered

- *The amortized combiner for Rooms past 256 (the coordinator's plan):* rejected for now, decision 1 and the comparison table.
- *Combiner with removals batched into a later FULL commit:* rejected. It saves a few KB per removal and lets a removed device with a quantum computer read the Room until the batch.
- *Raise profile 3's limit in place:* not possible. A registry entry is immutable once allocated (ADR-0284 rule 6), so a new entry and the limit-only move of decision 4 are needed.
- *Raise the limit before large frames exist:* pointless. A profile-3 Room cannot pass about 21 devices until a Welcome can be larger than one bucket.
- *Make Home fan-out the default:* rejected. It shows the Home who is in every Room, which small Rooms do not need (C-07, C-69).
- *Keep attestations out of the tree (fetch them on first contact):* would cut the joiner download by about half, but changes when membership is authenticated. Not adopted here; a candidate for the decision-6 ADR.

## Consequences

- The draft [`2026-12-12-pq-combiner-draft.md`](../docs/handoff/2026-12-12-pq-combiner-draft.md) is replaced by this ADR.
- Profile 3, ADR-0284 and ADR-0306 do not change now. Rooms stay hidden in signed releases (ADR-0301), and the reference client's provisional cap of 32 members still holds.
- The next jobs for larger Rooms are, in order: the large-frame ADR and build; profile 4 with the rules of decision 3 and the limit-only move; the Home fan-out ADR; then a phone measurement under the V-022 budgets at 512 and 2,000 leaves before profile 4 ships. The estimates above are replaced by measurements then, and the limit is lowered if a phone cannot meet the budgets.
- The `removing_a_member_from_the_room_takes_it_out_of_the_call` failure noted in the crypto handoff is unrelated and still open.

## Amendment (2026-12-18, ADR-0340)

Construction phase: this ADR's release gate is now evidence gathered after release, due before the stability phase, not a blocker for the first real release. See [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md) for what ships on and what stays off.
