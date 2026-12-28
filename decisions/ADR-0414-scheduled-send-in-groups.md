# ADR-0414 — Scheduled send in groups

- **Status:** Accepted
- **Date:** 2026-12-28
- **Decided by:** operator delegation 2026-12-27 (keep building the parity gaps that need no decision), to fill the gap ADR-0368 point 8 left open. Fills silence only.
- **Scope:** `groups`, `reference_client_ui`. No wire object, registry or CDDL changes.
- **Amends:** ADR-0368 point 8 (the retry-safe send it asked for now exists, so scheduling is offered in groups). ADR-0224 point 3 gains the "refused for now" case below.

## Decision

1. **The schedule releases through `SendMessage`, which a group now takes.** Core routes it to the ordinary group send and records the operation id in the same step, so a release repeated after a crash makes one message. Plain words to the whole group: no files, mentions, reply or topic travel with it, and the box offers no schedule inside a topic.
2. **A busy group keeps the item.** A membership change still on its way, and slow mode, answer "not now". The item stays queued and is tried again after 1, 2, 4, 8, then every 15 minutes. A group the person left, or may no longer post in, drops it with the usual notice, which quotes the text.
3. **A scheduled message is not a reply** (ADR-0408). Core marks it in the messages it lists on the sending device only; the mark is read from the operation record and is not stored with the message or sent to anyone.

## Where did authority go?

Nowhere new. The sending device checks the person may post at the moment of release, and every receiver checks it as for any group message.
