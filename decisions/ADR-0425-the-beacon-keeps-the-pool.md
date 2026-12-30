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
the owner's. No release binds the bucket yet, and no app button creates it (until the amendment below).

## Where did authority go?

Nowhere. The Beacon keeps sealed bytes it cannot read, and can only lose or withhold them.

## Amendment 2026-12-30: a button makes the bucket

The operator asked for the button (2026-12-30).

1. **Settings > Your Beacon > More, "Keep files on your Beacon"**, shown only on a Beacon that runs the newest signed release
   and does not advertise `om.pool.v1`. A short sign-in makes the bucket `om-files-<script>` in the person's own account and
   puts the same release back with it bound as `OM_STORE`. A bucket already bound is left as it is; updates keep the binding.
2. **Never asked for at first setup** (ADR-0186: R2 stays optional). Only this card's sign-in asks for the R2 permission, and it
   asks for nothing about calls. The permission covers every bucket in the account, and the card says so.
3. **Nothing billable is turned on by OM.** Where the account has no R2 (it may want a payment card), nothing changes and the
   person is told. The card says Cloudflare may ask for one, and what happens past the free 10 GB.
4. **Off in a build** unless `VITE_OM_CF_OAUTH_STORAGE_SCOPES` is set, which needs OM's OAuth client to list the R2 write
   permission first. It is unset today, so the card is not shown.
5. The setup pass-through gains one call: create a bucket (`POST /accounts/{id}/r2/buckets`). Nothing reads or deletes one.

Not tried against a live Cloudflare account. Removing a Beacon does not delete the bucket or its files.

## Amendment 2026-12-30 (second): asked for by default, never required

The operator, the same day: "R2 permissios, we can add it. Not required, right? But turned on by default."

1. **The permission is on OM's OAuth client as an optional scope** (`workers-r2.write`, "Workers R2 Storage Write"), and the web
   build sets it. This replaces points 2 and 4 above.
2. **Setup and update ask for it** beside the others and bind the bucket where it is given. A repair, the calls card and removal
   do not ask. The setup's permission text says so and that the person can switch it off on Cloudflare's screen.
3. **Never required.** Declined, or an account without R2: the Beacon is made or updated without it and nothing is said then.
   The card in Settings stays for later, and says why when the account gives no bucket. An upload refused with the bucket in it
   is tried once without.
4. **Temporary files move too:** where the bucket is bound, the 14-day spool also uses it (cap 2 GiB, decision 3).

Seen on Cloudflare's own screen (2026-12-30): the optional permissions can be switched off, and it then lists only the
two required ones. Not tried: an account without R2, or a whole sign-in with a real grant.
