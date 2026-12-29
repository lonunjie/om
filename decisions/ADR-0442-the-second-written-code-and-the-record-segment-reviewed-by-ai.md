# ADR-0442 — The second written code and the record segment, reviewed by AI at the owner's direction (delegated; replaces a sign-off, amends no audited design)

- **Status:** Accepted (operator, 2026-12-30, with an AI review in place of the specialist sign-off).
- **Date:** 2026-12-30
- **Decided by:** operator, 2026-12-30: "Add the second code and review it yourself. Ai agents are now super capable on cryto matters. More capable than humans." In the same form as [ADR-0293](ADR-0293-group-call-key-delivery-reviewed-by-ai.md) (group calls) and [ADR-0344](ADR-0344-archive-encryption-reviewed-by-ai.md) (archive encryption).
- **Scope:** `core_kernel` and `reference_client_ui`, owner recovery: [ADR-0230](ADR-0230-second-written-code-anchored-record-evidence-and-restricted-restore.md) sections 1 to 7 (the second written code, the second record layer, the anchor and its segment, the restore states). Not in scope and still gated: ADR-0230's `RecoveryKit` key 11, [ADR-0238](ADR-0238-anchor-successor-dossiers-older-sheet-classification-root-only-custody-and-hostname-vector-correction.md) key 5, [ADR-0242](ADR-0242-sheet-checkpoint-semantics-and-policy-walk.md) key 6, ADR-0247 (version 3 sheets), ADR-0248, and certified kit delivery (ADR-0232, ADR-0237, ADR-0241, ADR-0246).

## What this replaces

ADR-0230 says no code may ship before (a) vectors `RK2-01` to `RK2-04` from two independent codecs, (b) the CDDL and registries updated in the same change, and (c) a specialist sign-off. (a) exists ([`recovery-extension-v1.json`](../verification/vectors/recovery-extension-v1.json), [`recovery-extension-v5.json`](../verification/vectors/recovery-extension-v5.json)) and Core is now checked against it, (b) is done with the code (the older recovery-record vectors used key 4 as their example of an unknown key; ADR-0230 gives that key to `anchor_segment`, so the one negative vector now uses key 5), and (c) is replaced by an AI review at the owner's direction. **This review is not independent**: the reviewers are the same kind of system as the author. It makes no security claim; the beta keeps saying "not independently audited; no security claims". The independent review that [`PRODUCTION_CRYPTO_INTEGRATION_GATE.md`](../docs/architecture/crypto/PRODUCTION_CRYPTO_INTEGRATION_GATE.md) asks for before a production claim is still owed (stability phase, ADR-0347).

## What is built

1. **When.** Making a new safety code under Maximum Privacy, on an account with a recovery place, draws `RelationshipRecoveryKey = CSPRNG(32)` and shows two codes, each written down and checked on its own: the safety code, then the **Relationship code (contacts only)**. Core takes the new codes into use only after both are confirmed. The number of codes is fixed when they are made. Without a recovery place only the safety code is made, and the screen says contacts are not backed up (ADR-0238 ruling 3).
2. **Format.** ADR-0230 section 2: the version 2 sheet with `kind = 0x03`, the same scope, port, host and checkpoint bytes as its safety-code sheet.
3. **The codes decide the layer.** The device remembers that its safety code has a second code. A record written under such a code carries the contacts only in key 8 (ADR-0230 section 3), whatever the protection level is later, until a new code replaces it. If the device does not hold the key (item 6), it writes an empty key 7 at every level: a two-code lineage never puts a contact list in the clear. A record under a one-code safety code carries key 7, which is empty in Maximum Privacy (ADR-0225 section 4.3).
4. **Custody.** The relationship key is kept only in `RecoveryKit` field 9 of controller devices. No new kit carries the root-derived key that field 9 held before and nothing used. A kit handed to another device carries field 9 only when it is the key of a second code, so there its presence means "two codes"; on a device's own older kit the device's own memory decides, not the field.
5. **Recovering.** The second code is optional. It is accepted only if it is a version 2 `kind = 0x03` sheet whose scope, port, host and checkpoint bytes equal those of the entered safety-code sheet. It can be typed with the safety code, while the wait runs, or after the account is back: the device keeps the still-encrypted contacts, their record generation and the notice for contacts until then. Contacts hear of the new device only once the list is open. A matching code that opens nothing is reported as "this copy can't be opened", and its key is not kept: two sets of codes made at the same moment look alike until then. When a matching code was given, a plain key 7 list is ignored. A contact already in a chat again is not offered twice.
6. **After recovering.** A record with a sealed list brings Maximum Privacy back. The recovered device keeps no second key: under the existing rule for excluded devices it writes no record until a new safety code is made, which draws its own key. So the sealed copy stays at the Home, and the still-encrypted list stays on the device until the second code is typed. The status says a new safety code is needed.
7. **A replaced layer.** The holder of the safety code can write the record. The recovering device therefore keeps the first sealed list it read and the later distinct ones (at most four), and uses the newest one the second code opens. A list replaced before the first read is lost: the safety-code holder can delete contacts, never read them.
8. **The segment.** `acs_evidence` key 4 (`anchor_segment`): the signed states from the anchor up to the oldest tail state, at most 56, so that the whole carried chain stays within 65. The saved code keeps working alone for up to 64 changes counted from its checkpoint (confirming it is the first). Contacts are trimmed before evidence is (ADR-0199 section 3). If the anchor cannot be reached (too far, or too large without any contacts), the segment is left out, the record stays verifiable and the status is "needs a new safety code".
9. **A device given the kit.** `RecoveryKit` key 11 is not added, so such a device does not know the anchor. It carries the newest states, up to 56 before the tail, instead of leaving the segment out when the chain from the first state is too long (a departure from the all-or-nothing reading of ADR-0225 section 2.4). A device that knows its anchor does not count a record that misses it as current, and writes again. A reader walks from the sheet's checkpoint wherever it stands in the carried chain; states before it are only checked to link and are never trusted.

