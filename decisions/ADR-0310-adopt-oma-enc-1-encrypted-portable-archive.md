# ADR-0310 — Adopt OMA-ENC-1, the encrypted portable archive, with key agility and the passphrase kept out of Core (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive). Engineering only (`scope-engines`, ADR-0268, ADR-0299): release builds do not carry the portability engine, and no screen offers a protected export or a passphrase prompt yet. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Amended by:** [ADR-0347](ADR-0347-dev-stage-maturity-gates-belong-to-the-stability-phase.md) (2026-12-19, operator): its release obligations for outside evidence (independent review, second implementations, foreign importers, real-device runs) are due before the stability phase, not before construction-phase or first real releases.
- **Date:** 2026-12-12
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well."; special attention to crypto agility and post-quantum) and of 2026-12-12 ("Complete as many as you can autonomously. Make the best decisions to reach our goal for this messaging app.").
- **Builds on:** [ADR-0263](ADR-0263-adopt-om-zip-v1-plain-portable-archive.md) item 3 (encryption left as a candidate), [`OM_ARCHIVE_V1_SPEC.md`](../verification/prototypes/v014-archive/OM_ARCHIVE_V1_SPEC.md) §6, [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../docs/architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md) §8, the `OMB-1` backup split (the host derives the passphrase key; Core sees only 32 bytes).

## Context

A portable archive holds a person's whole history. Plain mode (ADR-0263) is fine on a device the person controls, but the archive's main use is moving an account: it crosses cloud drives, USB sticks and mail. Section 6 of the specification already defines an encrypted profile built only from reviewed parts (Argon2id, HKDF-SHA256, HMAC-SHA256, ChaCha20-Poly1305, age-style STREAM), with two independent readers and a hostile corpus. Two questions were open: how the profile evolves when new key types arrive (post-quantum public keys in particular), and where the passphrase is handled.

## Decision

1. **Profile adopted.** Section 6 becomes normative as `OMA-ENC-1`. The construction is unchanged; only the profile string drops `-candidate`, so archives written under the candidate string are refused (none were ever offered to users). Both encrypted vectors are regenerated.
2. **Key agility.** A recipient whose `type` a reader does not know is skipped when at least one known recipient exists. The header MAC binds every recipient, known or not, so a future recipient can be neither stripped nor altered (hostile case `future_recipient_stripped` → `HeaderMac`). Only a header whose recipients are all unknown is `UnknownCritical`; no match among known recipients is `NoMatchingKey`. A future post-quantum or hybrid public-key recipient (for example X-Wing) is therefore a new recipient type that old readers tolerate beside a passphrase recipient.
3. **Post-quantum position.** Every key in the profile is 256-bit symmetric, so a quantum attacker gains only Grover's square-root speed-up (about 128-bit security). Harvest-now-decrypt-later does not break an archive whose passphrase or recovery key is strong. Any public-key recipient added later MUST be post-quantum or hybrid.
4. **The passphrase never reaches Core.** As for `OMB-1`, the host normalizes the passphrase to NFKC, runs Argon2id with the recipient's salt and cost, passes Core only the 32-byte key, and wipes it. Core generates the archive key and the salt with the system random source. The engine offers `protection` (the public header: recipients, salt, cost), `protect_plan` (a fresh salt and the cost) and a `keys` / `protect` argument on inspect, import and export.
5. **Reader limits (denial of service).** Beyond the format's ceiling (`m_kib ≤ 4 GiB`), the product reader refuses a passphrase recipient above 256 MiB of memory or 4 lanes, and headers with more than 4 passphrase recipients (`KdfParams`), so a hostile archive cannot make a phone run a huge KDF. Below-floor test costs open only with the test flag, which no release build sets.
6. **Writer cost.** A protected export uses the `OMB-1` backup cost (64 MiB, 3 passes, 1 lane), the format floor. The writer refuses anything below the floor, an empty recipient list and more than 16 recipients. Every protected export is re-read with its key before it is handed over.
7. **Refusals.** The wasm refusal formerly `encrypted_unsupported` is now `key_required` (code 3, unchanged). New: `wrong_key` (10) for no matching key and `weak_protection` (11) for a refused export cost. A header-MAC or chunk failure is `integrity_failure`; a refused KDF cost on import is `invalid_archive`.
8. **Labels.** The domain-separation strings stay format-local (`"OM-ARCHIVE-v1 …"`, spec §6) and are not added to the protocol label registry, whose naming rule they predate.

## Consequences

- An encrypted archive written by one implementation opens in the other: 75 of 75 shared cases agree between the reference prototype and `crates/om-archive-reader`, encrypted ones included, and the writer reproduces both encrypted vectors byte for byte.
- The app copy for a protected archive now says it is protected with a passphrase and this version can't open it yet. The passphrase screens (choose, confirm, strength guidance, prompt on import) are the next slice.
- Disappearing items stay out of every export, protected or not (design section 9), until an importer can enforce expiry.
- Independent cryptographic review of the profile remains required and is not claimed.

## Non-goals

No change to `OMB-1`, to any frozen wire or registry, or to import non-authority. No public-key recipient is defined here. No user-facing protected export ships with this decision.
