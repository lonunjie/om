# ADR-0302 — Device link: what follows the approval is sealed to one-time keys of the new device (delegated; wire)

- **Status:** Accepted for engineering. Amends ADR-0192 section 4 for the response direction after approval (additive
  pointer there). Changes the device-link wire: device linking is in the beta, so a device on a build before this
  change and one after it cannot link to each other (section 5). No security claim: the beta keeps saying "not
  independently audited; no security claims".
- **Date:** 2026-12-12
- **Decided by:** crypto review agent, from finding F3-1 of the AI crypto review done at the owner's direction
  ([`2026-12-12-ai-crypto-review-area-3-device-linking.md`](../docs/reports/2026-12-12-ai-crypto-review-area-3-device-linking.md)),
  under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them
  yourself. Decide well.").
- **Scope:** `core_kernel`, the device-link ceremony of ADR-0192: two new request fields, the approval envelope's
  `enc` field, and the key that seals the approval and everything after it. The link format, `CTX`, `ceremony_id`,
  the four link keys, the associated data, the comparison code, the approval binding, the continuation form of
  ADR-0195 and every vector of `device-link-ceremony-vectors.json.gz` are unchanged.
- **Builds on:** ADR-0192, ADR-0195,
  [`MULTI_DEVICE_SYNC.md`](../docs/architecture/crypto/MULTI_DEVICE_SYNC.md) (the `DeviceHistorySnapshot` is encrypted
  for the new device after explicit account authorization), ADR-0131 and
  [`CRYPTOGRAPHY_AND_AGILITY.md`](../docs/architecture/crypto/CRYPTOGRAPHY_AND_AGILITY.md) (hybrid X25519 + ML-KEM-768).

## Context

