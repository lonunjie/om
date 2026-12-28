# ADR-0425 — The Beacon keeps the storage pool's objects in the owner's bucket

- **Status:** Accepted
- **Date:** 2026-12-29
- **Decided by:** operator delegation (Majal, 2026-12-28: "Let's prioritize groups over 512 devices, and storage pool").
- **Scope:** `provider_reference`.
- **Builds on:** [ADR-0419](ADR-0419-the-storage-pool-file-list-and-keys.md) decisions 6 and 8 (R2 in the person's own
  Cloudflare account, reached through their own Beacon; a cap below the free allowance),
  [ADR-0422](ADR-0422-a-large-file-sent-in-pieces.md) section 4.

## Problem

The blob spool is temporary: nothing in it lives past 14 days. A kept file needs a place that does not expire.

## Decision

1. **A second, kept area in the same bucket,** served under `/v1/pool` (home-api section 11, feature `om.pool.v1`),
   only where the owner bound `OM_STORE`. Names are the pool's own: a list per writing device and a sealed piece per
   BlobID. A new device lists them to find its files.
2. **Owner admission only,** the main secret's or a device's. A guest never reaches the pool.
3. **The two areas share R2's free 10 GB,** so the temporary spool on R2 is now capped at 2 GiB (ADR-0422 had 8 GiB)
   and the pool at 7 GiB. Past a cap a store is refused; nothing is deleted to make room.
4. **The app holds no new keys** for this: it uses the admission it already has.

## Limits

The Beacon counts only what OM wrote. Other use of the same Cloudflare account's R2 can still cost money, and that is
the owner's. No release binds the bucket yet, and no app button creates it.

## Where did authority go?

Nowhere. The Beacon keeps sealed bytes it cannot read, and can only lose or withhold them.
