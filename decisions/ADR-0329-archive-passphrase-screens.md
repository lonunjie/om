# ADR-0329 — Passphrase screens for protected portable archives: on by default for the archive format, asked twice, opened by passphrase on import (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). Engineering only (`scope-engines`, ADR-0268, ADR-0299): release builds do not carry the portability engine. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("Handle them yourself. Decide well."), 2026-12-12 ("Complete as many as you can autonomously.") and 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** ADR-0310 (`OMA-ENC-1`, the passphrase kept out of Core, the reader's KDF ceiling), [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../docs/architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md) §8 (portable secure export is encrypted) and §9 with ADR-0129 (disappearing items), the vault's passphrase rules (`om-ui` `onboarding/passphrase.ts`: 12 to 256 code points).
- **Design sources read:** ADR-0310 in full; [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../docs/architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md) §7 to §10, §19 and §20; the encrypted-archive report of 2026-12-12; the code this touches (`om-ui` portability screen and types, the web portability host, the engine's `protection` / `protect_plan` / `keys` / `protect` API, the backup file's key derivation). Not read in full: the client, crypto, identity, metadata, relay, ordering and UX documents the design gate lists for these shared paths; no wire, Core or crypto code changed.

## Context

ADR-0310 built `OMA-ENC-1` with no screen: the web host passed no key, so the archive format saved unencrypted behind the `unencrypted_export` warning and a protected archive could not be opened. Section 8 says the portable secure export is the encrypted one. Two questions were left: what the screens ask, and whether a protected export may carry disappearing items.

## Decision

1. **Protection is on by default for the archive format.** The review step shows "Protect with a passphrase", checked. Turning it off brings back the `unencrypted_export` banner and the "Save unencrypted export" button, so a plain archive stays an explicit choice after the warning (ADR-0263 plain mode is unchanged). The readable copy is unchanged: it is plaintext by purpose (§8).
2. **Choose and confirm.** The passphrase is typed twice in password fields (`autocomplete="new-password"`). The rules are the vault's: 12 to 256 code points, the two must match. The screen gives guidance under the field (several unrelated words; nobody, not even OM, can open the archive without it) and no strength meter: a meter needs a word list and a scoring model that the design does not specify and that would be new attack-facing code. A mismatch shows once the second field has text; a short or long passphrase shows when Save is pressed. The fields are cleared after a save, on Back and when protection is switched off; a refusal keeps them for another try.
3. **The host derives, Core encrypts.** The intent carries the passphrase to the platform host only. The host rechecks the length rule, asks Core for `protect_plan`, derives the key-encryption key with the backup file's derivation (NFKC, Argon2id at the plan's cost), passes Core only the 32 bytes and wipes them. The UI never hands the passphrase to Core (ADR-0310 item 4).
4. **Import asks for the passphrase.** When Core refuses an archive as `key_required`, the host reads the public header (`protection`). If the archive has 1 to 4 passphrase recipients within the reader's ceiling (256 MiB, 4 lanes), the source comes back `locked` and the screen asks for its passphrase before offering any import mode; otherwise it stays refused as `key_required` without running any KDF. The host derives one recipient at a time and stops at the first that opens the archive, keeps only that key for the chosen file, and drops it when another file is chosen. A passphrase that opens nothing reads "That passphrase doesn't open this archive" (`wrong_passphrase`). Raw-key and unknown recipients are not offered.
5. **The recovery-key option waits.** The engine's `protect` argument takes one passphrase recipient; a second, raw-key recipient on export needs an engine change and a screen that shows a 32-byte key to write down. Until then a protected archive has exactly one passphrase recipient, and import already accepts a raw-key recipient at the engine level for later.
6. **Disappearing items stay out of protected exports too.** Section 9 allows unexpired disappearing items only in the portable secure export, and only for an importer that enforces expiry. No importer in this repository enforces expiry yet, so the writer keeps excluding them (ADR-0310 consequences). This is revisited when the read-only importer schedules deletion at the original expiry.

## Consequences

- The archive format is protected unless the person turns it off after reading the warning; a protected archive written by this host opens in this host with the same passphrase.
- New copy: the protection choice, guidance, two field labels, three problems, the protected notice and button, the saved reminder, the import prompt and `wrong_passphrase`. `key_required` now reads "protected in a way this version of OM can't open".
- The web shell and wasm round trip of a protected archive (real Argon2id at the product cost) join the batched pre-release run.

## Non-goals

No change to `OMA-ENC-1`, `OMB-1`, any wire or registry, or the engine. No recovery-key export, strength meter or password-manager integration.
