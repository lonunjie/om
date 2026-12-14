# Draft, not an ADR — Larger post-quantum groups: the amortized combiner, measured against what actually limits a Room (proposed; not adopted)

> **Replaced 2026-12-14 by [ADR-0314](../../decisions/ADR-0314-rooms-past-256-devices-one-hybrid-tree-not-the-combiner.md).** Kept for its working; the ADR is the decision.

- **Status:** Unfinished draft, paused 2026-12-12 when the operator paused work; not reviewed, not an ADR. Design and estimates only; nothing is built, no registry entry is allocated and no wire changes. The operator decides whether any of it is built.
- **Date:** 2026-12-12
- **Asked by:** the operator, 2026-12-12, after the 256-leaf limit of profile 3 (ADR-0284, ADR-0306): "Is there a better more scalable but still secure design?" The coordinator asked for this record to cover the amortized combiner of the MLS working group.
- **Builds on:** ADR-0281 (generations and the floor), ADR-0284 (the 256-leaf limit and its measurements), ADR-0286 (migration by ReInit), ADR-0306 (profile 3), ADR-0189 rule 1.6 and ADR-0142 section 5 (one sealed bucket per frame, per destination device).
- **Sources:** `draft-ietf-mls-combiner-02` (October 2025; expired, held after working-group last call with a revision needed, read 2026-12-12), the bandwidth probe [`verification/prototypes/pq-group-bandwidth`](../../verification/prototypes/pq-group-bandwidth/README.md) and its report [`2026-12-11-pq-group-bandwidth-review.md`](../reports/2026-12-11-pq-group-bandwidth-review.md). All sizes below are from that probe (OpenMLS 0.10.0-rc.2, OM's real credential) or are linear extrapolations of it, marked "about".

## Context

ADR-0284 limits profile 3 to 256 leaves because a post-quantum commit that has to encrypt to many members separately reaches about 313 KB at 256 leaves and 1.2 MB at 1,000, and a joiner downloads about 6 KB per leaf.

Two facts about OM's delivery limit a Room before any of that:

1. **One sealed bucket per frame.** A Welcome, an Accept and any group transport frame must fit the largest sealed bucket, 131,068 bytes of frame (ADR-0189 rule 1.6, ADR-0142 section 5); a Room whose Welcome would not fit refuses the add with `room_too_large`. A Welcome with its ratchet tree costs about 6.05 KB per leaf on suite 0x0010 and about 3.71 KB on 0x0001. So today a profile-3 Room stops admitting at about **21 leaves** and a classical Room at about **35**; a post-quantum commit after a batch add passes the bucket at about 100 leaves.
2. **The sender sends one copy per device.** Every frame is sealed separately to each destination device (ADR-0189 rule 1.2, ADR-0012). In a Room of N leaves the sender uploads N−1 padded copies: a 200-byte message is 1,040 bytes each, a typical profile-3 commit of about 24 KB is 65,552 bytes each. At 256 leaves that is about 265 KB of upload per text message and about 16.7 MB per routine commit.

## The combiner (draft-ietf-mls-combiner)

A Room runs two MLS groups with the same members: a **classical group** (suite 0x0001) that carries every message and every commit, and a **post-quantum group** (suite 0x0010) that commits less often. When the post-quantum group commits, every member exports a secret from its new epoch and the next classical commit takes it as a pre-shared key (PSK type 3 in the draft). That pair is a **FULL** commit; a classical commit alone is **PARTIAL**. An `APQInfo` GroupContext extension in both groups names the other group, both suites and both epochs, and every member checks that the two agree and that the memberships match.

### What a profile 4 would be

- **Entry:** `OM-Group-APQ-Draft-v1`, group generation 2, `classical_suite` 0x0001, `pq_suite` 0x0010, `max_group_members` as below. Signatures as profile 3 (Ed25519 in MLS, plus OM's Ed25519 + ML-DSA-65 leaf attestation), which is the draft's "confidentiality only" mode with OM's attestation on top.
- **Which commits are FULL.** Every add and every remove (the draft requires it). A device's first commit after it joins. Every device's own update once its post-quantum leaf is older than 7 days, when it is next online, at a random point in the following day so a Room does not refresh all at once. Everything else (Room settings, a device's in-between updates) is PARTIAL.
- **How post-quantum protection lags.** Recorded traffic stays protected against a future quantum computer with no lag: every classical epoch after the Room's first FULL commit derives from the last post-quantum PSK through the key schedule, so breaking X25519 alone opens nothing. A removed device loses access at once, because the removal is FULL. What lags is healing after a device's keys are stolen: against an attacker with a quantum computer, the stolen device's keys stop working only at that device's next FULL update, so at most 7 days plus the time that device is offline; classically they stop at its next PARTIAL update.

### Estimates (N = leaves; download per member unless said)

| | Profile 3 at 256 | Profile 3 at 512 | Profile 4 at 512 | Profile 4 at 1,000 |
|---|---|---|---|---|
| Joiner download (both trees for profile 4) | 1.5 MB | about 3.1 MB | about 5.0 MB | about 9.7 MB |
| Routine update, populated tree | about 24 KB | about 26 KB | about 5 KB (PARTIAL) | about 5 KB |
| Add, remove or weekly refresh, populated tree | about 24 KB | about 26 KB | about 31 KB (FULL) | about 34 KB |
| Worst commit, right after a batch add | 313 KB | about 620 KB | about 660 KB | about 1.27 MB |
| Sender upload for one 200-byte message (per-device copies) | 265 KB | 531 KB | 531 KB | 1.04 MB |

What the combiner saves is the routine update: about 5 KB instead of about 26 KB at 512. It saves nothing on adds and removes (a FULL commit is slightly larger than a profile-3 commit), it makes joining about 60% larger because a joiner needs both trees, and it does not touch the worst case or the per-device upload. Core sends no periodic updates today (a Room commits for settings and membership), so with a weekly refresh per device a Room's commit traffic would be about the same as profile 3's.

### Moving to profile 4, and the downgrade rule

Profile 4 heals post-quantum later than profile 3, so it ranks below profile 3 within generation 2 and **a profile-3 Room never moves to it**: `Registry::migration_allowed` refuses the move as a move down (ADR-0281 rule 4), whatever its size. A classical Room may move up to profile 4 (generation 1 to 2) by the ADR-0286 migration: one ReInit commit into a new classical group carrying `om.group_profile` = 4 and `APQInfo`, plus a new post-quantum group seeded from the old group's resumption secret, whose first commit is FULL. A profile-4 Room may move up to profile 3 when it has at most 256 leaves. A Room that is meant to be large is created on profile 4.

### Size limit

With today's delivery, profile 4 lowers the limit rather than raising it: a Welcome carrying both trees (about 9.76 KB per leaf) fits one bucket only up to about **13 leaves**. With large frames carried outside the bucket (below), the proposed limit is the wire cap of 512 (ADR-0176 F-27), with two rules that keep the worst commit near the typical one: at most 16 adds in one commit, and a joiner's first commit is FULL so the post-quantum tree fills in.

## Decision (proposed)

1. **Do not build the combiner now.** It saves on a kind of commit OM does not send often, makes joining larger, depends on an expired draft that is being revised, and OpenMLS 0.10.0-rc.2 does not implement it, so OM would carry the pairing logic and the `APQInfo` checks alone.
2. **Fix what limits a Room first: frames larger than one bucket.** The open item ADR-0189 rule 1.6 and ADR-0176 F-27 already name: a Welcome or commit too large for a bucket is encrypted once, uploaded once to BlobStore, and each device gets a small sealed frame with its address and key. That lifts profile 3 past about 21 leaves and classical Rooms past about 35, and turns the sender's commit upload into one copy plus N−1 small frames.
3. **Then raise profile 3 toward the wire cap, measured.** With large frames, re-measure on a phone (V-022) a profile-3 limit of 512 with the two rules above; a raised limit is a new profile entry (ADR-0284 rule 6).
4. **The per-device copy of every message stays the cost that grows with the Room** (about 1 MB of upload per message at 1,000 leaves). Removing it means letting a Home fan a message out to the Room's devices, which tells that Home who is in the Room; that is a metadata trade-off for its own ADR, not part of this one.
5. **Revisit the combiner** if OM adds frequent updates for post-compromise healing, or when the draft is revised and implemented in OpenMLS.

## Consequences

- No change to profile 3, ADR-0284 or ADR-0306. ADR-0306's 256-leaf rule is correct but unreachable until large frames exist: a profile-3 Room stops at about 21 leaves, a classical one at about 35. The product's provisional cap is 32 member accounts, so a Room of several devices per member reaches these limits.
- If the operator wants larger Rooms, the next job is the large-frame design (decision 2), then a re-measured profile-3 limit (decision 3).
