# AI crypto review, area 1: 1:1 hybrid post-quantum sessions

AI crypto review · 2026-12-12 · area 1 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit. The beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

### Read in full

- [AGENTS.md](../../AGENTS.md)
- crypto_1to1: [CRYPTOGRAPHY_AND_AGILITY.md](../architecture/crypto/CRYPTOGRAPHY_AND_AGILITY.md),
  [ONE_TO_ONE_SESSION_MANAGEMENT.md](../architecture/crypto/ONE_TO_ONE_SESSION_MANAGEMENT.md),
  [PRODUCTION_CRYPTO_INTEGRATION_GATE.md](../architecture/crypto/PRODUCTION_CRYPTO_INTEGRATION_GATE.md),
  [ASYNC_KEY_MATERIAL.md](../architecture/crypto/ASYNC_KEY_MATERIAL.md),
  [MULTI_DEVICE_SYNC.md](../architecture/crypto/MULTI_DEVICE_SYNC.md),
  [CANONICAL_ENCODING.md](../architecture/crypto/CANONICAL_ENCODING.md)
- discovery_first_contact: all five domain documents (DISCOVERY_FABRIC, INVITES_INTROGATE_AND_SPAM, CONTACT_SHARING,
  INTRODUCTION_AND_SERVICE_ACCOUNTS, KEY_TRANSPARENCY_AND_DIRECTORY)
- identity_control_recovery: all seven domain documents (IDENTITY_PROTOCOL, IDENTITY_CONTINUITY,
  ACCOUNT_CONTINUITY_AND_CONTROL, RECOVERY_AND_BACKUP_POLICY, IDENTITY_DISCOVERY_VERIFICATION,
  IDENTIFIER_SPOOFING_AND_DISPLAY, ACCOUNT_LIFECYCLE_RETIREMENT_AND_LEGACY)
- metadata_privacy: all six domain documents (PRIVACY_GOVERNANCE_AUTHORITY, MULTI_RELAY_AND_DELIVERY_RESILIENCE,
  NOTIFICATIONS_AND_PUSH, STORAGE_AND_BLOB_ARCHITECTURE, SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION,
  METADATA_THREAT_MODEL)
- relay_reachability: all three domain documents (RELAY_AND_DELIVERY_ARCHITECTURE, MULTI_RELAY_AND_DELIVERY_RESILIENCE,
  REACHABILITY_AND_OBJECT_REPAIR)
- time_ordering_events: all five domain documents (EVENT_MODEL, TIME_AND_EXPIRY_SEMANTICS, CANONICAL_ENCODING,
  MESSENGER_BASELINE_V1, SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION)
- ADR-0137 section 3 (relationship binding is mandatory input)

### Required sources not read in full

The domain ADRs the design gate lists were not read in full, other than ADR-0137 section 3. Their rules were taken
from the summaries in the documents above and in the code. The one code change below only tightens a fail-closed check
that ADR-0137 section 3 and ONE_TO_ONE_SESSION_MANAGEMENT (K12) already require.

## Review plan (all areas)

1. 1:1 hybrid PQ sessions: PQXDH, Double Ratchet, identity binding, last-resort ledger (this report)
2. Session reset and the downgrade floor (ADR-0285, ADR-0289 floor in backups)
3. Device linking and multi-device sync
4. Backup format and restore, recovery records
5. Sealed delivery, HPKE suite and first-contact MessageRequest
6. Groups: OpenMLS use, ADR-0281 PQ suite, ADR-0284 cap, ADR-0286 migration record, profile switching
7. `name@domain` discovery privacy (ADR-0290)
8. Release signing and delegation (root key, online release key, ADR-0182), including whether a cloud job could hold the online key
9. Decoders of the six newer scopes (fuzz coverage)

## Scope and method

`main` at 4ca867fd. Read line by line: `crypto/pqxdh.rs`, `ratchet.rs`, `session.rs`, `kdf.rs`, `sig.rs`, `ledger.rs`,
the bundle and initiator checks in `binding.rs`, and the session paths of `store.rs` (`trust_peer`, `start_session`,
`decrypt_context`, `accept_initial`), plus the caller in `flows.rs` that picks the relationship context. Each suspected
flaw was checked with a test against the unchanged code before any fix.

## Findings

| ID | Severity | Status |
|---|---|---|
| F1-1 | Medium | Fixed in this commit |
| F1-2 | Low | Fixed in a follow-up commit |
| F1-3 | Low | Fixed by ADR-0296 (wire) |
| F1-4 | Info | Fixed in a follow-up commit |
| F1-5 | Info | Open, follow-up for F1-1 |

### F1-1 (Medium, fixed): another account could claim a contact's identity key

**Attack.** A DeviceCredential names an X25519 `key_agreement_public_key`, but nothing proves the signer holds its
private key, and `Device.sessions` is keyed by that key alone. Any contact (Mallory) who knows a co-contact's (Alice's)
public identity key could commit it in Mallory's own ACS head. Bob's device accepted that head. Then:

- when Bob started a session to Mallory's "device", `start_session` replaced Bob's session with Alice under the same
  key. Alice's next message to Bob failed (`UnknownOrConsumedPqPrekey`), so Mallory could break Bob's session with
  Alice each time Bob messaged Mallory;
- an envelope that Alice really sent to Bob passed `verify_initiator` under Mallory's `RelationshipContext` and
  decrypted on Alice's session, so Bob's device would show Alice's words as Mallory's. The `flows.rs` caller resolves
  the sender by key plus the route's account, so it would take this path. Using it needs the inner envelope bytes,
  which sealed delivery hides from relays, so this half is hard to reach in practice; the session-replacement half is
  not.

