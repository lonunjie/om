# ADR-0451 — The recovery kit reaches another main device, reviewed by AI at the owner's direction

- **Status:** Accepted (operator, 2026-12-30, with an AI review in place of the specialist sign-off).
- **Date:** 2026-12-30
- **Decided by:** operator, 2026-12-30: build repeatable kit delivery after an AI review, in the form of [ADR-0443](ADR-0443-the-second-written-code-and-the-record-segment-reviewed-by-ai.md). **The review is not independent** and makes no security claim; the beta keeps saying "not independently audited; no security claims". The independent review is still owed (stability phase, ADR-0347).
- **Scope:** `core_kernel`: [ADR-0232](ADR-0232-authenticated-repeatable-recoverykit-delivery-to-eligible-controllers.md), [ADR-0237](ADR-0237-recoverykit-place-binding-signed-by-the-recovery-method-and-current-policy-carriage.md), [ADR-0241](ADR-0241-certified-recoverykit-size-and-delivery.md) and [ADR-0246](ADR-0246-certified-kit-bound-and-frozen-object-registry.md), as changed below. Not in scope: `RecoveryKit` key 11 (the anchor), a quorum code replacement (ADR-0227 section 2), Home moves.

## What is built

1. **Certified kit.** At account creation and at a code replacement, while the RecoveryRoot is in memory, the recovery method signs the kit's place (ADR-0237 section 1). The result is object type **77** `CertifiedRecoveryKit`, at most 8,192 bytes. ADR-0246 named type 47; that number went to `ServicePrincipal` since. Type 38 is unchanged and is never accepted over the session.
2. **The signature also covers the secrets** (added by the review): a digest of the write capability, record key, inbox capability and relationship key is key 8 of the place binding. Without it a main device could send a validly certified kit with a wrong inbox capability and stop the other one from vetoing.
3. **Carriage.** In-session kinds **29** and **30** (version 2), only between an account's own main devices. The CDDL is in [`recovery-record.cddl`](../spec/cddl/recovery-record.cddl).
4. **Debt.** A main device with a certified, saved kit owes it to each other non-quarantined main device. Retries start at seconds and grow to 6 hours. It ends on the matching acknowledgement or when the target stops being a main device. After 30 days the recovery status shows "needs attention"; the debt stays.
5. **Admission.** The receiver checks both devices in its own unforked head, the policy body against the head's commitment, the digest and the signed place. The same bytes are answered again. A held kit certified for the same policy is never replaced by different bytes. Anything older is replaced, and the old recovery inbox keeps being drained.
6. **Never after a recovery.** No certificate is made for the post-recovery kit, and neither side acts on a policy that a recovery-signed state brought in: the used code, and the record keys derived from it, may be held by earlier devices.
7. **Promotion.** A certified kit is not put in the 4,112-byte ceremony slot; it follows over the session. A main device is not added while a recovery request is waiting, because it could not veto until it has the kit.

## Departures

- ADR-0237 asks to check the Home's advertised scope before using the place. It was not built here; [ADR-0459](ADR-0459-the-beacon-is-asked-for-the-certified-place-before-the-recovery-kit-uses-it.md) builds it.
- ADR-0232 words the month-old warning as "main device needs setup"; the existing "needs attention" status is shown. No screen changed.
- The vectors are [`recovery-kit-delivery-v1.json`](../verification/vectors/recovery-kit-delivery-v1.json) (Python encoder and Core, sharing the signature primitive). They replace `KITS-01` to `KITS4-04` as admission evidence: those are offline fixtures with other kind numbers, type numbers and no secrets digest.

## Review

A second agent of the same model, given no part in the design, attacked the draft on 2026-12-30 by reading (it ran nothing). One finding was serious (item 2), fixed before building. Taken up: a device waiting out its own recovery could have joined by link (ADR-0450); identical kits must stay identical (no stripping of field 9 on a certified kit); replacement follows the policy, not the epoch number; the old inbox is retired from stored state; no certificate after a recovery; promotion refused during a waiting request; queued copies withdrawn when a target stops being eligible.

## Residuals, accepted

- A second code replacement with two main devices still cannot be approved, so today delivery covers a main device that was promoted before the kit could be handed over, or whose promotion reply was lost.
- A device given the kit does not know the sheet's anchor (ADR-0443 item 9).
- A copy already queued at a Home cannot be recalled; it is sealed to a device that was eligible when it was sent.
- A compromised main device still holds the kit and can damage the record, as before.
- Accounts whose kit predates this build have no certificate: a new safety code makes one.

## Where did authority go?

Nowhere new. A kit gives access to the record and the inbox, never a vote or a recovery signature. The recovery method signs where the record is; the account's own head says who may receive.

## Release notes owed

Update all main devices together: an older build cannot read a certified kit or take it over the session, and could not open an account made or re-keyed by this build as its second main device.
