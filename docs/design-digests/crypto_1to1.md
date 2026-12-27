# Design summary: crypto_1to1

<!-- sources: d18b5d4785840e248d7c395a8f281207b51f2de4b6256c0cd1ccd81594160e72 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Code that holds 1:1 keys or sessions reads the originals in full. These lines are what neighbouring work must not break.

## Profiles and floor
- Only reviewed, versioned CryptoProfiles are negotiated, never a mix of primitives; no profile id is edited in place; AccountID does not depend on any algorithm. [CRYPTOGRAPHY_AND_AGILITY §CryptoProfiles, not arbitrary primitive negotiation; CRYPTOGRAPHY_AND_AGILITY §AccountID must be algorithm-independent]
- The accepted `security_generation` per conversation type never goes down, not after restore, provider change or advisory; with no acceptable profile, sending stops. [CRYPTOGRAPHY_AND_AGILITY §Downgrade floor; ADR-0120 §Decision]
- v1: 1:1 is PQXDH plus Double Ratchet, hybrid against harvest-now-decrypt-later, no PQ healing; groups and group calls are not post-quantum. Never claim otherwise. [ADR-0118; ADR-0107]
- No home-made primitives or combiners; do not call dev or draft crypto production security; no AGPL or libsignal dependency; test providers cannot enter production builds. [PRODUCTION_CRYPTO_INTEGRATION_GATE §2. Do not invent OM cryptography; PRODUCTION_CRYPTO_INTEGRATION_GATE §9. Security language; ADR-0118]
- Signed bytes follow the frozen CDDL and registries; assigned values are never reused. [ADR-0119 §Decision]

## Sessions (what a caller must keep)
- Recipients come only from a validated AccountControlState, rechecked at every encrypt, fan-out and retry, never from a provider list. [ONE_TO_ONE_SESSION_MANAGEMENT §3. Authority source; ADR-0120 §Decision]
- Persist before send; make dedupe and session state durable before acking the relay. [ADR-0120 §Decision]
- Every receive passes the expected relationship context; an initiator must match exactly one active device credential. [ONE_TO_ONE_SESSION_MANAGEMENT §3. Authority source]
- Sealed delivery has no clear-sender fallback; outer decryption is never sender authentication. [ONE_TO_ONE_SESSION_MANAGEMENT §3.1 Sealed delivery]
- One logical message id across per-device envelopes. [ONE_TO_ONE_SESSION_MANAGEMENT §4. Logical-message identity]
- Ordinary messages get no extra durable account signature. [ADR-0063]

## Keys, backup, sync
- Never back up or restore ratchet state or prekey secrets; a restored install is a new device with fresh keys. [ADR-0120 §Decision; ASYNC_KEY_MATERIAL §7. Restore and persistence]
- Prekey bundle generations only go up, shared across providers; a rotated provider never resets them. Running out never weakens the handshake. [ASYNC_KEY_MATERIAL §4. Signed-prekey generation; ASYNC_KEY_MATERIAL §9. Depletion]
- One-time keys are fetched only with a capability the owner issued. [ASYNC_KEY_MATERIAL §2.1]
- Linking a device always notifies the other devices. [MULTI_DEVICE_SYNC §2026-09-24 device-link visibility]
- Account-private sync carries drafts, listed preferences and read marks only, never authority, keys or floors; a removed device gets nothing new. [MULTI_DEVICE_SYNC §Account-private sync; ADR-0409]
- A linked device makes its own provider admission; no provider credential is sent or synced, and it ends when the device is removed. [MULTI_DEVICE_SYNC §Delivery; ADR-0377]
- A device owes every other eligible device each 1:1 chat it holds until it knows that device's routes there; handed over only between own devices, never to a removed one. Groups follow over the same lane once every member's app accepts it (ADR-0380). [MULTI_DEVICE_SYNC §Delivery; ADR-0378]
