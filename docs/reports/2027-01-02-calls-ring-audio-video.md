# Calling: ringing on Android, speaker button, camera during a voice call

## Design sources read

In full: [`LIVE_CALLS_UX.md`](../ux-design/specs/LIVE_CALLS_UX.md), [`CALLS_AND_REALTIME_MEDIA.md`](../architecture/calls/CALLS_AND_REALTIME_MEDIA.md), [`NOTIFICATIONS_AND_PUSH.md`](../architecture/client/NOTIFICATIONS_AND_PUSH.md), ADR-0210, ADR-0218, ADR-0219,
ADR-0220, ADR-0228, ADR-0364, and the `client_endpoint_distribution` and `ux_accessibility_personalization` domains. By
summary only: `discovery_first_contact`, `relay_reachability`. Decision record: [ADR-0472](../../decisions/ADR-0472-calls-ring-on-android-route-audio-and-gain-video.md).

## What was built

- **Android rings while OM is off screen.** The wake makes the running page collect; on an incoming call the app rings and
  vibrates with a call notification (Answer, Decline). On screen it plays the ringtone only. Silent mode and do not disturb
  are respected. A call nobody took leaves a missed-call notice.
- **Earpiece or speaker** button in a call, and a setting to start voice calls on the speaker (Android app only).
- **Camera during a voice call.** Either side can turn it on; the camera permission is asked at that moment; the other side
  is not asked to turn theirs on. No wire or Core change: every call now negotiates an unused video line from the start.

## Not tried on a real phone

Everything Android: ringing, the notification buttons, vibration, silent and do-not-disturb, audio route, proximity
screen-off. Two things in particular need a phone: whether the WebView keeps the chosen audio route, and whether a
backgrounded page collects fast enough to ring.

## Does not ring or work

- OM's process has ended, notifications are off, the chat is muted, or the app is locked.
- A locked phone shows the notification but does not open the call screen by itself.
- Android may silence the microphone of an app that stays off screen for a while during a call.
- The new strings are not yet translated into Spanish or Chinese.

## Operator decisions

1. **Ring after Android has ended OM's process.** This needs a call marker in the wake, which tells the Beacon which
   deposits are calls. Not built. Options: leave as is (recommended while the wake service keeps OM alive in practice), or
   accept the marker.
2. **Open the call screen on a locked phone.** This needs Android's full-screen intent permission and a Google Play
   declaration.
3. **Keep the microphone while off screen.** This needs a microphone-type foreground service and a Google Play declaration.
