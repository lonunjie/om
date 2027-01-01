# OM web deploy kit

Decentralized deployment of the static OM web bundle (`apps/web`), per
[ADR-0178](../decisions/ADR-0178-pwa-canonical-store-independent-distribution.md): the PWA installs and updates from
**any** conforming origin; no origin is hard-coded in app logic and the bundle never loads app code from a remote origin.

## Release artifact

```sh
pnpm install --frozen-lockfile
cd apps/web && node build/release.mjs --dev            # unsigned DEV release (testing only)
cd apps/web && node build/release.mjs --signature sig.json   # production: needs a real signature
```

Output (git-ignored) in `apps/web/release/`: `om-web-<version>[-dev]/` and `.zip` + `.zip.sha256`. The folder holds
`site/` (the bundle, `bundle-manifest.json`, `_headers`), `SHA256SUMS`, `verify.mjs`, the wrangler configs and a README.

- **Signing (audit B2):** the client pins only an **offline root key**; the online release key signs under a root-signed,
  expiring, revocable *delegation* embedded in every manifest. The root has not been generated yet (placeholder), so
  production releases currently fail by design. Runbook: [`KEY-CEREMONY.md`](KEY-CEREMONY.md). Without `--dev`, the
  script refuses an unsigned release and says so. `--dev` builds with `OM_BUNDLE_DEV=1`; the manifest is marked `dev`
  and unsigned, and production clients reject it. `--sign-from-vault` signs with the newest delegated online key that is valid now (read from the hidden custom field `ed25519-pkcs8-<date>` of that key's agents' vault item; `--key-id` chooses another) and needs
  [`apps/web/release-delegation.json`](../apps/web/release-delegation.json) (or `--delegation <file>`). `--signature` injects an externally produced
  `{alg,keyId,sig}` over the manifest signing payload (`signingPayload()` in `apps/web/src/update/manifest.ts`);
  the delegation is still embedded and the whole chain is verified before the release is reported as signed.
- **Verify (no deps, no build):** `node verify.mjs [dir] [--require-signed]` checks `SHA256SUMS`, every manifest hash and size,
  and that `site/` has no unlisted files. With a signature present it verifies the chain pinned root key, delegation, release key, manifest signature
  (fails closed while the root is unset).
  Also check the zip: `shasum -a 256 -c om-web-X.zip.sha256`.
- **Provenance, SBOM, digest log:** a signed release also holds `provenance.intoto.jsonl` (an in-toto Statement v1 with a SLSA v1 provenance predicate in a DSSE
  envelope, signed by the same delegated key and carrying the manifest's delegation; subjects are `site/bundle-manifest.json` and `SHA256SUMS`, so it is the
  one file not listed in `SHA256SUMS`) and `sbom.cdx.json` (CycloneDX, production dependencies, listed in `SHA256SUMS`). `verify.mjs` checks the provenance when
  present; `--require-provenance` makes it mandatory (it is not implied by `--require-signed`, so releases made before it existed still verify). The provenance is
  self-attested by the operator's own machine. [`release-log/`](release-log/README.md) is a signed, hash-chained **single-operator** digest log; each line is also on Sigstore's public log, with no independent monitors yet.
  How a third party rebuilds and compares: [`REBUILD-AND-COMPARE.md`](REBUILD-AND-COMPARE.md).
- Never edit files in `site/` (including `index.html`): the service worker rejects any byte that differs from the manifest.

## Publishing a signed web release

[`release-sign-and-stage.sh`](release-sign-and-stage.sh) signs on the operator's machine, tags, records the digest-log line and
pushes the branch `release/om-web-<version>` of the website repository. It publishes nothing to `omchat.app`. That is done on
GitHub by the `om-web-publish` workflow in the private `lonunjie/hq` repository, which verifies the signed branch and deploys it
with a Cloudflare token limited to Pages; the signing key is not on GitHub. The script prints these commands:

```sh
gh workflow run om-web-publish.yml -R lonunjie/hq -f web_version=<version> -f action=preview   # then again with action=publish
git -C <website checkout> fetch && git -C <website checkout> push origin origin/release/om-web-<version>:main   # after publish
```

The push moves the website's `main`, which the next release builds on and `om.lonunjie.org` serves. To upload from the signing
machine instead (preview, then a "go live" question), run the script with `OM_PAGES_LOCAL=1`.

## No release without passed checks

[`require-checks.mjs`](require-checks.mjs) stops a release unless the exact commit being released has passed all five checks on
GitHub: verify, the browser suite, the Android emulator, real phones in Firebase Test Lab and the iOS Simulator. Both release
scripts call it; it reuses passed runs and starts the ones that have not run (it can take over an hour). A skipped or partial run
does not count. Real phones are tested only on the newest commit of `main`, so an older commit can be released only if it was
tested then. A commit that only adds release-log lines counts as the commit under it. There is no flag to skip it.

While no iOS app is released, one thing is lenient (operator, 2026-12-30): an iOS Simulator check that GitHub could not run,
because it had no free Mac, does not stop a release, and the output says so. One that ran and did not pass still does.

```sh
node deploy/require-checks.mjs <commit>            # run what is missing and wait
node deploy/require-checks.mjs <commit> --no-run   # only look
```

## Android app on Google Play

[`android-release.sh`](android-release.sh) packages a signed web release as the Android app, signs it on the operator's machine and
uploads it to a Play track. Setup and the operator's steps: [`ANDROID_PLAY.md`](ANDROID_PLAY.md).

## Relay (the delivery service) template

The per-user relay is a separate signed release, deployed from a small template with a verifier as its first step: see
[`infra/cloudflare-home/README.md`](../infra/cloudflare-home/README.md) and [`2026-11-03-relay-deploy-template.md`](../docs/reports/2026-11-03-relay-deploy-template.md).
It signs under the same root, delegation and release key as the web release (ceremony: [`KEY-CEREMONY.md`](KEY-CEREMONY.md)).

## Targets

| Host | Guide | Headers (CSP etc.) |
|---|---|---|
| Cloudflare Pages / Workers assets | [cloudflare-pages/](cloudflare-pages/README.md) | yes, via `_headers` |
| GitHub Pages | [github-pages/](github-pages/README.md) | **no** (see limits) |
| nginx, Caddy, S3/CloudFront, Netlify, any static host | [generic-static/](generic-static/README.md) | host-specific |

Common requirements: serve at the **origin root** (SW scope and manifest scope are `/`), HTTPS, and the headers from
`apps/web/csp.ts` (the single source; `site/_headers` is generated from it).

## Copies link back to the official site

A copy built from this kit shows a small line, "This is a self-hosted copy of OM. The official site is omchat.app.", on the landing page and in Settings.
It is decided in the browser by comparing the page's origin with the pinned official one (not by the signed manifest or any build variable), so a copy cannot be mistaken for the official site; it is hidden on omchat.app, its Pages previews and localhost.

## Custody statement

The offline root that authorises every release key is **2-of-3 Ed25519** (two Ledger hardware wallets and one software key) plus a **required
ML-DSA-65 post-quantum co-signature**, and all of it is held by **one custodian**. Against coercion of that person this is equal to a single key. There is
no independent monitoring and no independent mirror for these releases; the digest log is a single-operator file whose lines are also on Sigstore's public log ([`release-log/`](release-log/README.md)). The bundle is
reproducible from source ([`REBUILD-AND-COMPARE.md`](REBUILD-AND-COMPARE.md)), which lets anyone check the content, not who controls the keys.
