# AI crypto review, area 5: sealed delivery and message requests

AI crypto review · 2026-12-12 · area 5 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit. The beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

- Read in full for area 1 the same day: the six domains the design gate names for `flows.rs` and `crypto/` (crypto_1to1,
  discovery_first_contact, identity_control_recovery, metadata_privacy, relay_reachability, time_ordering_events).
- Not read in full: SEALED_SENDER_DELIVERY_PROFILE.md, ADR-0131, ADR-0135, ADR-0142, ADR-0144, ADR-0147, ADR-0181 and
  ADR-0194. Their rules were taken from the code comments, which cite them section by section. No code changed.

## Code reviewed

- `crypto/hpke.rs` in full: the MLKEM768-X25519 KEM (draft-ietf-hpke-pq-05, kem_id 0x647a), key derivation, the
  combiner, the RFC 9180 key schedule, the nonce sequence, the MessageRequest `info`, and the draft's own test vectors.
- `crypto/delivery.rs` in full: route binding, `info` and `aad`, padding buckets, sealing and opening, key records.
- `flows.rs`: `on_message_request` (the invite mailbox) and `process_session_wrapper` (sealed delivery acceptance,
  replay records and their collection).
- `crypto/direct_receipt.rs` in full.

## Findings

No security flaw found. Two notes:

- **N5-1 (note): the hybrid KEM does not reject an all-zero X25519 result.** A low-order X25519 point in `enc` gives a
  known X25519 share. This is what the draft specifies, and the combiner hashes the ML-KEM secret, both ciphertext halves
  and the recipient's X25519 key, so the result stays secret while ML-KEM-768 holds. Recorded so a later reviewer does not
  have to rediscover it; no change.
- **N5-2 (note, by design): outer HPKE never authenticates the sender.** The code says so and does not treat it otherwise:
  a sealed delivery is authenticated by the inner session, and a MessageRequest by the requester's own intro-key
  signature over a payload that names the ticket and request key. A first contact is a self-asserted key until the two
  people verify each other.

## What was checked and found sound

- **KEM and key schedule.** The KEM is the draft's MLKEM768-X25519 with its SHA3-256 combiner and SHAKE256 key
  derivation, checked against the draft's published vectors; the ML-KEM public key is validated before encapsulation; the
  key schedule is RFC 9180 base mode with HKDF-SHA256 and ChaCha20-Poly1305; each context seals once.
- **Sealed delivery binding.** `info` binds the crypto profile, the delivery key id and a hash of the relay URI and
  deposit capability, so a wrapper cannot be moved to another route or key. `aad` binds the type, version, profile, key id,
  delivery id, expiry and padding bucket. Padding is inside the AEAD to one of five sizes, and the opener checks that the
  length field picks the same bucket.
- **Acceptance order.** Bounded size and schema check, then the durable replay record (same key and id with a different
  wrapper is refused, an exact repeat is idempotent), then the delivery key by id, its route (one we poll and have not
  closed), its expiry, a wrapper expiry no later than the key's, then the HPKE open. The replay record and the inner
  acceptance commit in one transaction. Tombstones are kept for exactly the window the opener accepts (expiry plus 300 s),
  so a wrapper can never outlive its tombstone.
- **MessageRequest.** Cheap stateless checks, the persisted first-contact limiter and the exact ticket and request-key
  match all come before decapsulation. `info` binds the ticket id and the request-key digest, so a request cannot be
  moved to another invite. The payload must name the same ticket and key, its descriptor must be signed by the same intro
  key and still live, and the reply key must be bound to the reply route in the same request and expire within the
  bootstrap window. A single-use invite is consumed, a reusable address takes one request per requester, and a requester
  blocked while pending stays blocked.
- **Direct-transfer receipt.** The receipt key is derived from the content key with the ciphertext digest as salt and the
  blob id in `info`, and the tag covers the transfer id, blob id, length, digest and a possession hash over the whole
  ciphertext, so a receipt proves the sender held this exact object for this transfer.
