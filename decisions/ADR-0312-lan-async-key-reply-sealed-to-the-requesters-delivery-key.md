# ADR-0312 — The LAN async-key reply is sealed to the requester's established delivery key (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive). Supersedes [ADR-0280](ADR-0280-lan-async-key-requester-sealer.md). `local_delivery`, `scope-engines` only: off in releases, and no release host supplies the responder. No wire, registry or audited text changes. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-12
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-12 ("Complete as many as you can autonomously. Make the best decisions to reach our goal for this messaging app.").
- **Builds on:** [ADR-0158](ADR-0158-lan-delivery-profile-v1.md) §§5–7 (an ordinary `SealedDeliveryEnvelope` over the LAN channel; reachability never authenticates; `fetch_async_key` returns a signed `AsyncKeyBundle` only under relationship authority), [ADR-0279](ADR-0279-lan-async-key-fetch-responder.md) (the responder, its capability table and its uniform denial), ADR-0142 (sealed delivery), the frozen `lan_object_kind` registry (1 = `sealed_delivery_envelope`).

## Context

ADR-0280 left the reply unserved because the only sealing primitive binds a ciphertext to a relay route and a LAN reply seemed to have none. But every active relationship already holds what that primitive needs: the requester's established delivery key, signed by the requester's device and bound to one of the requester's own routes. Sealing to that key and route is not a placeholder binding: it produces exactly the `SealedDeliveryEnvelope` the requester would receive at that route, which ADR-0158 §5 already allows to travel over the LAN channel.

## Decision

1. **Sealed object.** The responder seals its signed `AsyncKeyBundle`, byte for byte, as the inner plaintext of an ordinary `SealedDeliveryEnvelope` (profile 1, bucketed and padded) to the requester's established, non-bootstrap, unexpired delivery key, with that key's own route (`relay_uri`, `capability`) in the route binding. The first unexpired route in the requester's published order that has such a key is used. With none, the fetch gets the uniform `Unavailable`. The wrapper expires after 300 seconds, or with the key if sooner.
2. **Carriage.** The sealed bytes go back as one LAN object transfer with `object_kind` 1 (`sealed_delivery_envelope`) and `transfer_id` equal to the request id. Transfer framing, digests and receipts are unchanged.
3. **Requester table.** The requester's Core mints the request id and records it, with the relationship, in a volatile table of at most 16 entries that expire after 60 seconds. A reply is accepted once, for that relationship, before expiry; taking it uses the request up whatever the outcome. Blocking, ending or retiring the relationship, or a device change, drops its requests.
4. **Open and verify.** The requester opens the wrapper only with one of that relationship's own delivery keys on a route it still polls, then checks that the inner bytes are an `AsyncKeyBundle` and verifies it with the ordinary rules against the relationship's pinned account state and the peer device's credential (`verify_fetch`). Only then are the bundle bytes returned. Every failure is the same `unavailable`.
5. **Why sealed although the channel is encrypted.** Rendezvous, signalling and DTLS are capability only (ADR-0158 §7, algorithm 8 step 4). Sealing to a key the requester's device signed means only that device reads the bundle, even if a LAN seed or a channel leaked.
6. **Domain.** The same delivery key and route also carry the requester's ordinary messages. The two inner types are self-describing signed objects with distinct labels, and the requester only treats an inner as a bundle for a request it recorded. A reply replayed into the requester's mailbox fails inner parsing there, like any malformed inner.

## Consequences

- Two devices with an active relationship can exchange the key bundle over a LAN channel end to end in the engineering build: issue, request, sealed reply, open and verify. A replayed request, a second or late reply, a tampered wrapper and a wrapper opened by the wrong device all fail the same way.
- Not in this slice: carrying the issued capability to the peer inside the relationship, the host adapter that sends the reply as a transfer on a live channel (`sendBundle`), and starting a session from a bundle fetched over the LAN. The Home path still covers all three.
- Independent review remains required and is not claimed.
