# Release digest log (single-operator), and its copy on a public log

[`digests.jsonl`](digests.jsonl) records, for each signed web release, its version, source commit and the sha256 of `site/bundle-manifest.json` and of `SHA256SUMS`.
Each line is signed by the delegated release key (same root -> delegation -> key chain as the bundle) and carries the sha256 of the previous line
(`prev`; the first line uses 64 zeros). `delegations/<sha256>.json` holds the delegations the signatures refer to.

**What this is not.** These files alone are a single-operator log. It is **not** an independent transparency log: one custodian holds every key that signs
it, nobody else monitors it, there are no witnesses, mirrors or gossip, and the custodian could rewrite and re-sign the whole file. It
makes an after-the-fact edit visible only to someone who kept an earlier copy. SeedLife makes **no claim of transparency** for them
(ADR-0183 waives PR-005 criteria 5 and 7: independent mirrors, and a transparency log with independent monitors; both stay open).

Verify (no dependencies beyond Node 24): `cd apps/web && node build/digest-log.mjs verify ../../deploy/release-log/digests.jsonl`.
Append: `node build/release.mjs --sign-from-vault --append-digest-log`, then commit the new line and any new `delegations/` file in the same change.
Lines are never edited or removed; a wrong entry is superseded by a new release, not rewritten.

Relay releases (the per-user deploy template, [`infra/cloudflare-home/release/build.mjs`](../../infra/cloudflare-home/release/build.mjs)) have their own file, [`relay-digests.jsonl`](relay-digests.jsonl), because their versions (0.2.0, ...) are not the web release's and the log refuses a duplicate version. Same format, same signer chain, same limits (single operator, not a transparency log); the digests are those of `relay-manifest.json` and `SHA256SUMS`.
Verify: `cd apps/web && node build/digest-log.mjs verify ../../deploy/release-log/relay-digests.jsonl`. Append: `node infra/cloudflare-home/release/build.mjs --sign-from-vault --append-digest-log`, then commit the new line and any new `delegations/` file.

## On Sigstore's public log

Since 2026-12-22 every line of both files is also on [Sigstore's public log](https://docs.sigstore.dev/logging/overview/) (Rekor, `rekor.sigstore.dev`), which others run and which
cannot be edited afterwards. [`public-log.jsonl`](public-log.jsonl) keeps the log's receipt for each: its signature, time and proof of inclusion. The releases made before that day were added on
that day, so their receipts prove nothing about earlier.

- **What is sent:** the line's existing signature, the release public key and the signed text, of which the log keeps only the sha256. All of it is already in this public repository.
- **Check offline:** `cd apps/web && node build/public-log.mjs verify`. Publish what is missing: `node build/public-log.mjs publish` (needs no key; the release script does it).
- **What it gives:** a release cannot be quietly swapped for another one later. Anyone can watch for the release key: an entry signed by it that is not in these files is a warning sign.
- **What it does not give:** nobody independent is known to watch it for OM, so there are still **no independent monitors** (PR-005 criterion 7 and the ADR-0183 waiver stay; [`../monitor/`](../monitor/README.md) is what an outside party would run), and neither the app nor a Beacon asks
  for a receipt yet: a release that was never published there is still accepted.
- **Different from ADR-0133:** the entry is of Rekor's v1 kind, today's default of the public instance, not v2 style, because v1 takes the signature OM already makes. It commits to the version, commit and digests above, not to
  a separate distribution id or generation. Sigstore says it will announce the end of v1 uploads a year ahead.
