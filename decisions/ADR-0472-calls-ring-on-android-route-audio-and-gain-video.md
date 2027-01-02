# ADR-0472 — Calls ring on Android, choose earpiece or speaker, and gain video without renegotiating

- **Status:** Accepted by operator delegation, 2027-01-02.
- **Date:** 2027-01-02
- **Scope:** `calls` and the Android host. No wire object, key, route, Home operation or Core rule changes.
- **Builds on:** ADR-0210, ADR-0218, ADR-0219, ADR-0220, ADR-0364.
- **Source:** the operator's first-use feedback ([report](../docs/reports/2027-01-02-first-use-feedback.md)).

## Design sources read

In full: [`LIVE_CALLS_UX.md`](../docs/ux-design/specs/LIVE_CALLS_UX.md), [`CALLS_AND_REALTIME_MEDIA.md`](../docs/architecture/calls/CALLS_AND_REALTIME_MEDIA.md),
[`NOTIFICATIONS_AND_PUSH.md`](../docs/architecture/client/NOTIFICATIONS_AND_PUSH.md), ADR-0210, ADR-0218, ADR-0219, ADR-0220, ADR-0228,
ADR-0364. The `client_endpoint_distribution` and `ux_accessibility_personalization` domains in full. The
`discovery_first_contact` and `relay_reachability` domains by their summaries.

## Decisions

1. **An Android app that is running rings.** When the wake service (ADR-0364) sees something new while OM is off screen, it
   tells the page, which collects at once. If Core then shows an incoming call, the page asks the host to ring: a call
   notification with Answer and Decline, the phone's ringtone and vibration, until the call is answered, ends or runs out.
   While OM is on screen the same ringtone plays without a notification. Silent mode and do not disturb are respected. **The
   wake is unchanged and says nothing about calls**, so no Beacon learns which deposits are calls. The caller's name goes only
   on the notification and is hidden on a locked screen that hides private content.
2. **What does not ring.** OM's process has ended; notifications are off (the page may still collect on its slow timer, with
   no promise of arriving inside the ring window); the chat is muted (its mailbox is not listened to); the app is locked.
3. **Earpiece or speaker** is chosen by the host, which alone can. A voice call starts on the earpiece unless the person sets
   otherwise (Settings, Notifications, More); a call with a camera starts on the speaker; a button in the call changes it. A
   connected headset stays in use unless the speaker is chosen. On the earpiece the screen turns off against the face.
4. **Every one-to-one call negotiates a video line**, sending nothing until a camera is turned on. Turning it on in an audio
   call opens the camera then (the permission is asked then), places the track on that line and sends the existing
   `media_update`. The other side sees the picture and is not asked to use its own camera. There is no renegotiation and no
   new signal. The line is protected by the same SFrame transforms from the start. The history keeps the kind the call was
   started as.

## Where did authority go?

Nowhere new. Core still decides who may ring. The host presents what the page tells it and returns a button press, which is
acted on only for the call that is ringing.

## Limits

Not tried on a real phone. Whether Android's WebView keeps the chosen route after its own audio setup, and how quickly a
backgrounded page collects, need a device. OM has no choice of what notifications show, so the call
notification carries the caller's name at every privacy level; only the phone's own lock-screen setting hides it. No full-screen intent: a locked phone shows the notification and does not open
the call screen by itself. The iOS app and installed web app do not ring while closed.
