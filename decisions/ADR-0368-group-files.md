# ADR-0368 — Files, voice notes, forwarding and link previews in groups

- **Status:** Accepted for engineering (delegated product completion; no new wire object and none changed).
- **Date:** 2026-12-23
- **Decided by:** the agent, within the job scope set by the operator; the judgment calls are named as such.
- **Amends:** nothing.
- **Builds on:** ADR-0128, ADR-0157, ADR-0224, ADR-0315, ADR-0318, ADR-0320, ADR-0369.
- **Design sources read:** the documents and ADRs of the domains `crypto_1to1`, `groups`, `identity_control_recovery` and `metadata_privacy` that the design gate lists, with the summaries of `discovery_first_contact`, `relay_reachability` and `time_ordering_events`.

## Context

The messenger baseline counts files, photos, video, audio and voice notes as core. A group message could carry one sticker or pack file and nothing else.

## Decision

1. **Same attachments as a one-to-one chat.** A group `message.create` carries up to the same number of `attachment-ref` entries, under the same size and storage limits, with an optional caption and reply, and needs `room.upload`. A voice note is `om.voice-note.v1` beside its audio attachment. The receiver reads the references with the same code as for a one-to-one chat. One rule is added for groups: each reference names where the file is stored and how to read it, because a group has no direct transfer. Files too big for the delivery service are not offered to groups.
2. **One upload for the group.** Each file is sealed once and put once, on the sender's own delivery service, as in a one-to-one chat. The message goes out when every file is stored. If one is refused, or the message can no longer be sent, nothing is sent, the stored files are deleted and the sender sees the send as refused. No new key or permission: the file key and read capability travel only inside the group's encrypted event.
3. **What that delivery service learns.** The size of each sealed file, when it was put and when it expires, the sender's network address, and each fetch of it with the fetcher's network address and time. Every member fetches the same object, so it can see that those addresses took the same file. It does not learn the content, the name, the type or the group.
4. **Every file follows the message.** Delete, removal by an admin and expiry drop the record of all of a message's files, with their content keys. The sender's stored copies expire by the store's retention.
5. **Older clients.** A client from before this refuses a message with files it does not know as `unsupported_event` and shows nothing. A device's credential advertises only the sticker capabilities, so the sender cannot tell which members would miss a file, and no new capability is invented here. The sender is therefore not warned. A text with a link preview still shows as text on an older client. No released version of OM lacks group files, so no capability is advertised for them and no screen warns about older apps.
6. **Forwarding** to and from a group follows ADR-0315: the text alone, sent on tap. A message with files, a card or a poll, or one that disappears, is refused.
7. **Link previews** in a group are the sender-made card of ADR-0320. Nothing is fetched by anyone who receives it, and a group with a disappearing timer sends none.
8. **Scheduled send in groups is not offered.** The device-local queue of ADR-0224 releases through a Core intent with an operation id. A group text is a group step with no such id, so a release interrupted between sending and removing the item could send it twice. A retry-safe group send intent is needed first. **Since ADR-0414** there is one, and scheduling is offered.

## Where did authority go?

Nowhere new. `room.upload` and `room.post` or `room.reply` are checked by the sender and by every receiver, as before.

## Stored state

The group's record of a message's files now holds a list. A record with one file, written before this, loads unchanged.

## Screens

The group composer uses the chat's own tray, voice button and link card; photos, downloads and forwarding use the chat's viewer and forward list. A member who may not upload sees no file or voice choice. The browser test is `apps/web/e2e/groups-live-files.spec.ts`.

## Not covered

Another app's share into a group.
