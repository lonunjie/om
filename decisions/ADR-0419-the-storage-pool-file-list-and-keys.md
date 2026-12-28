# ADR-0419 — The storage pool: how the file list and its keys survive losing every device

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** operator delegation (Majal, 2026-12-28: "Let's prioritize groups over 512 devices, and storage pool").
- **Scope:** `core_kernel`, `provider_reference`, `reference_client_ui`. Nothing is built by this ADR.
- **Builds on:** [`STORAGE_AND_BLOB_ARCHITECTURE.md`](../docs/architecture/storage/STORAGE_AND_BLOB_ARCHITECTURE.md)
  (StoragePool, client-side encryption, stable BlobID, full-copy mirroring first, no billable use without permission),
  [`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) sections 2, 8 and 10.1
  (history recovery has its own key; "separate secrets, one convenient custodian"; backups never restore authority).
  Ideas and analysis behind it: [`STORAGE_POOL_NOTES_20261228.md`](../docs/research/STORAGE_POOL_NOTES_20261228.md).
- **Does not change:** the recovery record, the RecoveryKit, the attachment reference, the backup file or any other frozen
  object.

## Problem

Files kept in a person's own stores are sealed. If the only copy of the list of files and of their keys is on their
devices, losing every device turns the stored copies into noise.

## Decision

1. **One key for the files, and nothing else.** The pool has a random 256-bit **PoolKey**. It is not derived from any
   account, device or recovery key, and it grants no authority. The person's devices hold it as a secret.
2. **The list lives in the stores, sealed.** Each device writes its own **file list** object into every store: the files
   it added (name, type, size, date, and per piece the BlobID, size, digest and content key), the files it removed, the
   stores that hold each piece, and a description of each store without its credentials. It is sealed under a key derived
   from the PoolKey, padded to a size bucket, and numbered by a generation that only its writer advances. A reader takes
   the union of every device's list; a removal wins over an addition, so no order of arrival can bring a removed file
   back. One writer per object means no store needs locking or compare-and-swap.
3. **The key travels with the list, locked.** Each list object carries **key slots**, each the PoolKey sealed under a key
   derived from one secret, with its own domain-separated label and the pool's random ID:
   - **Recovery key (the default).** The person enters their recovery key once when they turn the pool on (OM checks it
     against the account's recovery policy, so a typing mistake is refused), and OM adds the slot again by itself
     whenever it makes a new recovery key. The recovery key is used and dropped, never stored. One secret to keep, as the
     recovery design intends.
   - **Files code**, when the person has no recovery key or keeps recovery off: a random 256-bit code shown once, in the
     same printed form as a recovery key.
   Never a password the person chooses: the store's provider holds the slot and could guess it at leisure.
4. **Getting the files back.** On a new device the person signs into one store (their Cloudflare account, or the storage
   keys they kept) and enters the recovery key or files code. OM opens a slot, reads the lists and has every file. This
   needs no surviving device and does not wait for account recovery: it restores files, never authority. Someone who has
   both the recovery key and access to a store can read the files; either one alone cannot.
5. **Two copies.** The default target is two copies of every kept file, in places that can fail separately. No striping
   and no erasure coding. A device's copy counts only when the person keeps files on that device, not when it is a cache.
   The screen says how safe a file is ("2 copies" or "only 1 copy"); it never says safe for one.
6. **No billable use without permission.** A store is used only after the person adds it. Before anything that can cost
   money, OM says so (for R2: "Cloudflare may ask for a payment card"). Each store has a cap, by default below its free
   allowance where it has one, and OM never writes past it or deletes to make room on its own. Storage classes with
   minimum-storage or retrieval fees are not used.
7. **Never in the pool:** view-once content, anything with a disappearing timer, and deleted content. Removing a file
   records the removal and deletes its objects from each store that can be reached.
8. **Stores, in this order:** R2 in the person's own Cloudflare account, reached through their own Beacon so that the app
   holds no new keys; then S3-compatible storage, including a NAS, with its keys kept on the device as secrets. Both
   behind one `BlobStore` interface; the sealed bytes are identical everywhere.

## Limits, said plainly

- A store can delete, withhold or serve an older list. A device that remembers a newer generation notices; a person who
  lost every device cannot. A second store is the protection.
- A provider sees the account, the number and sizes of objects, times and network addresses.
- Losing both the recovery key (or files code) and every device loses the files.
- The recovery slot's derivation is new and has had no independent review.

## Not decided here

Google Drive; splitting or erasure coding; desktop and Android as pool members with selective sync; clean-up of old
files on a device; restoring store credentials from the recovery record.

## Where did authority go?

Nowhere. A store holds sealed bytes it cannot read and can only lose or withhold them. The PoolKey opens files and
nothing else.
