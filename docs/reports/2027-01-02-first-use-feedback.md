# 2027-01-02: first-use feedback on calls, photos and Beacon screens

## Design sources read

In full: the ux_accessibility_personalization documents and ADRs; the client_endpoint_distribution documents and its ADRs.
Summaries only: discovery_first_contact, relay_reachability, groups.

## What was reported

OM felt unfinished in first real use: an incoming call did not ring; a call was not full screen and showed no self view;
a received photo was a file name with View and Download; updating the Beacon opened a dense settings page, paused
before Cloudflare, needed a button to get back and then still said "Update your Beacon" for a few seconds; a
friend read the "not answering yet" message in setup as a bug; no way to switch a call from audio to video or to
choose earpiece or speaker.

## Changed (web app, not released)

- Ringing and a ringing-back tone while OM is open. No ringtone existed before.
- Full-screen call with self view, timer, labelled buttons and Show chat.
- A received photo is a tile; a tap shows it in place, another opens it full screen.
- One working screen from pressing Update until the Beacon answers. The "Update your Beacon" heading seen after
  sign-in was a stale state shown while the new one was still being fetched (a missing loading state). The same
  working screen covers turning on call help, setting up file storage and repair.
- A Beacon still waking up is shown as waiting, not as an error, and OM checks again by itself.

## Deferred

| Item | Why it waits |
|---|---|
| Ringing while OM is closed | The wake push carries nothing, so a closed device cannot tell a call from a message (ADR-0210, ADR-UIUX-0019). Needs a design decision: a call class of wake, then Android's call notification. Largest remaining gap. |
| Vibration and a call notification on Android | Needs the VIBRATE permission and native work. |
| Switching audio to video during a call | Designed (LIVE_CALLS_UX §8) but needs media renegotiation and a Core change. |
| Earpiece or speaker, and a preference for it | The browser cannot choose on Android; needs a native bridge. |
| Returning from Cloudflare sign-in without a press | Browsers block the jump without a tap; Android Auth Tab would do it. |
| Photos showing with no tap | Fetching tells the sender's delivery service that you looked. Either a setting, off by default, or a small preview sent inside the message (a wire change). |
| Decluttering the Beacon settings page | Not done. |

Also: the ring plays as media, so it ignores the phone's silent switch; a shown photo is fetched again after leaving
the chat.

## Checked

Unit tests and screenshots of the call screens on a phone-sized window. Not tried on a real phone. 24 tests in
`channels/host.test.ts` and `pool/direct.test.ts` fail here with or without this change, against an out-of-date
locally built Core.
