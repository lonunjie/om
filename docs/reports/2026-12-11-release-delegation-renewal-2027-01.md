# Design sources read

Release delegation renewal before 2027-01-26 · 2026-12-11

This report prepares the renewal of the release delegation that expires on **2027-01-26T14:54:37Z**. Everything up to the
signing is done and tested. The signing is the operator's: the root keys and the PQ seed are held only by the operator,
and no agent touches them. The operator's own step-by-step sheet and guided helper are kept privately, outside this public
repository; the public procedure is [`KEY-CEREMONY.md`](../../deploy/KEY-CEREMONY.md) steps 5, 8 and 9 and
[`KEY-CEREMONY-PQ.md`](../../deploy/KEY-CEREMONY-PQ.md) B1.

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
  its own item in the online signing vault, with the key in a hidden field named for its date. It refuses an id that
  already exists, reads the item back, checks the field is hidden and derives to the same public key, and prints only the
  public key.
- `release.mjs --sign-from-vault` now picks the newest key in the delegation that is not revoked and is valid now, and reads
  it from that key's own vault item (`--key-id` still chooses). Before the new delegation lands it keeps using the old key, so
  nothing changes until the operator commits.
- 11 new tests in `apps/web/build/online-rotation.test.ts`, including the full version-2 delegation built from the committed
  version 1. [`KEY-CEREMONY.md`](../../deploy/KEY-CEREMONY.md) steps 8 and 9 and the quick reference now say all this.

## 4. The ceremony, in outline

1. Make the new online key (`gen-online`) before the root signers are opened, so the online and root vaults never mix.
2. Paper backup of the PQ seed, if not made yet (KEY-CEREMONY-PQ.md A3).
3. `draft --prev` with the new key, `--revoke-key-id om-release-2026-10-28`, `--pq-required`, `--expires +90d`.
4. Each Ledger signs (step 5: `external-payload`, approve on the device only if it shows `version 2`, `pq required`, the
   new expiry and the printed digest, then `external-attach`).
5. The PQ root co-signs (`pq-sign-delegation`, B1), then `verify --require-pq` must print `OK` with the PQ co-signature.
6. Install the delegation, run `vitest run apps/web/build` and `make web-release-check`, commit, push, and release as usual
   (the release tool picks the new key by itself), then [`deploy/CUTOVER.md`](../../deploy/CUTOVER.md). Updates keep
   working after 2027-01-26 only once that release is deployed.

## 5. What could not be checked here

- No Ledger and no personal vault were available, so steps 4 and 5 ran only against test keys. The draft in step 3 was
  run here against the committed delegation and printed the expected version 2.
- The vault was faked in the tests; the real vault write in step 1 is the first live use of `gen-online`.
- This machine's Node (22.23.5, OpenSSL 3.5.9) cannot sign ML-DSA in `node:crypto`, so the one pq-cosign test that
  compares OpenSSL with the TypeScript signer fails here. It does not use the changed code; it should pass on the Mac.
