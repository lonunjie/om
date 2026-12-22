# Design summary: identity_control_recovery

<!-- sources: b3e6a1f6d39785c1c48ef4d0d4911359639d230ec058d0be725224ebe1406809 -->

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
- It is one vote; alone it waits at least 24 h (72 h default) and any live controller vetoes. Each verifier times its own wait; no Home or clock shortens it. [RECOVERY_AND_BACKUP_POLICY §10.3; RECOVERY_AND_BACKUP_POLICY §Withholding-resistant activation]
- Identity, history and provider recovery use separate secrets. Backups restore history, never authority. [RECOVERY_AND_BACKUP_POLICY §2. Separate recovery targets; RECOVERY_AND_BACKUP_POLICY §8. History backup]
- The stored recovery record is advisory: keep its generation high-water mark and revalidate routes before use. [RECOVERY_AND_BACKUP_POLICY §10.2.1]
- Passkey-only recovery on the web is bound to that app site; keep offering a portable method. [RECOVERY_AND_BACKUP_POLICY §Distribution-bound passkey recovery]
- Contacts verify a recovery against their own pinned state; time is never carried in messages. [ADR-0190 §Decision]
- Changing a safety code is staged against one parent and needs the votes that parent requires; an old record's deletion does not prove the old code dead. [ADR-0227 §Decision]
