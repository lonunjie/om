# ADR-0352 — A 1:1 chat whose every route and delivery key ended comes back through a fresh introduction between the same two people, in the same thread (delivery and first contact, by delegation; closes the ADR-0350 residual, amends nothing)

- **Status:** Accepted.
- **Date:** 2026-12-19
- **Decided by:** the project's coordinating agent by delegation, under the operator's direction of 2026-12-14, 2026-12-18 and 2026-12-19 ("decide well", push good work; construction phase, no mature-product gates).
- **Amends:** nothing. [`REACHABILITY_AND_OBJECT_REPAIR.md`](../docs/architecture/delivery/REACHABILITY_AND_OBJECT_REPAIR.md) section 2 already says that after the loss of every known route, recovery needs an independently discoverable path such as "an authenticated recovery descriptor exposed through a previously known discovery identity, direct QR/contact exchange", and that otherwise "manual rediscovery/contact exchange may be required". ADR-0206 already re-links a thread by AccountID after a fresh introduction when the contact recovered their account. This ADR applies that same re-link when the contact's device is the same and the old chat can no longer reach it. No wire object, label, registry entry, vector or stored field changes.
- **Design sources read:** REACHABILITY_AND_OBJECT_REPAIR.md in full; ADR-0350 and ADR-0206 in full; ADR-0351's handoff; the first-contact Accept/Bind/Hello code, `check_reconnect_binding`, `relink_is_current`, `relink_ready`, the session-replacement rule in the inbound path, `peer_targets` and `renew_routes` in `crates/om-core/src/flows.rs` and `flows/recovery_peer.rs`; the address flow header in `flows/address.rs`. Not read in full: the other documents `design_gate.py needs` lists for `crates/om-core` (crypto, discovery, identity, metadata and time domains), including ONE_TO_ONE_SESSION_MANAGEMENT section 7, which is applied here only as the code states it.

## Context

ADR-0350 renews a 1:1 chat's routes and delivery keys at half their 90-day life, but a renewal can only go out while the device can still seal to the contact. When both phones are off from about day 40 to past day 90, every route and key each side holds for the other ends, neither can send its renewal, and the chat is dead for good on both sides. The Home keeps nothing past a week, so nothing that was sent before can help. This is the "catastrophic known-route loss" case of REACHABILITY section 2.

The cheapest independently reachable path that already exists is a fresh introduction: a new invite link passed through any other channel, or a look-up of the contact's published `name@domain` (ADR-0290). Before this ADR that introduction produced a second chat with the same person, while the old one stayed unusable, and the second chat's first session was refused because each device holds one session per peer device (`SessionConflict`), so the handshake never finished.

## Decision

1. **Recognize the lost chat.** When a fresh introduction binds (Accept on the requester, Bind on the inviter) and its verified account chain reaches the head pinned in an active, unblocked chat with the same account and the same device, and that old chat cannot seal to any of the contact's devices (every RelaySet entry or every established delivery key for it has ended, for the first-contact device and every other device we know), the fresh relationship is marked to re-link into the old chat, as ADR-0206 does after a contact's account recovery.
2. **The fresh introduction is the ask for a new session.** While that fresh relationship is still being bound, its first session initiation from that same device replaces the session we hold with the device (the "only when we asked" rule of session replacement). Nowhere else does this change: a reachable chat, a different device, or any other relationship keeps the existing rule.
3. **Same thread, history kept.** After the normal handshake the existing re-link moves the fresh relationship's wire identity, mailbox and session under the old conversation id, keeps the person, nickname and verification, and keeps the old messages in the thread as read-only history. Messages still waiting to go out on the dead chat are marked not sent. The chat then renews like any other (ADR-0350). There is no second chat.
4. **Nothing automatic leaves the device.** A person still passes the invite or looks the address up, and the other person still accepts the request, exactly as for a new contact. Nothing is published that was not before.

## Where did authority go?

Nowhere new. The fresh introduction is verified by the existing first-contact rules, and the re-link happens only for the account and device the old chat already pinned. A chat that can still send is never replaced, so an introduction cannot be used to take over a working chat; and the session replacement is limited to the device that the person just accepted a fresh introduction from.

## Residual

- If only one side can still reach the other when the introduction binds, only the side that cannot reach re-links; the other keeps the old chat beside the new one. One-sided loss repairs itself first in practice, since the side that can still seal renews on its first maintenance pass (ADR-0350).
- Nothing tells the person that a chat is lost before they try to send; a send is refused as unavailable. A clear "ask them for a new invite" prompt in the UI is not built.
- An automatic recovery descriptor (REACHABILITY section 2) that needs no new invite is not built.

Design-Departures: none.
