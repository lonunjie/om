# Encrypted portable archive (ADR-0310)

Date: 2026-12-12. Scope: `portability`, engineering build only (`scope-engines`, ADR-0268, ADR-0299). No screen offers
a protected export or a passphrase prompt yet. No security claim.

## What was built

- **Profile.** `OMA-ENC-1` (spec §6, adopted by ADR-0310): a random 32-byte archive key wrapped for 1 to 16
  recipients (passphrase with Argon2id, or a 32-byte recovery key), a header MAC over the whole recipient set, and
  each entry encrypted in 64 KiB STREAM chunks under its own key.
- **Key agility.** A recipient of an unknown type is skipped when another is known, and the header MAC still binds it.
  This is the slot for a future post-quantum or hybrid public-key recipient.
- **App reader** (`crates/om-archive-reader`): `read_archive_keyed` opens encrypted archives; `inspect_protection`
  returns the public header (salt, cost, key IDs) so the host knows what to derive. The product reader refuses KDF
  costs above 256 MiB or 4 lanes and more than 4 passphrase recipients before running anything.
- **App writer:** `write_archive_protected` and `ExportJob::finish_protected`, floor-checked, with every key and the
  archive key wiped on drop.
- **Engine** (`om-wasm`, engineering build): ops `protection` and `protect_plan`; `keys` on `inspect` and
  `import_readonly`; `protect` on `export`. The passphrase never enters Core: the host normalizes it (NFKC), runs
  Argon2id with the archive's salt and cost and passes only the 32-byte key. Core makes the archive key and salt with
  the system random source and re-reads each protected export with its key before handing it over.
- **Refusals:** `key_required` (was `encrypted_unsupported`, same code), `wrong_key`, `weak_protection`.
- **App copy:** a protected archive now reads "This archive is protected with a passphrase. This version of OM can’t
  open protected archives yet." The web host passes no keys yet.

## Checks

- **Two implementations agree:** 75 of 75 shared cases (37 identical class, 38 renamed class) between the reference
  prototype and the app reader, encrypted archives included.
- **Writer:** reproduces both committed encrypted vectors byte for byte; refuses weak cost, no recipient and 17
  recipients; a product-cost round trip with two recipients and a 200 KB blob reads back.
- **Tamper:** altered entries → decrypt failure, altered header MAC → header failure, altered key ID → no matching
  key, profile change → refused, a future recipient stripped → header failure; a 4,000-mutant sweep with no panic or
  silent acceptance; a new fuzz target `read_archive_keyed`.
- **Reference corpus** ([`verification/results/v014-archive-latest.json`](../../verification/results/v014-archive-latest.json)): 68 hostile cases, 7 positive, 9 import
  checks, vectors match, 20,000 mutants with 0 panics and 0 silent corruptions.
- **Engine and TypeScript:** wasm portability tests (vectors with derived keys, wrong key, protected export round
  trip, weak protection) and the TypeScript scope-engine and UI tests.

## Left

- Passphrase screens: done by ADR-0329 (2026-12-14), except the recovery-key option.
- Disappearing items in a protected export: decided by ADR-0329, they stay out until an importer enforces expiry.
- Independent cryptographic review of the profile.
