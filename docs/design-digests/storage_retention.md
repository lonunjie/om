# Design summary: storage and retention

<!-- sources: 6e42904e1c1d71734e12a857053ac4e9e44617f691f57446becaec9a27c42e61 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Backup code needs the originals in full.

## Storage classes
- Keep apart: local database, delivery queue, hot sync, hot media blobs, cold archive, recovery store, backup snapshots; each may use a different provider. [STORAGE_AND_BLOB_ARCHITECTURE §Separate storage classes; ADR-0005]
- `StoragePool` mirrors full copies first; erasure coding is later. R2 is optional: a free Worker with SQLite Durable Object covers control state and a bounded temporary blob spool; no billable use without explicit permission. [STORAGE_AND_BLOB_ARCHITECTURE §StoragePool; STORAGE_AND_BLOB_ARCHITECTURE §Zero-payment personal bootstrap; STORAGE_AND_BLOB_ARCHITECTURE §Required tests]
- Online or LAN direct transfer is preferred; a local receipt is not provider durability. [STORAGE_AND_BLOB_ARCHITECTURE §Zero-payment personal bootstrap; ADR-0035]

## Blobs
- Content is encrypted on the client with a random key before upload; the BlobStore never sees plaintext or names ownership. [STORAGE_AND_BLOB_ARCHITECTURE §Blob model]
- BlobID is a stable random name for the ciphertext; integrity is `ciphertext_digest`; locations are mutable, authenticated `BlobLocationRecord`s. Moving copies the same ciphertext; re-encrypting means a new blob and event. [REACHABILITY_AND_OBJECT_REPAIR §3; STORAGE_AND_BLOB_ARCHITECTURE §Provider migration; ADR-0075]
- A location record is signed by an active, unquarantined device of the sender or a current member. [REACHABILITY_AND_OBJECT_REPAIR §4]
- Records form hash chains (version + previous hash); the effective one is the highest version with an eligible signer, then smallest hash, independent of arrival. The same applies to RelaySets. [REACHABILITY_AND_OBJECT_REPAIR §Hash-chain; ADR-0126]
- Conformance cases AT-01 to AT-07 (alternate store, tamper, repair, expiry, asset digest, LAN then mirror, branches) are normative. [STORAGE_AND_BLOB_ARCHITECTURE §CONFORMANCE-ATTACHMENTS]
- Large group Commits and Welcomes go through a BlobStore in sealed pieces (up to 16, 32 MiB). [ADR-0317 §Decision; ADR-0337 §Decision]

## Reachability
- Relay changes overlap old and new routes and send an authenticated update. If every known route, rendezvous and contact path is gone, manual rediscovery is required and the product says so; never publish private relay capabilities. [REACHABILITY_AND_OBJECT_REPAIR §2; REACHABILITY_AND_OBJECT_REPAIR §7]
- Repair never makes BlobIDs, AccountIDs or relationships globally queryable. [REACHABILITY_AND_OBJECT_REPAIR §6]

## Expiry
- Disappearing messages are retention, not DRM. The one interoperable timer is absolute `ConversationEvent.expiry`; `expires_after` can only delete earlier. Relays need not know it. [DISAPPEARING_MESSAGES_AND_RETENTION §2026-09-23 expiry resolution; ADR-0041; ADR-0126]
- On expiry: destroy attachment keys and locations, keep anti-resurrection tombstones, exclude from ordinary backup; an old device or backup must not revive content. [DISAPPEARING_MESSAGES_AND_RETENTION §5; DISAPPEARING_MESSAGES_AND_RETENTION §6]
- View-once is never backed up; expired content is never restored. [DISAPPEARING_MESSAGES_AND_RETENTION §4]

## Local data
- Every stored or derived artifact declares a class: Secret, Persistent, Recoverable, Ephemeral, DerivedCache, ViewOnce, Diagnostic, each with persistence and deletion rules. [LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS §1; ADR-0064]
- Deleting removes every derived copy: rows, search tokens, snippets, thumbnails, notification previews, temporary files, keys. Search indexes are per profile and encrypted. [LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS §2; LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS §3]
- Diagnostics are local, bounded, redacted before storing; never log content, keys, tokens, push URLs or full AccountIDs. Export is a user action with a summary first; nothing uploads silently. [LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS §5; LOCAL_DATA_LIFECYCLE_AND_DIAGNOSTICS §6]

## Backup and restore
- Backups restore history, never authority: current account state, revocations, floors and capabilities are reconciled first. [STORAGE_AND_BLOB_ARCHITECTURE §Restore invariant]
- A backup restores without the original vendor, with versioned encrypted manifests; the storage provider alone cannot get the keys. [STORAGE_AND_BLOB_ARCHITECTURE §Backup]
- Built file `OMB-1`: password-sealed (Argon2id, XChaCha20-Poly1305), built from an allow-list (history, plus the keys of channels this device writes or posts in; no account, device or session key, routes or control state; new fields are not exported unless listed). Import is all or nothing and gives read-only restored chats that cannot send. [ADR-0184 §Decision; ADR-0365 §Amendment 2026-12-23: channel keys in the sealed backup; ADR-0444 §Decision]
- A 1:1 downgrade floor travels in the backup (body version 3); restore only raises it. [ADR-0289 §Decision]
- 1:1 backups omit disappearing and view-once messages. [ADR-0318 §Decision]
