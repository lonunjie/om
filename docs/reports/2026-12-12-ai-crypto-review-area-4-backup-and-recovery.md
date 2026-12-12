# AI crypto review, area 4: backup, restore and recovery records

AI crypto review · 2026-12-12 · area 4 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit. The beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

### Read in full

- [AGENTS.md](../../AGENTS.md); the six domains the design gate names for `backup.rs`, `recovery_record.rs` and the recovery
  flows (crypto_1to1, discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability,
  time_ordering_events), read in full for area 1 the same day, and again for this area
  [`RECOVERY_AND_BACKUP_POLICY.md`](../architecture/identity/RECOVERY_AND_BACKUP_POLICY.md).
- ADR-0184 (the history backup file), ADR-0289 (the 1:1 floor in the backup).

### Read in part

- ADR-0199 (RecoveryRecord carriage and writer schedule: sections 3 to 6), ADR-0206 (relationship restore after owner
  recovery: the decision), the D73, D88 and D118 rows of [`2026-10-28-relay-status.md`](2026-10-28-relay-status.md).

### Required sources not read in full

ADR-0190, ADR-0200 to ADR-0205, ADR-0225, ADR-0230, ADR-0238, ADR-0241, ADR-0246 and ADR-0247 (recovery sheet, Home
RecoveryStore API, owner recovery evidence and carriage, key replacement, certified kit). Their rules were taken from the
code and its comments. Nothing below changes code, so no departure rests on them.

## Code reviewed

- `backup.rs` in full: header parsing and its order, cost bounds, key schedule, sealing and opening, the body allow-list
  (`collect`), the strict decoder, the floor entries of ADR-0289 and `apply_import`; `engine.rs` `backup_plan`,
  `export_history` and `import_history`.
- `recovery_record.rs`: generation arithmetic, key and capability derivation, envelope sealing and opening, the reader's
  cross-field checks (`verify`) and the freshness rule.
- `flows/recovery_writer.rs`: status and the exclusion rule in `maintain_recovery_record`.
- `flows/recovery_watch.rs`: staleness, interval credit, request and veto observation, the tick.
- `control.rs` `verify_recovery_successor` (steps 1 to 9).
- `recovery_sheet.rs` (layout and checks, from the module documentation); `packages/om-core-wasm/src/recovery-ticker.ts`.

## Findings

| ID | Severity | Status | Summary |
|---|---|---|---|
| F4-1 | Low (availability) | Open, recommendation | When every device is lost, the delay before a recovery takes effect counts only the time each verifier has OM open, so in practice it can take weeks |
| F4-2 | Note | Open, for the features work | When 1:1 disappearing messages are built, the backup must leave expiring and view-once content out or carry its expiry |
| F4-3 | Note | Accepted (designed) | A removed controller device keeps the recovery kit until the person replaces the recovery key |
| F4-4 | Note | Accepted (designed) | A backup file proves nothing about who wrote it |

### F4-1 (low, availability): the recovery delay counts only open-app time

**What happens.** A person who lost every device recovers with the recovery key alone. The policy says the recovery
then waits 72 hours (Recommended profile) so that a live device could veto it. Each verifier measures that wait itself
(ADR-0131). Core credits only monotonic time inside one boot session, and the web runtime starts a new session at every
profile open, lock, switch and at any gap of more than five ticks, such as a sleeping laptop or a background tab
(D73, D88, D118). So a verifying contact on the web credits only the hours it actually has OM open and unlocked. For a
contact who opens OM for a few minutes a day, 72 credited hours can take weeks or never arrive.

**Why it is not a security flaw.** It errs on the safe side: time never runs faster than real time, and a person who
still has one device co-signs and completes at once. The cost is that the common "lost my only phone" case, which default
recovery exists to fix ([`RECOVERY_AND_BACKUP_POLICY.md`](../architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) section 1), may not complete in a reasonable time.

