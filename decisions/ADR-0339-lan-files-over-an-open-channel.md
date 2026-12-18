# ADR-0339 — Files offered straight from a device cross an open same-Wi-Fi channel through the existing direct-transfer driver (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive). Engineering web host only, behind the same-Wi-Fi host flag (`local_delivery` stays switched off for release, ADR-0335). No Core rule, frozen wire object, registry row, domain-separation label or audited text changes. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-18
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Implements:** [ADR-0158](ADR-0158-lan-delivery-profile-v1.md) section 8 ("A file request names the canonical BlobID and expected `ciphertext_digest`. The channel transfers the existing encrypted blob bytes in bounded frames") over the section 4 channel, with the receipt of [ADR-0194](ADR-0194-direct-transfer-integrity-receipt.md). Closes the slice [ADR-0336](ADR-0336-lan-messages-over-an-open-channel.md) decision 5 left open ("the engineering host does not yet build a direct-transfer driver").
- **Design sources read:** ADR-0158 sections 4, 6, 8 and 9; ADR-0194 in full; ADR-0336 in full; the direct-transfer driver (`direct-driver.ts`), the channel adapter (`lan-direct-channel.ts`), the sender and fetch state machines in `crates/om-core/src/direct.rs`, local-link and the engineering entry. The domain documents that `design_gate.py needs` lists for the touched paths (client distribution, 1:1 crypto, discovery, identity and the rest) were **not** read in full for this slice; it adds no authority, key, label, stored Core field or wire object, and every decision about what moves is still Core's.

## Context

Core has had the whole direct-transfer protocol since ADR-0194: the sender keeps the sealed object, answers a `fetch_blob` that carries the message's read capability, streams 16 KiB chunks, treats an `ack` as a claim and confirms only from an authenticated receipt; the receiver checks both digests and releases the receipt only after the host says the ciphertext is durable. The host driver for it exists and is tested over a loopback. What was missing was a transport: the web app passed none, so a file too large for the Home was offered "straight to their device" with no way to get there. Since ADR-0334 and ADR-0336 the engineering host holds an open `om-lan-v1` channel per contact.

## Decision

1. **The open channel is the transport.** When "Connect now" opens a channel to a contact, the frames that the key fetch and the message transfers do not take (`LocalLink.rest`) go to one direct-transfer adapter for that channel. The driver's `connect` uses the channel of the conversation that holds the message; its `listen` is served from any open channel of the profile. No other route, retry or connection is made for a file.
2. **Both directions on one channel.** Either person may have offered a file, so frames are routed by kind: `fetch_blob`, `ack` and `receipt` answer this device's offers; `object_begin`, `object_chunk` and `object_end` answer this device's fetch; an `error` reaches the fetch only when it names that fetch's request or transfer id, otherwise the serving side, where Core ignores ids it does not know. One fetch runs on a channel at a time; another waits for it to end.
3. **Ending a transfer never closes the channel.** The driver closes its side after each fetch and on a failure; that ends that side only. The channel, which also carries messages and the key fetch, closes only when the transport closes.
4. **The choice gates every frame.** A connect, and every frame toward this device's offers, reads the contact's same-Wi-Fi choice from Core afresh; with it off nothing is handed out and nothing is answered.
5. **The ciphertext cache.** The receiver's cache is a strict-durability IndexedDB store of the sealed object exactly as the message committed to; `put` resolves only after the transaction completes, so the receipt is never released for bytes not on disk (ADR-0194 section 2 (c)). Opening a received file again reads that copy and Core checks its length and digest before it opens; a changed copy is refused.
6. **Opening a file.** `attachments.open` for a file with no stored location (Core answers `not_found` to the Home fetch) goes to the driver when the host supplied one. Hosts without a driver are unchanged.
7. **Off in releases.** The transport and the cache are built only by the engineering entry; `local_delivery` stays off in signed releases.

## Where did authority go?

Nowhere new. Who may fetch is the read capability inside the sealed message, checked by the sender's Core; integrity is both digests and the receipt MAC in Core; the host routes frames and writes ciphertext. A channel peer learns nothing it could not already request with the capability it holds.

## Consequences

- Two people with the choice on and a channel open can hand each other files larger than the Home takes, while both devices are on the same Wi-Fi; "They have it" shows only after the receiver's device checked and stored it.
- Covered by a two-real-wasm-Core in-process test (`lan-direct.test.ts`): a file each way at once over one channel, commit before receipt, confirmation from the receipt, reopen from the cache, a changed copy refused, nothing with the choice off, nothing after close.
- **Still owed:** a run on two real devices over a real Wi-Fi network; offers re-armed after a restart still need the person to choose the file again. (Typing hints on the same channel, first listed here, were bound by the amendment below.)
- Independent review remains required and is not claimed.

## Amendment (2026-12-18): typing hints on the same channel

The engineering host now binds ADR-0288's typing controller to each channel "Connect now" opens. Typing frames that the channel's decoder hands on (`onTyping`) go to the controller for that conversation, and the controller's frames go out on the same channel. Nothing else changes: Core still holds both switches (off by default, Maximum's single-use confirmation) and every timing rule, and decides whether a hint qualifies; a hint never opens, wakes or retries a connection and never goes through a Home. In addition the host reads the contact's same-Wi-Fi choice afresh for every hint in either direction, as it does for file frames (decision 4): while the choice is off nothing is sent and nothing received is shown, even on a channel that is still open. The two switches and the line in the open conversation show only in the engineering build. A switch change is made durable through the runtime's commit path. No wire object, registry row, label or stored field changes, and ADR-0235's release gate (the independent metadata ruling and TYPE-04) stays open. Regression test: `carries typing hints on the same channel` in `apps/web/src/host/scope/lan-direct.test.ts`.

## Amendment (2026-12-18, ADR-0340)

Construction phase: this ADR's release gate is now evidence gathered after release, due before the stability phase, not a blocker for the first real release. See [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md) for what ships on and what stays off.
