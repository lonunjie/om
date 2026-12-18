# OM web 0.2.1 (beta)

> **Superseded (2026-12-18, ADR-0340):** OM is in its construction phase and makes no public release until its internals are solid. This release preparation is not to be revived; see [`ROADMAP.md`](../../ROADMAP.md).

OM is in beta. It has not been independently audited, and we make no security claims.

This update lets you mute a chat, fixes how a new device is linked and protects requests to your address better.

## New

- **Mute a chat** for 8 hours, a week or until you turn it back on, from the chat's details. It applies on this device only; messages still arrive, and alerts while OM is closed stop for that chat.

## Fixed

- **Linking a new device.** Someone who saw the link code during its five minutes could read the chats and history being copied to the new device. Now only the new device can open them. Both devices need 0.2.1 to link: update the device you already have before you link a new one.
- **Requests to your address.** The key that opens message requests sent to your name@domain address now changes each time the address is renewed, so a key taken from a lost device opens only about two weeks of requests, not all of them.
- A smaller fix from the review of device linking.

## Not in this release

Group chats (Rooms), calls, stickers and custom reactions are built but stay off. Group chats will come in a later release.
