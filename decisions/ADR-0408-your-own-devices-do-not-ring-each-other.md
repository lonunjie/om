# ADR-0408 — Your own devices do not ring each other

- **Status:** Accepted. Asked for by the operator (Majal, 2026-12-27: "Can notifications also be synced? Like notif in phone and desktop, then when i open the desktop notif, the phone notif will clear?"); the details are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them.
- **Date:** 2026-12-27
- **Class:** local behaviour between one account's own devices. No wire format changes, and nothing another person can learn changes.
- **Amends:** nothing. **Builds on:** ADR-0387 (the quiet deposit), ADR-0210 (the empty push and the one generic notice), ADR-0356 (quiet deposits are held first as free use runs out).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`, `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`; the constitution digest; the summaries of `discovery_first_contact`, `provider_deployment_supply_chain`, `relay_reachability` and `time_ordering_events`.

## Context

A message a person sends from one device is copied to their other devices. The copy was deposited like any other
message, so writing on the desktop could raise "New message" on the person's own closed phone. A notice that was already
showing stayed until OM was opened on that device.

A closed phone cannot be told to remove a notice. The push is empty (ADR-0210), the service worker reads nothing, and a
browser requires a visible notice for every push it delivers. So only a running OM can act on what it learns.

## Decision

1. **Copies to your own devices are quiet** (ADR-0387): no push is sent for them. This covers message copies and the
   other records devices of one account send each other, and group frames addressed to your own devices.
   Account control messages (a change to the set of devices) and recovery notices still ring.
2. **Never late.** If the Beacon will not take such a copy quietly, because it is too old to know the quiet path or is
   holding quiet deposits to save free use (ADR-0356), the host sends it the ordinary way at once.
3. **A reply means read.** When a device learns that the person wrote in a chat, on any of their devices, the messages
   that stand above that reply count as read there.
4. **The notice closes when nothing is left.** If that leaves no chat unread and no request waiting, a running OM
   removes its "New message" notice.

## What others can learn

- Other people: nothing new.
- The person's own Beacon can tell that a quiet deposit is one it must not announce. It already saw this for receipts
  and live location moves, so it learns that such a deposit is one of those or a copy between the person's own devices.

## Not covered

- A phone with OM closed keeps a notice it already shows until OM is opened. A native app could clear it later.
- Opening a chat without replying is ADR-0409.
- The Android app's own background listener still raises a notice for any new item, quiet or not.
- A message that goes out from the schedule is not a reply on the device that sends it, since it was written earlier
  (rule 3 is about the person writing now). Another of your devices cannot tell it from one written now, and still
  counts it.
