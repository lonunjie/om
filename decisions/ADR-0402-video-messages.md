# ADR-0402 — Video messages

- **Status:** Accepted by operator delegation (Majal, 2026-12-22: the first release has what people expect from other apps)
- **Date:** 2026-12-26

People expect to record a short video of themselves in a chat. Video is already a core attachment type
([`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md)), so only the recorder and how it is shown are new.

## Decision

1. The "+" menu of a chat or group offers "Record a video message" where the browser can record. The camera and microphone are asked
   for only on that press, the live picture is shown while recording, and every track is stopped on every way out. It stops by itself
   after one minute, at a small picture size, so it stays near 5 MB.
2. It is reviewed before sending, like a voice note, and travels as an ordinary encrypted video attachment through the delivery
   service, never over the direct path.
3. The message carries the non-critical extension `om.video-note.v1`, value `{0: attachment_index}`, meaningful only when that
   attachment is a `video/*` with a duration. An app from before this shows an ordinary video file.
4. Nothing is fetched or played until the person presses Play.
5. "View once", disappearing timers, backup and file limits apply as they do to any video.

## Consequences

- A recording made by one browser may not play in another (WebM and MP4 differ). The file can still be saved. Not tried on real
  phones.
- No captions, filters, or recording in channels.

## Where did authority go

Nowhere. It is one more presentation hint inside the sealed message; no service learns that an attachment is a video message.
