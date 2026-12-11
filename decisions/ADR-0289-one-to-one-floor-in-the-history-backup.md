# ADR-0289 — The 1:1 downgrade floor travels in the history backup (OMB-1 body version 3)

- **Status:** Delegated design decision (additive). Discharges ADR-0120 rule 2 for the shipped history backup.
- **Date:** 2026-12-11
- **Decided by:** crypto agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.")
- **Scope:** the body of the OMB-1 history backup (ADR-0184, ADR-0196), what a restore does with it, and the 1:1 floor check of ADR-0285 section 6. The OMB-1 header, sealing, key schedule and every other backup rule are unchanged.
- **Amends:** ADR-0184 (body key 7 and body version 3), ADR-0285 (the floor counts restored chats; no answer to a below-floor reset).
- **Builds on:** ADR-0120 rule 2 (K3), ADR-0126 (security_generation), ADR-0161 (ACS `minimum_crypto_profile`), ADR-0196 (body versioning pattern).

## Design sources read

The design gate for `backup.rs`, `state.rs` and `flows/reset.rs` named crypto_1to1, discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability and time_ordering_events, because those two shared files map to every domain that keeps state in them. Read in full: ADR-0120, ADR-0184, ADR-0196, ADR-0285, ONE_TO_ONE_SESSION_MANAGEMENT and RECOVERY_AND_BACKUP_POLICY (sections 1 to 10 and the verification rulings), and the "Downgrade floor" section of CRYPTOGRAPHY_AND_AGILITY. Not read for this change, because it touches none of their subjects (no discovery, delivery, relay, metadata or event change): the discovery_first_contact, metadata_privacy, relay_reachability and time_ordering_events documents, and the rest of the crypto_1to1 and identity_control_recovery documents.

## Context

ADR-0285 built the per-device 1:1 floor: the highest `security_generation` accepted from each contact device, which only rises, so that a second 1:1 profile cannot be downgraded. ADR-0120 rule 2 says the floor is not secret and is included in backups. The shipped backup (ADR-0184) restores history only, never a relationship, so ADR-0285 left the floor out of it. That leaves a gap once a second profile exists: a person who restores a backup on a new device and meets the same contact again by invitation (ADR-0184 rule 6) starts from no floor, and the first session could be offered at the old generation.

## Decision

1. **Body key 7.** Each chat in the body may carry key 7, `one_to_one_floor`: a list of one to 64 pairs `[device_id: bstr .size 16, generation: uint]`, device ids strictly ascending by bytes, each generation from 2 to 65535. Only entries above the baseline generation 1 are written, because a floor of 1 or less refuses nothing.
2. **Body version 3.** The body version is 3 when at least one chat carries key 7, otherwise 2 or 1 exactly as before (ADR-0196). A backup of a profile whose floors are all at the baseline, which is every profile today, is byte for byte what it was, and the committed vectors still hold. Readers accept versions 1, 2 and 3. Key 6 may appear in versions 2 and 3; key 7 only in version 3. Any other shape fails the whole body as `invalid_content`, and a build that predates this ADR refuses a version 3 body rather than restoring it without the floors.
3. **What is written.** A live relationship writes its recorded floor; a restored chat writes the floor it was restored with. Above 64 entries, the highest generations are kept (ties by device id), and the account head's `minimum_crypto_profile` still applies on top.
4. **Restore only raises.** Restoring merges each chat's floor by maximum: into the restored chat, and into a chat that is live on the device (which is otherwise left untouched, ADR-0184). A floor refuses lower sessions and grants nothing, so this moves no authority.
5. **The floor counts restored chats.** The floor for a contact device is the maximum of the relationship's record, the account head's minimum, and the floor of any restored chat with the same AccountID for that device. So a relationship started again by invitation keeps the floor the old one had.
6. **No answer to a below-floor reset.** A sender that receives a reset of reason 4 marks the named copies not delivered (ADR-0285 section 6) and sends no answer, because the answer would go on a session the reporter refuses, be reported again, and loop. The test of item 5 found this loop; it could not happen before, since no floor could rise above 1.

## Consequences

- A floor above what a build supports refuses that contact's sessions until the build is updated. That is the K3 intent (fail closed, never silently lower). Raising a floor through a crafted file needs the backup password.
- A person who deletes a restored chat also drops its floor; the account head's minimum still applies.
- Tests: `tests/backup.rs` (version 3 round trip, baseline floors leave versions 1 and 2 byte for byte, every malformed key 7 refused) and `tests/session_reset.rs` (a live chat gains only its floor, a floor never falls, a restored floor refuses a lower session from the same account and the sender ends with "not delivered" without a loop).