ADR-0137 section 3 forbids this: an established session may not be accepted on another relationship route. The
product selftest `initiator_same_ik_across_relationships_resolved_by_mandatory_route` asserted the opposite (Alice's
envelope accepted on both routes) and passed, and the V-001 prototype carries the same check
(`verification/prototypes/v001-crypto/rust/core/src/otk.rs`, recorded in [`verification/results/v001-crypto-latest.json`](../../verification/results/v001-crypto-latest.json)).

**Affected.** `crates/om-core/src/crypto/store.rs` `trust_peer` (and through it `trust_peer_device` and
`start_session`); `binding::verify_initiator` filters by account before counting matches, so it cannot see the
collision. ADR-0137 section 3, K12.

**Fix.** `trust_peer` now refuses, before anything changes, a head that commits an identity key that another trusted
account already commits, or this device's own key (other than this device's own credential). The selftest is renamed
`initiator_same_ik_under_second_account_refused` and checks the refusal and that Alice's envelope authenticates on her
route only. New test `crates/om-core/tests/peer_ik_collision.rs` covers both halves of the attack; all three of its
tests failed on the old code. The V-001 prototype and its recorded results are left as historical evidence.

**Residual.** First come wins: a contact who commits Alice's key before Bob trusts Alice blocks Bob from adding her
(a visible binding error, never a silent mix-up). See F1-5.

### F1-2 (Low): a full skipped-key store stops the session

`ratchet.rs` keeps at most 2000 skipped message keys per session and never evicts them. Once a long gap fills the
store, every later message that needs skipping fails with `TooManySkipped` until a reset. The peer cannot fill it
remotely (state commits only after AEAD success), so this is availability only, and the ADR-0285 reset recovers.
Recommendation: evict the oldest skipped keys (or by age) instead of refusing, as the Double Ratchet spec suggests.

**Fixed (follow-up commit).** A full store now drops one old key per new one: keys of earlier receiving chains first,
lowest message number first, then the current chain's lowest. The store keeps no arrival times, so earlier chains go
in key order rather than strict age. Test: `tests/ratchet_hardening.rs`.

### F1-3 (Low, wire): call signalling drops the envelope context from the AEAD data

`encrypt_call` uses `calls::SIGNAL_CTX` in place of the envelope context, so a call-signal envelope's sender field
and PQXDH prefix are not in its associated data. The session's AD still binds both identity keys and the session is
selected by the sender key, so I found no exploit, but a changed or stripped prefix is not detected on that path.
Recommendation: bind both (for example `SIGNAL_CTX` followed by the envelope context). That changes the wire, so it
needs an ADR and is not changed here.

**Fixed (follow-up commit, ADR-0296).** The call ctx is now `OM-CBOR [OM-CALL-SIGNAL-CTX-v2, sender, prefix]`. Calls
were in no release, so the old ctx is withdrawn rather than kept.

### F1-4 (Info): X25519 all-zero outputs are not rejected

Peer-chosen low-order points give an all-zero DH output. Every such input is chosen by the party it would hurt
(EK_A, ratchet keys), or is dual-signed (IK, SPK, OPK), so this matches Signal's design. Rejecting an all-zero output
would be cheap defence in depth.

**Fixed (follow-up commit).** `pqxdh::dh_checked` refuses a non-contributory result. It is used for every peer key in
PQXDH (both sides) and in the receiving DH ratchet step. Test: `tests/ratchet_hardening.rs`.

### F1-5 (Info): follow-up for F1-1

The stronger fix is to key sessions by (AccountID, DeviceID) and to make a DeviceCredential prove possession of its
X25519 key. Both change stored state or the credential, so they need an ADR. A device whose saved state already holds
a collision from before this fix is not cleaned when it loads (`reindex_peers` does not check); no such state should
exist in the beta.

## Checked and found sound

- Composite signatures: exact lengths, Ed25519 `verify_strict`, pure ML-DSA-65 with empty context; neither half can be
  stripped or swapped.
- PQXDH: ML-KEM public key validated before encapsulation; ciphertext length checked; prekeys bound to the
  credential and ACS head; bundle freshness floor raised only after the whole fetch verified; the AD omits the KEM key,
  which is acceptable because ML-KEM binds the encapsulation key into the shared secret.
- Replay: one-time keys deleted only after the first message decrypts; the last-resort ledger is checked before any
  secret work, recorded only on success, capped at 4096 and dropped only with its epoch's secrets. `handshake_id`
  omits `opk_id`, which is safe because only initiations with no one-time EC key are ledgered.
- Double Ratchet: every decrypt runs on a copy and commits only after AEAD success; AES-256-GCM-SIV with key and
  nonce derived per message from the message key and header hash; replays of current or skipped messages fail.
- Crossed initiation: the lower EK_A wins on both sides; only a holder of the initiator's identity key can trigger it.
- `Device::receive` writes the new state to the vault before it releases plaintext.

## Notes for later areas

- `om-core` pins OpenMLS `=0.9.0` (feature `groups-openmls`, gated on ADR-0187), not 0.10 as some project notes say.
  Area 6 will check which version the group code really uses.

## Verification

- `cargo test --workspace` (toolchain 1.98.1) passed, including the renamed selftest and the new
  `peer_ik_collision` tests.
- `make check` and `cargo clippy --workspace --all-targets -- -D warnings` passed. `make verify` was not run in full:
  it needs Node 24 and the TLC toolchain, and this workspace has Node 22.