Every ADR-0192 key comes from what the link carries: the secret `S`, both capabilities, the Home and the expiry. The
link is shown as a QR code or typed, so anyone who sees it during its five minutes holds all four keys and the
response queue's receive capability. Such a person cannot link a device (one request per offer, and the person
compares the code), but until now they could read the response queue and open the approval, every conversation handed
over (peer accounts, credentials and delivery routes) and every history chunk (the person's older chats). Nothing on
either device showed it. [`MULTI_DEVICE_SYNC.md`](../docs/architecture/crypto/MULTI_DEVICE_SYNC.md) says the snapshot is encrypted *for the new device*; the
construction encrypted it for anyone who saw the link.

## Decision

### 1. Request

The new device draws a fresh X25519 secret `x` and a fresh 64-byte ML-KEM-768 seed for this ceremony only, and adds
two fields to the request (`M_REQUEST`): key 7, `X25519(x)` (32 bytes); key 8, the ML-KEM-768 encapsulation key
(1184 bytes). The comparison code is a MAC over the exact request bytes, so a replaced key 7 or 8 shows as a code
mismatch, exactly as a replaced device key does.

The existing device takes a request only if key 7 is 32 bytes and key 8 is 1184 bytes and passes the FIPS 203 input
check. A request without them is not a request (it is dropped, as a malformed one is).

### 2. Response key

On approval the existing device draws a one-time X25519 secret `e` and encapsulation randomness, and computes:

```text
dh      = X25519(e, request key 7)          refused if non-contributory (low order)
(ct, ss) = ML-KEM-768.Encaps(request key 8)
enc     = X25519(e) || ct                   32 + 1088 = 1120 bytes
K_post  = HKDF-SHA-256(salt = K_resp, IKM = dh || ss,
                       info = OM-CBOR [ "OM-DEVICE-LINK-CEREMONY-RESPONSE-KEY-v1", ceremony_id,
                                        request_digest, enc ])
```

`K_resp` and `ceremony_id` are ADR-0192's; `request_digest` is SHA-256 of the exact request bytes, as in the
approval binding. The label is registered (`kdf` use). The combiner binds both shared secrets, both ciphertext halves
and the request, so a person who knows `K_resp` but neither shared secret learns nothing about `K_post`, and an
attacker who later breaks X25519 still needs the ML-KEM secret.

### 3. What is sealed under it

The approval (inline or continuation manifest), every continuation chunk, every roster entry and every history chunk
are sealed under `K_post` with ADR-0192's AEAD, nonce rule and associated data (role 2). The approval envelope
carries `enc` in its `enc` field, which is otherwise random filler of exactly 1120 bytes (the profile-1 HPKE `enc`
length), so the envelope shape and size the Home sees do not change. The refusal (`M_REJECT`) stays under `K_resp`:
it carries nothing but the request nonce. The request direction (request, introductions) is unchanged: its queue is
read only by the existing device, whose receive capability is not in the link.

### 4. The new device

Before the approval, the new device opens a response message under `K_resp` (only a refusal is accepted that way) or
derives `K_post` from the envelope's `enc` and its own one-time secrets. It keeps `K_post` only if the message it
opens is an approval, then opens every later response message under the stored `K_post` alone. An approval that
opens under `K_resp` (an older existing device) is refused and the ceremony ends, because accepting it would make the
history that follows readable to anyone who saw the link. `x`, the seed and `K_post` are wiped at every end of the
ceremony, with `S` (ADR-0192 section 6.4).

### 5. Versions

Both devices need a build with this change. Between an older and a newer build the ceremony does not complete: an
older new device's request is dropped by a newer existing device, and an older existing device's approval is refused
by a newer new device. The link is five minutes old at most, so the cost is updating the other device and showing a
new link. A distinct copy for this case is not added: the flows end as "ran out of time" and "could not link".

## Where did authority go?

Nowhere new. Approval is still exactly one `link_messaging` successor authorized by the parent state, verified by the
new device with the binding and the notice. The new keys give confidentiality to the new device for what the existing
device hands over; they authorize nothing.

## Consequences

The residuals of ADR-0192 stand: a person who approves despite a code mismatch links the attacker's device, and then
the history goes to that device. Someone with the link can still remove items from the response queue (denial of
service, report finding F3-3). The request grows by about 1.2 KiB, to about 3.3 KiB, and stays in the 4 KiB padding bucket it was
already in; the approval's inline threshold is unchanged because `enc` replaces filler of the same size.

## Cross-check

The response key was checked against an independent Python construction (`hashlib`/`hmac` HKDF-SHA-256 and a
hand-written canonical CBOR encoder) with fixed inputs: `K_resp` = 32 × 0x11, `ceremony_id` = 32 × 0x22,
`request_digest` = 32 × 0x33, `dh` = 32 × 0x44, `ss` = 32 × 0x55, `enc` = bytes `i mod 256` for `i` in 0..1120,
giving `66cd0f48787f13e2443ad7e082ca79c4f3a244bcec3f3a690d6a8b33008563f1`. The Rust test
`the_response_key_matches_the_independent_construction` replays it. X25519 and ML-KEM-768 are the crate primitives
already used by PQXDH.

## Build notes

- `crypto/link_ceremony.rs`: `LBL_RESPONSE_KEY`, `response_keys_ok`, `response_encap`, `response_decap`,
  `response_key`, `CeremonyKeys::with_resp`.
- `flows/ceremony.rs`: request keys 7 and 8; `on_link_request` refuses a request without them; `approve_inner` seals
  the approval with `enc` under `K_post` and the chunks, roster and history under `K_post`; `on_join_inbound` derives,
  stores and uses `K_post` and refuses an approval under `K_resp`.
- `state.rs`: `LinkJoin.resp_x25519`, `resp_kem_seed`, `resp_key` and `LinkRequestRec.resp_x25519`, `resp_kem`
  (serde defaults), wiped by `scrub_terminal_links`.
- Tests: `someone_who_only_saw_the_link_cannot_read_what_follows_the_approval` (integration: every response deposit
  fails to open under the link's keys, and the link still completes), `an_approval_under_the_link_keys_alone_is_refused`,
  `a_request_without_response_keys_is_dropped`, `the_response_key_depends_on_both_halves_of_enc`, and the two
  `response_key_tests`.

## In plain words

Before, anyone who photographed the code shown when you add a device could read the chats copied to the new device.
Now those chats are locked to keys only the new device has. Both devices need the update to link.
