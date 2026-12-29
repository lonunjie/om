# ADR-0432 — Calls, People and Files are shown, and every call is kept on the device

- **Status:** Accepted. Decided by the operator (Majal, 2026-12-29): "Yes add all calls ... Why are calls optional? They
  should be enabled by default. As well as people and files, right?"
- **Date:** 2026-12-29
- **Class:** presentation and device-local state. No wire, cryptographic or authority change. It makes no security claim:
  the beta keeps saying "not independently audited; no security claims".
- **Amends:** [`ADR-0159`](ADR-0159-reconcile-uiux-interaction-model-into-v1-reference-client.md) §1, for which destinations
  are shown by default.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution` and
  `ux_accessibility_personalization`; `discovery_first_contact` and `relay_reachability` by their summaries.

## Decision

1. **Shown by default.** Calls, People and Files are tabs after Chats until the person changes them. They can still be
   taken off and reordered in Settings > Appearance; with none left there is no tab bar. Chats stays first and stays
   where the app opens. Calls appears only where the build makes calls.
2. **Every call is kept.** Answered, outgoing and missed one-to-one calls, and group calls this device joined, are listed
   under Calls, newest first, with how they went and how long they lasted. A one-to-one call is also a line among its
   chat's messages. This is the separate local "call history" record that
   [`CALLS_AND_REALTIME_MEDIA.md`](../docs/architecture/calls/CALLS_AND_REALTIME_MEDIA.md) "Signaling" allows: call
   signaling stays outside conversation events.
3. **It stays on this device.** Sealed by the identity's vault like drafts; never sent, synced or backed up; at most 500
   calls. "Clear call history" removes it. "Clear chat" takes that chat's calls out of the chat, not out of Calls.

## Where did authority go?

Nowhere. Core still decides what a call is and does; the history only records what Core showed this device.

## Limits

- A call handled while this app was not running on this device is not in the history, except missed calls Core notes.
- A group call started while this device did not join it is not listed (group calls have no missed notice).
- A missed call known only from Core's notice does not say voice or video.
- A second device keeps its own history.
