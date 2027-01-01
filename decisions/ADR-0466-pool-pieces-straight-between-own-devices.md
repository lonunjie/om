# ADR-0466 — Pool pieces straight between a person's own devices

- **Status:** Accepted
- **Date:** 2027-01-01
- **Decided by:** operator (2027-01-01: build it), accepted by operator delegation for the details below.
- **Scope:** `core_kernel`, `reference_client_ui`. No frozen object, frame, label, Home API or provider call changes.
- **Builds on:** [ADR-0464](ADR-0464-phones-and-computers-as-pool-members.md) (its "Not built" asked for this decision),
  ADR-0158 (`LanDeliveryProfile-v1`), ADR-0150 (direct transfer never falls back to plaintext).

## Decision

1. **The channel is ADR-0158's, between two linked devices of one account.** The same `om-lan-v1` data channel, the
   same sealed `LanSignalEnvelopeV1` codes, the same frames and bounds. The codes are sealed under the LAN seed the two
   devices already share through their own-device relationship, and pass as a QR code or pasted text.
2. **Only by a press on both devices.** Nothing is advertised, listened for or discovered, and there is no new setting.
3. **Own devices only.** Core names the devices: linked, eligible, of the same account, with a seed, and not this one. It
   is asked again before each piece is sent or asked for. A code from anyone else does not open. The channel is refused
   under any protection level above Recommended and on an identity that is being closed.
4. **Only pool pieces cross.** A device asks with `fetch_blob`; the other answers only for a piece of a file its list
   shows, that it keeps itself. The capability field carries the pool id: it scopes the request and grants nothing.
5. **Same sealed bytes.** The piece travels as stored in every place. The receiver takes no more than the size the list
   names, checks the transfer digest, and uses the piece only once it matches the list. Stores are asked first. There is
   no plaintext fallback.
6. **Bounds.** 16 KiB chunks with backpressure, one request at a time each way per device, a few waiting at most, and an
   idle channel is closed. The channel lives with the identity profile that opened it.

## Not built

- Connecting by itself through the own-device relationship or a Beacon. ADR-0158 carries its codes only by local means;
  sending them another way needs its own decision.
- Passing the file list over the channel: a device still learns what the pool holds from the stores.
- Any other file or message over this channel.

## Where did authority go?

Nowhere. Each device serves sealed bytes to a device that already holds the keys to them. No store or Beacon learns of
the channel.
