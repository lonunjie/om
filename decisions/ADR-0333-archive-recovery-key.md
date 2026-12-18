# ADR-0333 — A recovery key for protected portable archives: an extra, off by default, drawn by Core and shown once (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). Engineering only (`scope-engines`, ADR-0268, ADR-0299): release builds do not carry the portability engine. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-15
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("Handle them yourself. Decide well."), 2026-12-12 ("Complete as many as you can autonomously.") and 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** ADR-0310 (`OMA-ENC-1`: up to 16 recipients, passphrase or raw 32-byte key, header MAC over the recipient set), ADR-0329 item 5 (the recovery-key option waits for an engine change and a screen), [`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) §9 ("Also save a recovery key (print it or keep it in your password manager)": goals, not cryptographic terms), [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../docs/architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md) §8 and §9.
- **Design sources read:** ADR-0310, ADR-0316 and ADR-0329 in full; commit a589f5c; [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../docs/architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md) §8; [`RECOVERY_AND_BACKUP_POLICY.md`](../docs/architecture/identity/RECOVERY_AND_BACKUP_POLICY.md) §8 and §9; the recovery sheet's text form (`om-core` `recovery_sheet.rs` header); the code this touches (the engine's `protect`, the archive writer's and reader's raw-key recipient, `om-ui` portability screen and types, the web portability host). Not read in full: the client, crypto, discovery, metadata, relay, ordering and UX documents the design gate lists for these shared paths (checked only in outline through the code that implements them); no wire or registry changed.

## Context

ADR-0329 made the archive format protected by default with one passphrase recipient. A person who forgets the passphrase loses the archive. `OMA-ENC-1` already defines a raw-key recipient and the reader already opens one, but the engine's `protect` took only a passphrase key and no screen could show a key to keep.

## Decision

1. **An extra, off by default.** Under the passphrase fields the review step shows "Also make a recovery key", unchecked, with one line saying it is a second way in and is shown once after saving. The passphrase stays required: a recovery key is never offered on its own and never on an unprotected archive, so the default path is unchanged.
2. **Core draws the key.** `protect` takes `recoveryKey: true`. Core draws 32 bytes from its own random source, adds them as a second, raw-key recipient after the passphrase recipient, and returns them once as `recoveryKeyHex` with the archive. Before returning, Core reads the finished archive back with each recipient's key on its own, so a key that does not open it is never shown. Core keeps no copy; its own buffers are wiped. The hex string the bridge returns cannot be wiped and is dropped by the host once formatted.
3. **Shown once, in a typeable form.** The screen shows the key as RFC 4648 base32 without padding, 52 characters in 13 groups of 4 (the alphabet the recovery sheet uses), selectable, with plain guidance: write it down, print it or keep it in a password manager; it opens the archive without the passphrase, so keep it as safe as the archive; OM can't show it again. No copy button and no QR yet: a clipboard write of a secret needs the platform's sensitive clipboard path, which this screen does not have. If the save is cancelled the key is dropped with the archive. If Core returns no key when one was asked for, nothing is saved.
4. **No checksum in the text.** The archive names the key it expects (`key_id`), so a mistyped key reads as "That recovery key doesn't open this archive" without running a KDF. Entry ignores case, spaces, hyphens and line breaks; a string that is not 52 base32 characters with the four unused bits zero reads as "That isn't a whole recovery key".
5. **Import offers it.** A locked archive's source says how it can be opened (`unlockWith`): by passphrase when it has one to four passphrase recipients within the reader's KDF ceiling, by recovery key when it has one to four raw-key recipients. The screen opens on the first and offers "Use the recovery key instead" when both work. A recovery key opens the archive with no key derivation; the key is kept only for the chosen file, as for a passphrase key.
6. **Unchanged:** disappearing items stay out of protected exports (ADR-0329 item 6), the passphrase stays out of Core, and the `OMA-ENC-1` format, its vectors and every registry are untouched.

## Consequences

- An archive made with the option has two recipients and opens with either alone. Anyone who has the recovery key and the file can read it, which the guidance says.
- New copy: the option and its hint, the recovery key title and keeping guidance, the locked-by-recovery-key prompt, the field, its hint, the switch both ways, and two refusals (`wrong_recovery_key`, `recovery_key_format`).
- Tests: the engine (round trip with either key alone, a fresh key each time, wrong and one-bit-changed keys refused, a changed byte in any stored entry refused), the text form, the web host (key only with a passphrase, nothing saved without it, open by recovery key without derivation) and the screens.
- The real wasm and Shell round trip of a protected archive with a recovery key joins the batched pre-release run with ADR-0329's.

## Non-goals

No recovery-key-only archive, no QR or printable sheet, no change to `OMA-ENC-1`, `OMB-1`, any wire or registry. (The copy button first listed here was added by the amendment below.)

## Amendment (2026-12-18): a Copy button, no key file

Decided under the same delegation (2026-12-14: "You decide each time."). UI only; the engine, the archive and the text form are unchanged.

1. **Copy, on request only.** The saved step shows "Copy recovery key" under the key when the host gives the screen a clipboard. Nothing is copied until it is pressed. The host copies through the Action Registry's `copy-text` with the platform's sensitive flag where the platform can mark the item (UI_CORE_PLATFORM_CONTRACT `Clipboard`, ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE §4: "no automatic sensitive clipboard writes; mark OM clipboard writes sensitive where the platform supports it"), the rule `RecoveryKeyStep` already follows for the safety code (ADR-0200).
2. **Plain about the clipboard.** Marked copy: "Copied. Paste it into your password manager now." Where the platform cannot mark it (the web), the copy still goes through because the person asked for it, and the screen says other apps on the device may read what is copied, so paste it into the password manager now and then clear the clipboard. A failed copy says to select the key and copy it, or write it down. Results are announced as status (alert on failure) inside the key's group. With no clipboard there is no button and the key stays selectable, as before.
3. **No "save as file".** A plain key file tends to be saved beside the archive in the same folder, where anyone with both can open it, which defeats a second way in kept apart. The guidance stays: write it down, print it or keep it in a password manager.
4. **Item 3 above** ("No copy button ... this screen does not have" the sensitive clipboard path) is superseded by items 1 and 2: the screen now reaches the platform clipboard through its host.

