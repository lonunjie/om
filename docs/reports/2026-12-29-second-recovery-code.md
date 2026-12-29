# A second recovery code for Maximum Privacy, and contacts after a recovery (2026-12-29)

**Ask:** "Keep building." and "Build all the unbuilt items." (operator), for the row "A second recovery code for Maximum
Privacy; contacts restored after recovery".

**Finding:** nothing new was built. Contacts after a recovery are already built. The second code is held until a
specialist signs off ([ADR-0230](../../decisions/ADR-0230-second-written-code-anchored-record-evidence-and-restricted-restore.md)).

## Design sources read

Read in full: the summary of identity, control and recovery, ADR-0205, 0206, 0225 and 0347. Read in part: ADR-0207,
0230, 0232, 0293, 0344 and 0374. Not read: the original identity and recovery documents and the other areas the design
gate lists. Whoever builds reads them first.

## Contacts after a recovery: built

- After a recovery with the safety code, the app lists the old contacts under "Reconnect with your contacts". Each one is
  an explicit new invitation, and the chat keeps the same person (ADR-0206). Groups have "Ask to rejoin" (ADR-0207), and
  history from a backup file shows above the new chat (ADR-0438).
- Tests: Core reconnects and sends a message (`crates/om-core/tests/recovery_attempt.rs`,
  `relationship_restore_probe_*`); the screen has a component test (`packages/om-ui/src/recovery/lost.test.tsx`).
- Not run: no browser test drives this through the app, because a recovery with the code alone waits about three days.
  Not tried on real devices.
- In Maximum Privacy the list is empty: the record holds no contacts until the second code exists, and the recovery
  screen says so.

## The second code: held

ADR-0230 fixes the second written code. It may not ship until test vectors from two codecs exist (offline prototypes
exist), the registries are updated, and a specialist signs off. No sign-off is recorded. The same gate holds the record
segment that would let a saved code keep working alone after 9 account changes
([ADR-0225](../../decisions/ADR-0225-owner-recovery-checkpoint-evidence-lineage-floors-and-relationship-key-custody.md),
amendment 2026-12-24).

## The choice

**1. An AI review in place of the specialist (recommended).** The operator did this for group calls (ADR-0293) and for
archive encryption (ADR-0344), so it needs their yes here too. The review answers the open questions in
[`recovery-extension-v5.NOTES.md`](../../verification/vectors/recovery-extension-v5.NOTES.md), then the code and the
segment are built. It is not an independent review, and the beta line "not independently audited; no security claims"
stays. Size: about two jobs (review, then build).

**2. Leave it until the stability phase.** Nothing changes. A person in Maximum Privacy who loses every device invites
contacts again, and a saved code stops working alone after 9 account changes unless they make a new one.

Handing the recovery kit to another main device (ADR-0232, ADR-0237) has its own gate and is not part of this choice.
