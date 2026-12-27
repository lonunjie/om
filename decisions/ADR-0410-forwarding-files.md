# ADR-0410 — Forwarding a message with files (delegated; additive)

- **Status:** Accepted (delegated design decision; additive). It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-27
- **Decided by:** features agent under the operator's delegation of 2026-12-11 and of 2026-12-14, on the parity gap list of [`2026-12-27-state-for-the-next-agent.md`](../docs/handoff/2026-12-27-state-for-the-next-agent.md).
- **Builds on:** ADR-0315 (forwarding text, whose rule 4 left files for later), ADR-0368 (files and forwarding in groups), [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) "Forwarding and provenance": copied media is sealed again for the destination with a fresh BlobID.

## Decision

1. **Core seals each file again.** The host fetches the source file's ciphertext as it does to open it, and Core opens it with the source's own reference and seals the same bytes as a new object. The plaintext never leaves Core, and the sender of the source sees nothing new.
2. **The intent names the copies.** `ForwardMessage` gains `attachments`: one prepared blob id per source file, in the source's order. Core records which message and position each copy was made from and refuses anything else, so the UI cannot put another file under the forwarded words. A copy is used once.
3. **What travels.** The words and the files, with their names and media details. A voice note or video note stays one. Nothing else of the source goes: no reply link, mention set, chat, message id or author.
4. **What is still refused (`invalid`).** A place, contact card, link preview, sticker, sticker pack or poll; a disappearing or view-once message; a file passed straight between devices (no stored object to read); a missing, extra or foreign copy.
5. **Groups.** A group may be the source or the destination, under the destination's own upload permission.

## Where did authority go?

Nowhere new. The forwarder authors a new message with new objects. Core decides what may be copied.

## Consequences

- A forwarded file takes the forwarder's storage on their own delivery service for the usual time.
- Stickers, packs, places and cards stay follow-up work.
