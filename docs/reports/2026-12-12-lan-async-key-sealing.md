# LAN async-key reply sealed to the requester (ADR-0312)

Date: 2026-12-12. Scope: `local_delivery`, engineering build only (`scope-engines`). Off in releases. No security claim.

## What was built

- **Responder** (`Core::lan_async_key_handle`): an authorized fetch now gets this device's signed AsyncKeyBundle sealed
  as an ordinary `SealedDeliveryEnvelope` to the requester's established delivery key and that key's own route
  (ADR-0312 rule 1). No usable key, or any other failure, is the same `Unavailable` frame as before.
- **Requester** (`lan_async_key_request`, `lan_async_key_open`): Core mints and records the request id (16 at most,
  60 seconds), accepts one reply for it, opens it only with the relationship's own delivery key on a route it still
  polls, and returns the bundle only after `verify_fetch` against the pinned account state and the peer's credential.
- **Engine and TypeScript:** `lan_async_key` ops `request` and `open`; `lanAsyncKey.request` / `.open` in the typed client.
- ADR-0280 is superseded.

## Checks

- Two real devices on the engineering module (`scope-engines.test.ts`): Alice issues, Bob requests, Alice's reply is
  sealed and bucketed, Bob opens and verifies it once; a tampered wrapper, a reply to another request, Alice opening
  Bob's reply, a second open and a replayed request all fail the same way; block and retirement still deny.
- Requester table unit tests (`crates/om-core/tests/lan_async_key.rs`): once only, wrong relationship, late reply,
  retirement, full table.

## Left

- Carrying the issued capability to the peer inside the relationship.
- The host adapter that sends the reply as a transfer on a live channel (`sendBundle`, object kind 1, transfer id =
  request id).
- Starting a session from a bundle fetched over the LAN.
