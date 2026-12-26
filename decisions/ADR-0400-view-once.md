# ADR-0400 — View once

- **Status:** Accepted by operator delegation (Majal, 2026-12-22: the first release has what people expect from other apps)
- **Date:** 2026-12-26

The design requires view once (nothing in backup, search, export or previews; destroyed promptly once used; no promise against
screenshots) and names the action `view-once-open`. It does not say how it goes over the wire. This records that.

## Decision

1. A view-once message is an ordinary `message.create` with one photo, video or voice recording, no text and no file name, marked with
   the extension `om.critical.view-once.v1`, value `{0: 1}` (one opening). The prefix makes it critical
   ([ADR-0157](ADR-0157-independent-review-remediation-extension-convergence-history-boundary-and-scheduled-send.md)), so an app that does
   not know it refuses the whole message and never shows it as an ordinary file.
2. The person who receives it opens it once. The app fetches the file, records the opening, and only then shows it. Recording the
   opening removes the message's references to the file, which hold the content key.
3. Their other devices are told over the account's own sessions, so it opens once per account and not once per device. The note is a
   kind 14 record with its own codec ([ADR-0156](ADR-0156-engineering-handoff-closure-lan-binding-and-later-wave-wire-freeze.md)). It is
   a mark that something was used up, not a preference. It only ever takes access away.
4. Nothing is sent to the other person. The sender sees the label and cannot open the file.
5. It is not forwarded, starred, shown in the photo viewer or written to a backup, a history transfer or an export.
6. A screenshot, a screen recording or another camera can still keep it, and the app says so before sending. The web app cannot set a
   secure-screen flag.

## Consequences

- One-to-one chats only. Groups follow in [ADR-0404](ADR-0404-view-once-in-groups.md).
- An app from before this build shows nothing for such a message. The sender is not told. Sending only where every device of the
  other person supports it ([ADR-0128](ADR-0128-group-reduction-liveness-membership-consent-and-room-capabilities.md) rule 18) is not
  built.
- A device that is offline learns of the opening when it next connects, and can open the file until then. With no route between a
  person's own devices, each could open it once.
- The provider keeps the encrypted file until its normal expiry. Without the key it cannot be read.

## Where did authority go

Nowhere. The rule is enforced by the receiver's own app, so a changed app can keep the file. No service learns that it was opened.
