# Design sources read

Release delegation renewal before 2027-01-26 · 2026-12-11

This report prepares the renewal of the release delegation that expires on **2027-01-26T14:54:37Z**. Everything up to the
signing is done and tested. The signing is the operator's: the root keys and the PQ seed are only in the operator's
personal vault and on the two Ledgers, and no agent touches them. The exact commands are in section 4.

### Read in full

- ADR-0182 (release trust: 2-of-3 Ed25519 roots, the ML-DSA-65 PQ root, the PQ epoch), ADR-0007, ADR-0038, ADR-0044,
  ADR-0045, ADR-0059, ADR-0060, ADR-0077, ADR-0103, ADR-0129, ADR-0130, ADR-0159, ADR-0162
- [`deploy/KEY-CEREMONY.md`](../../deploy/KEY-CEREMONY.md), [`deploy/KEY-CEREMONY-PQ.md`](../../deploy/KEY-CEREMONY-PQ.md),
  [`deploy/README.md`](../../deploy/README.md), [`deploy/CUTOVER.md`](../../deploy/CUTOVER.md)
- The docs the design gate lists for `apps/web/build` (client endpoint distribution, discovery and first contact, relay
  reachability, UX, accessibility and personalization), among them PWA_NATIVE_AND_CLIENT_DISTRIBUTION_STRATEGY,
  PWA_REFERENCE_CLIENT, CLIENTHOST_UPDATE_LIFECYCLE, DEVICE_VAULT_CLIENT_HOST_AND_MIGRATION and
  ENDPOINT_COERCION_AND_PLATFORM_LEAKAGE
- Code: `apps/web/build/{root-ceremony,sign,release,vault-migrate,verify-release}.mjs`,
  `apps/web/src/update/{delegation,pq-root,release-key}.ts`, [`apps/web/release-delegation.json`](../../apps/web/release-delegation.json)
- [`2026-12-11-crypto-agility-and-pq-readiness.md`](2026-12-11-crypto-agility-and-pq-readiness.md) (questions 1 and 2)
- For the `deploy/` edits: SOFTWARE_SUPPLY_CHAIN_AND_UPDATES, VULNERABILITY_RESPONSE_AND_SECURITY_ADVISORIES,
  PROVISIONING_AND_BOOTSTRAP, CLOUDFLARE_REFERENCE_DEPLOYMENT, IMPLEMENTATION_INTERFACES,
  HOME_ONBOARDING_TIERS_AND_PROVIDER_DIVERSITY, HOME_WAKE_CHANNEL, ARCHITECTURE_RESOLUTIONS_20260923,
  MESSENGER_BASELINE_AND_ECOSYSTEM_QUEUE, SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY, the constitution digest, and
  ADR-0014, 0018, 0031, 0032, 0034, 0036, 0042, 0043, 0046, 0048, 0049, 0050, 0069, 0070, 0071, 0078 to 0083, 0094,
  0100, 0102, 0104, 0112, 0114, 0122, 0130, 0185

## 1. The finding: renewing is not enough this time

The committed delegation is version 1 and holds one online key, `om-release-2026-10-28`, valid from 2026-10-28T14:54:37Z
to **2027-01-26T14:54:37Z**, the same instant the delegation expires.

`draft --prev` (the renewal in [`KEY-CEREMONY.md`](../../deploy/KEY-CEREMONY.md) step 8) copies the keys unchanged, windows included. Both the browser
(`resolveReleaseKey` in `delegation.ts`) and [`sign.mjs`](../../apps/web/build/sign.mjs) refuse a key outside its own window (`key_expired`). So a plain
renewal would give a valid delegation whose only key stops signing on 2027-01-26, and updates would stop anyway.

The renewal therefore has to **rotate the online key** (step 9). Because the PQ epoch (phase C) also needs a new
delegation with fresh Ed25519 signatures, both go into **one ceremony and one delegation**.

## 2. Decisions

