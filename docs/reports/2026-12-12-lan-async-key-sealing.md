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

## 2026-12-14: the grant travels inside the relationship, and the bundle starts a session (ADR-0321)

Design sources read: ADR-0158 (whole, incl. section 6), ADR-0279, ADR-0312, ADR-0285 (in-session kinds) and the Core
code touched (in-session dispatch, `send_control`, `on_device_keys`, the responder and requester tables). The other
documents the design gate lists for crypto_1to1, discovery, identity, metadata, relay and time were checked in outline
only; the change adds a control payload on the existing session and reuses the existing session start.

- **Grant** (`Core::lan_async_key_grant`): issues a capability (at most 7 days) and sends it to the peer device as
  Core-local in-session kind 21 `{0: 21, 1: 1, 2: capability, 3: expires_at}` on the ordinary session and route.
- **Holding** (`flows/lan_grant.rs`): accepted only from the relationship's current peer device while it is active;
  at most 4 per relationship, memory only, bound to its canonical id and peer device. Release builds ignore kind 21.
- **Using** (`lan_async_key_request_held`): Core takes the held grant that expires first and makes the fetch frame;
  the host never sees the capability.
- **Session** (`lan_async_key_open_session`): open and verify as before, then the same `on_device_keys` path as a Home
  fetch starts the session when there is none. A bundle that arrives when a session already exists, from either path,
  no longer replaces it.
- **Engine ops:** `lan_async_key` ops `grant`, `request_held`, `open_session` (`{sent|started, step}`).
- **Check:** `crates/om-core/tests/lan_async_key_session.rs`, two devices on the loopback network: the grant arrives
  over the session, is used once, the LAN-fetched bundle starts Bob's session after both lost theirs and messages flow
  both ways; a later bundle keeps the existing session; retirement drops held grants. Regression runs: session_reset,
  devices, device_link, device_notice, fan_out, peer_head, prekey_rotation, peer_ik_collision, lan_async_key.

## Left

- The typed TypeScript client for `grant`, `requestHeld` and `openSession`, and wiring the fetch and reply adapters into
  the web host's LAN channel (`packages/om-web-platform/src/lan/`).
- Grants and the responder's table are memory only, so a restart on either side voids them; keeping a capability at
  rest needs its own decision.
- A two-device test on the engineering wasm module (`scope-engines.test.ts`) for the three new ops, in the batched run.
