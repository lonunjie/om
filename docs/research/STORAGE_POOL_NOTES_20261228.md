# Storage pool: notes to revisit (2026-12-28)

**Notes, not a decision.** Nothing here is accepted, designed beyond what the architecture already says, or built. Build
nothing from it without a design step and the operator's yes.

Design sources read for these notes: [`STORAGE_AND_BLOB_ARCHITECTURE.md`](../architecture/storage/STORAGE_AND_BLOB_ARCHITECTURE.md).
The other storage documents and ADRs were not read.

## The founder's ideas (2026-12-28)

- Videos are large. People own their files; should those upload to personal storage?
- One pool from local storage and cloud stores (Google Drive, S3-compatible such as R2, a NAS), in the manner of RAID 5/6.
  Files are linked from those stores, not held on the Beacon.
- People choose a limit per store (for example 10 GB of Drive, 1 TB of a NAS, or percentages), with sane, secure defaults
  for those who will not think about it.
- Local devices count too: phones often have hundreds of GB free, desktops more. Devices should sync, Syncthing or Resilio
  style but selectively, and be part of the pool.
- Clean-up: optional pruning of old messages, triggered by date or size.
- Telegram and Messenger feel unlimited. How do the economics work, and how should ease be balanced with data sovereignty?
- One store gives one layout. With two, people choose mirror or stripe. The pool behaves like a ZFS pool: add and remove,
  the person need not know, and OM keeps the storage safe and reachable. Suggest services to sign up for.
- Everything is encrypted, so services see only encrypted chunks. Reliability checks tier the stores. Hot, warm, cold and
  ice storage by use and media type, as Google Photos may do.

## What exists

- [`STORAGE_AND_BLOB_ARCHITECTURE.md`](../architecture/storage/STORAGE_AND_BLOB_ARCHITECTURE.md): StoragePool (hot media,
  archive, backup, recovery), full-copy mirroring first, erasure coding later, client-side encryption, a stable BlobID with a
  ciphertext digest and replaceable locators, provider migration, and a zero-budget default (no billable use without
  permission). Designed only: no Drive, S3 or NAS adapter was found.
- Built: a temporary spool on the Beacon (4 MiB per file, 32 MiB, 64 files); 16 MiB at most per file (above 4 MiB it goes
  directly, with both people online); devices keep up to 64 MiB of opened files and can hand them back to the person's
  other devices.

## Analysis and recommendations

1. Promise copies, not RAID levels. Default rule: every kept file is in 2 places that can fail separately. Show
   "Safe: 2 copies" or "Only on this phone". RAID names stay under Advanced.
2. No striping (RAID 0): losing either store loses everything. To gain space, place whole files on different stores
   (spanning) and label them as one copy.
3. Erasure coding needs 3 or more stores (2+1); a RAID 6 style needs 6 (4+2) to be worth it. Later, as the design says.
4. ZFS is the right feel (add, remove, scrub, repair) but not the right model: members are slow, far away, often offline and
   run by others. git-annex or Tahoe-LAFS are closer: encrypted content-addressed pieces, a manifest, a placement policy,
   background checks and repair. Removing a store means draining it first, then forgetting it.
5. Sync is not backup. Deletes spread. This needs a trash window and versions, and "remove from this device" must differ
   from "delete".
6. The manifest and keys must survive the loss of every device: keep an encrypted manifest in the pool and tie it to OM
   recovery. Without this the cloud copies are unreadable. Design this first.
7. Phones are weak pool members: asleep, on mobile data, lost or replaced. Count a phone's copy as a cache unless it was seen
   recently; by default repair only on Wi-Fi while charging.
8. A web app cannot be a serious member. Chromium lets one site use up to about 60% of the disk and storage can be made
   persistent, but it is not a background sync engine (inference). Large local membership and LAN sync need the Android app
   and a desktop app.
9. Keep at least one member that is always reachable (a NAS or cloud store), otherwise a recipient cannot fetch while the
   sender's devices sleep. Recipients keep their own copy in their own pool: that is what owning it means, and it limits
   what deletion can promise.
10. Encrypted does not mean invisible: providers see the account, sizes, timing and network address, and can rate-limit or
    close accounts. Fixed-size pieces and padding reduce what sizes leak. Never depend on one provider.
11. Reliability checks: verify digests on a sample, track failures and last-seen times, downgrade a weak store and copy its
    pieces elsewhere before it dies. Tell the person only when safety falls below the target.
12. Tiers: three words in the engine and one screen for people. On this device (recent files, thumbnails always), in your
    pool, archive (cheap and slow; watch minimum-storage and retrieval fees). Skip cloud "ice" classes at first: they add
    cost traps. What Google Photos visibly offers is "free up space" plus a quota, not a tier the person picks.
13. Pruning: triggers by age or size, per chat and per type, largest videos first. The default is to offload (remove the
    local copy only when the pool holds 2), never to delete. Starred items stay. Only the person's own copies change;
    disappearing messages keep their own rules.
14. Big videos: split into pieces that can resume, stream while downloading, and optionally send a smaller copy with the
    original on request.

## Economics and balance

Figures from public reporting and pricing pages as of 2026-12-28; check them again before relying on them.

- Telegram: its founder said 2024 revenue passed 1 billion US dollars and the company was profitable, from Premium (12
  million subscribers), ads shared with channel owners and business features (TechCrunch, 2024-12-23). Its cloud chats are
  not end-to-end encrypted, so it holds the files and can deduplicate them (inference).
- Meta earns mainly from ads. Messenger chats have been end-to-end encrypted by default since December 2023, so storage is
  better seen as a cost of keeping people on the service (inference).
- Google ended unlimited free photo storage on 2021-06-01 (a shared 15 GB quota since): unlimited free storage does not tend
  to last.
- OM cannot and should not offer free unlimited storage. Offer instead: it works with no setup (devices and Beacon); one tap
  adds what people already have; a nudge only when space runs out or a file has one copy; export at any time. Cloudflare R2
  lists 10 GB free with free egress; turning it on may ask for a payment card (not confirmed).
- Suggested services: no affiliate money and no paid ranking without clear disclosure. OM's line is that no company in the
  middle earns from users.
- Order of work: (0) manifest, keys and recovery design; (1) large files in pieces; (2) R2 on the person's own Cloudflare
  account; (3) S3-compatible stores, including NAS; (4) Google Drive; (5) desktop and Android as pool members with
  selective sync; (6) pruning; (7) erasure coding.
