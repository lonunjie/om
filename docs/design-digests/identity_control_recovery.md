# Design summary: identity_control_recovery

<!-- sources: bec50f2928d301961a5018015a6425ac6d82d50b82450baf5548d4cc2a134df7 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Code that authorizes account changes or recovery reads the originals in full. These lines are what neighbouring work must not break.

## Identity
- AccountID is 256 random bits: no key, provider or name inside; never a relay address or a directory field. Phone, email, username, photo, domain are never identity. [IDENTITY_PROTOCOL §Core protocol objects; IDENTITY_PROTOCOL §Frozen invariants]
- Reused or recycled aliases inherit no trust; a same number or name never replaces a contact. [IDENTITY_CONTINUITY §Phone numbers are recyclable aliases]
- Accounts are passwordless and device-first; IdentityProfiles are local and never linked publicly. [IDENTITY_PROTOCOL §Local IdentityProfile is not a protocol identity; ADR-0002]
- Stable account is bound only after both sides verify the intro identity binding (`ACTIVE`). [IDENTITY_PROTOCOL §First-contact binding state]
- Names, avatars and mutual contacts are hints: no global trust score, no single `verified` flag; say what was verified. [IDENTITY_DISCOVERY_VERIFICATION §Core rule: discovery is not authentication; IDENTITY_DISCOVERY_VERIFICATION §Verification should state WHAT was verified]
- Warn on confusable names; keep bot and bridge markers visible. [IDENTIFIER_SPOOFING_AND_DISPLAY §CONFORMANCE-IDENTIFIER-SPOOFING]

## Authority
- Only AccountControlState, a hash chain judged by the parent state, grants authority: never a provider, timestamp, larger number, chat event, CRDT or backup. [ACCOUNT_CONTINUITY_AND_CONTROL §2. AccountControlState]
- Who may sign each change comes from one table and policy file; do not write a second. Linking is not control; promotion is constitutional. [ACCOUNT_CONTINUITY_AND_CONTROL §4.1; ADR-0137 §Decision]
- A removed DeviceID never returns; hardware enrolls fresh. Concurrent control changes freeze or fork; never pick silently. [ACCOUNT_CONTINUITY_AND_CONTROL §4.1; ACCOUNT_CONTINUITY_AND_CONTROL §8. Fork handling]
- Every new device is announced on the others. [ACCOUNT_CONTINUITY_AND_CONTROL §12]
- "Moved" is shown only from a valid AccountRetirement; retirement is terminal and others keep their copies. [ACCOUNT_LIFECYCLE_RETIREMENT_AND_LEGACY §2. AccountRetirement; ADR-0127]

## Recovery
- On by default; turning it off is explicit and confirmed. [RECOVERY_AND_BACKUP_POLICY §1. Product rule; ADR-0111]
- It is one vote; alone it waits at least 24 h (72 h default) and any live controller vetoes. Each verifier times its own wait; no Home or clock shortens it. A web verifier also counts closed time, on every level and only with a final veto-board check; its own Beacon's clock limits that and never adds. [RECOVERY_AND_BACKUP_POLICY §10.3; RECOVERY_AND_BACKUP_POLICY §Withholding-resistant activation; ADR-0449 §Decision]
- Identity, history and provider recovery use separate secrets. Backups restore history, never authority. [RECOVERY_AND_BACKUP_POLICY §2. Separate recovery targets; RECOVERY_AND_BACKUP_POLICY §8. History backup]
- The stored recovery record is advisory: keep its generation high-water mark and revalidate routes before use. [RECOVERY_AND_BACKUP_POLICY §10.2.1]
- Passkey-only recovery on the web is bound to that app site; keep offering a portable method. [RECOVERY_AND_BACKUP_POLICY §Distribution-bound passkey recovery]
- Contacts verify a recovery against their own pinned state; time is never carried in messages. [ADR-0190 §Decision]
- Changing a safety code is staged against one parent and needs the votes that parent requires; an old record's deletion does not prove the old code dead. [ADR-0227 §Decision]

## Recovery record, kit and Home (ADR-0199 to ADR-0234)
- The record carries the signed head (and at most 8 earlier states), so there is no Home read of account state; it authorizes nothing. It is padded to one of four sizes, up to about 1 MiB. [ADR-0199 §Decision]
- `record_generation` is `(acs_generation << 20) | refresh`: slot 0 only for the device that authored the change, later slots only for the steward (lowest DeviceID among live controllers). A new ACS head stages its sealed record in the same transaction; retries send identical bytes, never re-sealed. [ADR-0199 §Decision]
- The RecoveryKit can write the record but never recover: DeviceVault only, never in a backup, log or Home. Status is not "on" until the newest head has an acknowledged record; a main device that does not write reads and verifies it first. [ADR-0199 §Decision; ADR-0375 §Decision]
- A version 2 sheet verifies forward from its saved checkpoint, not from genesis; a chain crossing a later recovery link leaves a fresh device restricted. Record floors are per scope and record locator, so one lineage never lowers another. [ADR-0225 §Decision]
- Maximum Privacy: the relationship key is independent of the RecoveryRoot, shown as a second code (not built); until it exists the snapshot is written empty. The `anchor_segment` of the same decision is not built and is gated by ADR-0230, so a saved code stops working alone after 9 account changes and the status asks for a new one. [ADR-0225 §Decision; ADR-0225 §Amendment 2026-12-24]
- A new, empty device joins after a recovery with the code alone by crediting its wait like a first contact; no device that holds anything of an account ever does (ADR-0450). A second main device is refused while recovery needs a new safety code. [ADR-0225 §Amendment 2026-12-24; ADR-0374; ADR-0450 §Decision]
- The recovery inbox and its capability belong to a recovery epoch, renewed at least every 30 days; a refused registration shows needs attention, remedied by a new safety code. An open request is re-sent at least every 4 days; refreshing an open request never changes the signed request or any verifier's timer. [ADR-0226 §Decision]
- A veto board returning 8 or more entries is incomplete evidence, never "no veto"; controller-capability and public posts have separate capacity and hourly limits. [ADR-0226 §Decision; ADR-0234 §Ruling]
- A kit certified by the recovery method reaches another main device over their own session; only eligible main devices receive it, ACK only after the vault write, debt durable; never for a policy a recovery brought in. [ADR-0451 §What is built]
- Before a record is written or an inbox registered, the Home must advertise the kit's certified scope; otherwise nothing is sent and the status asks for attention. [ADR-0459 §What is built]
- A second main device's vote for a new safety code is built behind a Core feature that production builds refuse; it stays off until the specialist sign-off, so shipped builds still refuse the replacement. [ADR-0459 §Replacing the safety code with two main devices: built, switched off; ADR-0236 §Gate]
- The kit is sent as in-session kinds 29 and 30, the certified form as object type 77 (kind 19 is the session reset answer). [ADR-0451 §What is built; ADR-0285 §Decision]
