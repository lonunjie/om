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

## 2026-12-14: the reply travels on a live channel

- **Responder** (`createLanAsyncKeyReplySender`, `packages/om-core-wasm/src/lan-async-key-transfer.ts`): the
  `sendBundle` adapter sends each sealed reply as one LAN object transfer, `object_kind` 1, `transfer_id` = request id,
  through the Core transfer window, and routes that transfer's acknowledgements. At most 16 replies at once; a wrapper
  over 140,000 bytes, a repeated request id or a full table drops the reply, and the requester's request expires.
- **Requester** (`createLanAsyncKeyFetcher`): sends the Core-minted fetch frame, receives only a transfer whose id is a
  request it is waiting on, with `object_kind` 1 and the same size bound, checks the declared SHA-256, then hands the
  bytes to `lanAsyncKey.open`. An error frame for the request, a digest mismatch or a refusal all give `null`.
- **Channel drivers:** `createLanSender` and `createLanReceiver` take an optional `asyncKeyRouter` that sees each frame
  first, so a reply transfer can no longer take over the receiver's own transfer.
- **Reading of ADR-0312 rule 2 ("receipts are unchanged"):** the reply is a fetch answer, not an offer under ADR-0194,
  so neither side sends or waits for an `object_receipt`. Acknowledgements move the window only. The requester's Core
  accepts at most one reply per recorded request, which is the only confirmation the fetch needs.
- **Check:** `lan-async-key-transfer.test.ts`, two real devices on the engineering module over an in-memory ordered
  channel: the reply arrives as begin, chunks, end with no receipt and opens once; a second fetch with the same
  capability gets the denial frame; a chunk altered in transit fails the digest; an unknown capability is refused.

## Left

- Carrying the issued capability to the peer inside the relationship. The design names the capability
  ("relationship-scoped key-material fetch capability", ADR-0158 §6 item 5) but no in-relationship message carries it
  yet; that needs a wire decision (an ADR), so it was not invented here.
- Starting a session from a bundle fetched over the LAN.
- Wiring both adapters into the web host's LAN channel (`packages/om-web-platform/src/lan/`).