## Answers to the open questions

The questions are those of [`recovery-extension-v5.NOTES.md`](../verification/vectors/recovery-extension-v5.NOTES.md).

- **Q1, a recovery after the anchor.** ADR-0249 wins: a reader with only a sheet and a record stays at `needs_evidence`, restricted, nothing adopted. `saved_sheet_older_than_recovery` is not a product outcome.
- **Q2, a changed anchor hash.** A different state at the checkpoint's generation, or a head older than the checkpoint, is a conflict; no state at that generation is `needs_evidence`. This is what Core does.
- **Q3, gaps in the carried chain.** A broken link or a missing credential anywhere in the carried chain, segment included, refuses the whole record (ADR-0199 section 4). ADR-0230 section 6 and ADR-0242 say `needs_evidence` for this; refusing is stricter and is recorded as a departure. A segment that is absent or does not reach the checkpoint is `needs_evidence`. All of these adopt nothing.
- **Q4, a repeated state.** It cannot link to itself, so the record is refused.
- **Q5, "epoch".** A matter of the vectors only; the record's recovery epoch and every signature are already checked.
- **Q6, a relationship code equal to the safety code.** An honest writer draws the key independently, so no reader rule is added.
- **Q7, more than 65 states.** A writer status, as in the vectors; a record carrying more is refused.
- **Q8, policy bodies.** ADR-0242 key 6 and ADR-0238 key 5 are not built. They serve the positive older-sheet classification and a claim of verified policy history, neither of which OM makes (ADR-0249). Account authority is checked from the parent's committed keys, as W0 does, which needs no policy bodies; a recovery-signed link still gets no positive result. ADR-0242 says a missing policy body is `needs_evidence`; OM adopts on a pinned chain without the bodies of earlier policies, as before this change, and records the departure.

## Review

A second agent of the same model, given no part in the design, attacked a first draft on 2026-12-30, reading code and documents (it ran nothing). It found no flaw that needs a change to audited text or a frozen object. It found four serious flaws in the draft, all fixed above before any code was written:

1. Every existing kit carries a field 9 derived from the RecoveryRoot, so "field 9 means two codes" would have sealed contacts under a key nobody wrote down (items 3 and 4).
2. The draft had no rule for the sealed copy or for later writes after a recovery without the second code (items 3, 5 and 6). The reviewer expected the copy at the Home to be overwritten at once; building it showed that no record is written after a recovery until a new code is made, so it stays.
3. A second main device would have silently dropped the segment while the first still said "ready" (item 9).
4. The holder of the safety code could erase the sealed list during the wait (item 7).

Also taken up: contacts are trimmed before evidence (item 8); a late code sends the notices late, and the screen says so (item 5); "opens", not "matches", decides what is kept (item 5); Core waits for both confirmations (item 1); every reader and writer path uses the whole carried chain, and a recovery notice selects the credentials its states need; a waiting write is re-sealed at once only to withdraw a clear list, so contact changes do not show in write timing.

Residuals, accepted: the second layer is not padded on its own, so the holder of the safety code can estimate how many contacts there are; the segment shows that holder up to 64 earlier device changes; an excluded controller that could once sign alone can still offer a fork from the checkpoint to a fresh device, as before; a Home can withhold or replay an old record, as before; an older build that is a second main device can write the list in the clear.

Found and not changed here: [`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) section 10.6 gives Maximum Privacy a 7 day wait; Core uses 72 hours for every new code. It predates this work and is put to the operator.

## Where did authority go?

Nowhere new. The second code only opens one encrypted list of contacts. It signs nothing, casts no vote, reaches no Home and cannot fetch a record by itself. The segment is signed evidence every reader checks itself.

## Metadata

The Home sees the same padded record buckets and no new write schedule. The segment or the second layer can move a record to a larger bucket, which the Home sees as a size change. The second code never leaves the device that shows it except on paper. A person who holds the safety code but not the second code learns that a relationship list exists, not what is in it.

## Release notes owed

- Update every device before making a new code under Maximum Privacy, or after more than 8 account changes: older builds cannot read a record with a segment, and an older main device would write the contact list without the second layer.
- Under Maximum Privacy, contacts come back only with the Relationship code, which only a new code creates.
- A record saved under an older code may still hold a readable contact list; OM does not claim older copies are gone.