**Recommendation.** Build what the audited design already allows instead of the stricter D73 reading: the ADR-0154 web
gap credit for the Recommended profile (credit wall-clock gaps between app sessions forward of a durable high-water
mark, then accept only after a final authenticated refresh shows no veto and no newer head), and a native platform
clock that survives the app being closed. Hardened and Maximum Privacy keep the strict rule. This needs an engineering
slice and an end-to-end test of a recovery that completes with verifiers that were mostly closed; it changes no wire
format.

### F4-2 (note): expiring content and the backup

Core has no expiring or view-once messages yet, so today's backup is correct. ADR-0184 rule 5 says that when they exist
the backup must leave view-once content out and carry expiry (ADR-0129). The 1:1 disappearing messages now planned in
the features work must change `backup::collect` and the body version in the same change; otherwise a backup would keep
a disappearing message forever.

### F4-3 (note, accepted): a removed device keeps the recovery kit

Every controller device holds the RecoveryKit (read and write capability and record key, ADR-0199 section 5). A device
that is removed, for example a stolen phone, keeps its copy. Until the person replaces the recovery key it can read the
record's provider and relationship metadata, overwrite the record with an older one or delete it. That would make a later
recovery from the record fail or start over. It cannot start or sign a recovery and cannot make a newer head. Core already
handles this: when any controller that could have received the current kit is no longer live, the writer stops and
Settings shows "Recovery needs a new safety code" (`paused_for_exclusion`), and replacing the key moves the record to new
capabilities and deletes the old one. This is sound; the remaining window is the time until the person acts.

### F4-4 (note, accepted): a backup proves nothing about authorship

The backup is sealed with a password but not signed. Someone who hands over a backup file and its password can make
fabricated conversations appear as restored history. ADR-0184 rule 6 accepts this, restored chats are read-only and have no
keys, and the app already says "OM cannot check that they are genuine".

## What was checked and found sound

- **Backup file.** The header is parsed in a fixed order before any key work; the Argon2id cost is bounded in both
  directions (64 MiB and 3 passes minimum, 256 MiB, 10 passes and 4 lanes maximum), so a crafted header can neither weaken
  the password hashing nor ask for gigabytes. The whole 84-byte header is the AEAD's associated data, so changing any
  header byte fails. Salt and nonce are fresh from Core's CSPRNG per file, and XChaCha20-Poly1305's 24-byte nonce makes
  random nonces safe. The 16-byte key check gives an attacker nothing beyond what the AEAD tag already gives (one Argon2id
  run per guess). Key material is zeroized after use.
- **What a backup holds.** The body is an allow-list of display fields; no key, route, outbox, ratchet or request state
  can leak by a new field. Deleted messages and group lane events are left out.
- **Restore.** All or nothing: the file is opened and the whole body decoded and checked before one staged transaction.
  The decoder refuses unknown versions, wrong types, duplicate ids, control characters, oversize text and every malformed
  floor entry. A restore never replaces a live chat or an existing restored message, and the only thing it changes in a
  live chat is to raise its 1:1 floor, which refuses older sessions and grants nothing (ADR-0289).
- **RecoveryRecord.** Separate read and write capabilities, a record key and a locator, each derived with its own label
  and bound to the scope; the AEAD's associated data binds scope and locator; plaintext padded to four size buckets. The
  reader checks the head against key 4, the tail links, one account, the exact credential set, the policy hash and the
  generation shift before using anything, and the result stays advisory. Freshness: a lower generation is stale and the
  same generation with different content is refused as equivocation.
- **Recovery activation.** A request is bound to the account, the recovery epoch, the exact parent state and a target
  device that is not enrolled, quarantined, revoked or holding a credential, and it goes stale as soon as the head moves.
  The delay is this verifier's own monotonic credit from its first observation; a reading that runs backwards or a new
  session credits nothing, and a tracked request's interval is never reset. Only a valid veto by a live controller of
  that head, for that request digest and epoch, counts, and a counted veto is final. `verify_recovery_successor` requires
  the recovery signature, the exact requested credential, the sole-controller shape with every earlier device revoked, a
  policy rotated to the next epoch with the same rules, and never resolves a safety freeze.
- **Recovery sheet.** A 256-bit random root from the CSPRNG, a 4-byte checksum over the whole string and per-line checks,
  and types that redact the root from debug output and wipe it on drop.
