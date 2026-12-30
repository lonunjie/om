# ADR-0450 — A new, empty device links after a recovery made with the safety code alone

- **Status:** Accepted (operator, 2026-12-30: option B of [ADR-0374](ADR-0374-linking-a-device-after-a-recovery.md) section 4, "after my AI review").
- **Date:** 2026-12-30
- **Decided by:** operator, 2026-12-30, with an AI review in place of the security review ADR-0374 asked for. That review is **not independent** and makes no security claim; the beta keeps saying "not independently audited; no security claims".
- **Class:** `additive_noncritical_extension`. No frozen object, label or wire field changes.
- **Amends:** ADR-0374 sections 2 to 4. **Departs from:** [`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) and [`ACCOUNT_CONTINUITY_AND_CONTROL.md`](../docs/architecture/identity/ACCOUNT_CONTINUITY_AND_CONTROL.md), where every verifier that did not watch a request treats it as pending, and from ADR-0203 section 3 (the recipient's own check), for this one case only.

## Decision

1. A new device that holds nothing of any account treats the approval's recovery evidence like a first contact (ADR-0190 ruling 1): each recovery link replays with its own policy's delay as its interval. It does so only when the chain does not verify without it, so a recovery that a surviving controller co-signed is still recorded with no waiting time.
2. "Holds nothing" is checked twice. The request needs no device, no account chain, no pending link and no recovery of its own under way. Before adopting, the chain, checkpoint, recovery links and relationships are still empty and no recovery is under way. A device that waits out its own recovery therefore keeps waiting.
3. Everything else is checked as before: every entry against the signed chain, nothing missing, repeated or unrelated, at most four links, a chain from the first state, and the code comparison on both screens (ADR-0192).
4. The approving device runs the same check, so the old refusal for a code-only recovery is gone. A chain a new device cannot check for another reason is still refused (`policy_denied`).
5. This rule is only for linking. Contacts, sibling devices and recovering devices keep their own waiting rules. A second main device is still refused until a used code is replaced (ADR-0374 amendment).

## Residual, accepted

Someone who holds the safety code can build a recovered state and ask a person to link an empty device to it. That device would show the real account, where it refused before. The person must still use the attacker's link and confirm the code comparison. Contacts who hold the real state, and devices that already have the account, are not affected.

## Where did authority go?

To nothing new. The person who compares the codes joins an empty device to the account their other device holds.

## Release note owed

A device that is added must run this build: an older build fails after the approval and leaves a device in the list that has to be removed.

## Tests

`device_link_after_recovery.rs`: links after a code-only recovery with the delay recorded, and after a co-signed one with none; a device waiting out a recovery cannot join by link. `device_link_bad_dossier.rs`: bad evidence adopts nothing.