1. **Question 1 of the crypto-agility report: start the PQ epoch now.** PQ-aware clients have been live since the PQ root
   was pinned (phase B, 2026-10-28; the live beta 0.0.12 is later), the current delegation already carries a valid PQ
   co-signature, and the renewal needs the root signers anyway. Setting `pqRequired` now costs nothing extra. Precondition:
   the paper backup of the PQ seed (KEY-CEREMONY-PQ.md A3) is made **before** signing, because after the epoch a lost PQ
   seed means browsers must reinstall (ADR-0182 section 9).
2. **Question 2: no ML-DSA co-signature by the online key for now.** The chain of trust from the pinned roots is
   hybrid once `pqRequired` is set: a forged delegation needs both an Ed25519 root threshold and the PQ root. What stays
   classical is the manifest signature by the online key, which is short-lived (90 days), revocable and named by a
   PQ-signed delegation. SOFTWARE_SUPPLY_CHAIN_AND_UPDATES section 4 says the reference distribution SHOULD emit ML-DSA
   co-signatures for release/targets metadata "once a maintained reviewed implementation fits the release toolchain";
   it does not yet (the release Node lacks ML-DSA signing, and the TypeScript signer has no independent review), and a
   second online secret in the agents' vault widens what a vault compromise yields. So this is a deferral within the
   design's own condition, not a departure. Revisit with OM-Crypto-v2 (ADR-0282) or when the release Node signs
   ML-DSA natively, whichever comes first.
3. **One delegation, version 2:** add `om-release-<date of the ceremony>`, revoke `om-release-2026-10-28`, set
   `pqRequired`, expire +90 days. Revoking in the same delegation is safe because every release made after it is signed by
   the new key (the release tool now picks it by itself), and clients take the delegation from the manifest it comes in.
4. **Deadline: sign by 2027-01-19**, one week before the old key expires, so a failed Ledger step or a test failure has room.
   Any day from now works; the new delegation's 90 days start on the day of `draft`.
5. **Later, optional:** in a client release after the epoch, set `PQ_REQUIRED_BY_BUILD = true`
   (`apps/web/src/update/pq-root.ts`) and `PINNED_PQ_REQUIRED = true` ([`apps/web/build/verify-release.mjs`](../../apps/web/build/verify-release.mjs)) so a fresh
   install also requires PQ. Not part of this ceremony.

## 3. What was built for it (no secrets involved)

- `root-ceremony.mjs gen-online --key-id om-release-YYYY-MM-DD`: makes a new Ed25519 online key in memory and stores it as
  its own item in the **agents'** vault, `OM release signing key (ed25519) <key id> - lonunjie`, with the key in the hidden
  field `ed25519-pkcs8-YYYY-MM-DD`. It refuses an id that already exists, reads the item back, checks the field is hidden and
  derives to the same public key, and prints only the public key.
- `release.mjs --sign-from-vault` now picks the newest key in the delegation that is not revoked and is valid now, and reads
  it from that key's own vault item (`--key-id` still chooses). Before the new delegation lands it keeps using the old key, so
  nothing changes until the operator commits.
- 11 new tests in `apps/web/build/online-rotation.test.ts`, including the full version-2 delegation built from the committed
  version 1. [`KEY-CEREMONY.md`](../../deploy/KEY-CEREMONY.md) steps 8 and 9 and the quick reference now say all this.

## 4. The operator's steps, in order (on the Mac)

Run everything in **one terminal**, so `KEY` and `PUB` stay set. Allow about 30 minutes, with both Ledgers and the personal
vault login at hand.

