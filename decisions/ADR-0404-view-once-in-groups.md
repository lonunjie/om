# ADR-0404 — View once in groups

- **Status:** Accepted by operator delegation (Majal, 2026-12-22: the first release has what people expect from other apps)
- **Date:** 2026-12-26
- **Extends:** [ADR-0400](ADR-0400-view-once.md) (view once, one-to-one) over [ADR-0368](ADR-0368-group-files.md) (group files)
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `metadata_privacy`, `crypto_1to1`, `identity_control_recovery`, `client_endpoint_distribution`, `ux_accessibility_personalization` and `relay_reachability`; the summaries for `discovery_first_contact` and `time_ordering_events`.

## Decision

1. A group message may be view once. It is the same message as one-to-one: one photo, video or voice recording, no words, no reply,
   no file name, marked with the critical extension `om.critical.view-once.v1`. A receiver refuses a group message with that mark
   and anything else in it, so it is never shown as an ordinary file.
2. Each member other than the sender opens it once. Opening drops that member's record of the file, which holds the content key,
   and tells their other devices with the note ADR-0400 already has.
3. The sender cannot open it. Nothing is sent to the sender or to the group when someone opens it.
4. It cannot be edited, starred, forwarded or shown in the photo viewer. It may be deleted or removed like any message.

## Consequences

- Every member holds the same file key until they open it, and a changed app can keep the file. A screenshot or another camera can
  too, and the app says so before sending.
- The sender's delivery service sees each fetch of the sealed file (ADR-0368 point 3). Here a member fetches when they open it, so
  that service can tell when a given network address opened it. The same holds one-to-one.
- A person who joins later does not get it. No history bundle is built by the reference app yet; one that is built must leave
  view-once content out.

## Where did authority go

Nowhere. The rule is enforced by each receiver's own app. No new party, key or permission; sending needs the same right as any file.