**a. Update the repo and set the key id** (today's date):

```sh
cd ~/dig/lonunjie/om && git pull --ff-only
KEY=om-release-$(date +%F); echo "$KEY"
```

**b. Make the new online key in the agents' vault** (before opening the personal vault, so the two profiles never mix):

```sh
cd ~/dig/lonunjie/om && ~/dig/bin/bw-agent --profile lonunjie-agents --exec -- \
  node apps/web/build/root-ceremony.mjs gen-online --key-id "$KEY"
```

It prints `public key: <64 hex>`. Copy it into the shell:

```sh
PUB=<the 64-hex public key it printed>
```

**c. Open the personal vault** (KEY-CEREMONY.md step 1):

```sh
export BITWARDENCLI_APPDATA_DIR="$HOME/.config/bw-om-root"
export BW_SESSION="$(bw unlock --raw)"
bw status   # must show YOUR personal email
```

**d. Paper backup of the PQ seed** (KEY-CEREMONY-PQ.md A3; skip only if it is already in its sealed envelope):

```sh
bw get item "OM release PQ root (ML-DSA-65) 2026-10-28" | node -e 'const i=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(i.fields.find(f=>f.name.startsWith("mldsa65-seed-")||f.name==="secret").value)'
clear
```

**e. Draft version 2** (adds the new key, revokes the old one, sets the PQ epoch):

```sh
cd ~/dig/lonunjie/om && node apps/web/build/root-ceremony.mjs draft \
  --prev apps/web/release-delegation.json --online-pub "$PUB" --key-id "$KEY" \
  --revoke-key-id om-release-2026-10-28 --pq-required --expires +90d \
  --out ~/om-root-work/release-delegation.json
```

Check the printed summary: `delegation v2`, one key `$KEY` with `$PUB`, `revoked: om-release-2026-10-28`,
`pq required: yes`.

**f. Sign with Ledger A, then Ledger B** (KEY-CEREMONY.md step 5, unchanged): `external-payload`, `ledger-sign.mjs sign`,
`external-attach`, once per Ledger. On each device approve **only if** it shows `version 2`, `pq required`, the new expiry
and the same 64-hex digest as the printed line.

**g. Add the PQ signature** (KEY-CEREMONY-PQ.md B1; `roots-pq.json` exists from phase B, otherwise B1 shows how to make it):

```sh
bw get item "OM release PQ root (ML-DSA-65) 2026-10-28" \
  | node apps/web/build/root-ceremony.mjs pq-sign-delegation --pq-root-stdin \
      --in ~/om-root-work/release-delegation.json --roots-file ~/om-root-work/roots-pq.json
```

**h. Verify, then close the personal vault:**

```sh
node apps/web/build/root-ceremony.mjs verify \
  --in ~/om-root-work/release-delegation.json --roots-file ~/om-root-work/roots-pq.json --require-pq
bw lock; unset BW_SESSION BITWARDENCLI_APPDATA_DIR
```

Expect `OK: 2-of-3 root signatures verify (delegation v2, expires ..., pqRequired); PQ co-signature pq-root-b44d71873569f5f4 verifies`.

**i. Install, test, commit, push:**

```sh
cp ~/om-root-work/release-delegation.json apps/web/release-delegation.json
pnpm exec vitest run apps/web/build && make web-release-check
git add apps/web/release-delegation.json
git commit -m "release: delegation v2 (online key $KEY, revoke om-release-2026-10-28, PQ epoch)"
git push
```

**j. Release** as usual. The tool picks `$KEY` by itself:

```sh
cd ~/dig/lonunjie/om/apps/web && node build/release.mjs --sign-from-vault
```

then [`deploy/CUTOVER.md`](../../deploy/CUTOVER.md) from step 1's `verify.mjs --require-signed`. Updates keep working
after 2027-01-26 only once this release is deployed, so deploy it before then too.

## 5. What could not be checked here

- No Ledger and no personal vault were available, so steps f to h ran only against test keys. The draft in step e was
  run here against the committed delegation and printed the expected version 2.
- `bw-agent` was faked in the tests; the real agents' vault write in step b is the first live use of `gen-online`.
- This machine's Node (22.23.5, OpenSSL 3.5.9) cannot sign ML-DSA in `node:crypto`, so the one pq-cosign test that
  compares OpenSSL with the TypeScript signer fails here. It does not use the changed code; it should pass on the Mac.
