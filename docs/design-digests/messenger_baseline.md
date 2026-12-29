# Design summary: messenger baseline

<!-- sources: 4da6a604c55fae2cde9995314d9e4d7e00ae1b1151b553958db2547cb2a94676 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.

## Scope
- V1 must feel like a normal messenger. Each feature is core interoperable, standard optional, local/account-private, or later; a client may not reclassify it. [MESSENGER_BASELINE_V1 §Decision summary; ADR-0088]
- Local or account-private only, never conversation authority: drafts, mute, archive, folders, search, personal bookmarks, scroll, local delete, theme. [MESSENGER_BASELINE_V1 §First-release matrix; EVENT_MODEL §Local-only state]
- In V1 by ADR-0405: live location (one-to-one, time-limited) and Status (text to picked contacts, 24 hours). [ADR-0405 §Decision]
- Later, not V1: a stories feed, payments, mini-apps, server-side scheduled delivery, massive private broadcast. [MESSENGER_BASELINE_V1 §First-release matrix]

## Events
- Immutable events with materialized views; edits, deletes, reactions and receipts are new events. Durable kinds: message.create, edit, delete, reaction.set, receipt.update, pin.set, moderation.redact, poll.create, vote, close, plus topic operations. [EVENT_MODEL §Baseline durable event kinds; MESSENGER_BASELINE_V1 §Event vocabulary changes]
- EventID is 128 random bits. EventClock is a hybrid logical clock; total order is (physical_ms, counter, endpoint, EventID) and the endpoint must be the authenticated one. A clock never grants authority. [EVENT_MODEL §EventClock; ADR-0121]
- Events are authorized at their sending epoch. Edits, reactions, votes, pins and topic registers are last-writer-wins by (epoch, clock); receivers never clamp by their own clock, and a write more than 10 minutes ahead is shown as an anomaly. [ADR-0121 §Decision]
- A state change whose target has not arrived is held as dangling and not shown. One EventID with two payloads rejects both. Retries are idempotent by EventID. [EVENT_MODEL §2026-09-24 verification rulings]
- Envelope limit 64 KiB; binary data is never inline. Unknown required features show an unsupported placeholder; unknown optional extensions never decide validity. [EVENT_MODEL §Size/resource limits; EVENT_MODEL §Extension model]
- A frozen W0 receiver rejects unknown rich-text nodes or attachment fields in the body: later content travels in an extension beside a valid body, or under a new kind. [EVENT_MODEL §2026-09-22 engineering refinement; ADR-0128]
- Control state (devices, group state, MLS) is never duplicated as chat events; the timeline only shows notices. [EVENT_MODEL §Control state]

## Everyday behaviour
- Reply is within one conversation only; a cross-conversation reply is malformed. [MESSENGER_BASELINE_V1 §Reply and quote]
- Edit changes text and caption only, never binary content; only the author. Delete is a tombstone; "delete for me" is local; never promise remote erasure. Moderation removal is `moderation.redact`, never shown as the author's delete. [MESSENGER_BASELINE_V1 §Message editing; MESSENGER_BASELINE_V1 §Author deletion; EVENT_MODEL §message.delete]
- Forward is a new message by the forwarder: no source ids, accounts or mentions carried. [MESSENGER_BASELINE_V1 §Forwarding; ADR-0128]
- Built forward: one tap on a chat or group sends words and files, each sealed again (voice and video notes stay); no places, cards, stickers, polls, direct files, disappearing or view-once. [ADR-0315 §Decision; ADR-0410 §Decision]
- A forward says "Forwarded from" the first writer's own name, with no source ID, unless the forwarder switches it off (account default on) or the writer asked not to be named; unproven; ends on an edit. [ADR-0440 §Decision; ADR-0441 §Decision]
- Shared `pin.set` is room state; a personal bookmark is local. Polls are not anonymous and never labelled so; a vote after close is ignored. [MESSENGER_BASELINE_V1 §Shared pin; MESSENGER_BASELINE_V1 §Poll semantics]
- Receipts, typing, presence are optional and privacy controlled; group read receipts may default off. Typing is ephemeral, never stored. [EVENT_MODEL §receipt.update; EVENT_MODEL §Ephemeral signals]
- Built typing: two switches (send, show), both off; only on an already open direct channel of a 1:1, never through a Beacon, never in groups. [ADR-0288 §Decision; ADR-0204 §Decision]
- Scheduled send is a device-local queue of intent only: no signed event, ciphertext, fanout or deposit is precomputed; sent with the actual time, marked "sent late" if overdue, discarded if eligibility is lost. [MESSENGER_BASELINE_V1 §Scheduled messages]
- Archive is per device; a new message brings the chat back unless muted; not offered for groups yet. [ADR-0316 §Decision]

## Disappearing messages
- `expiry` (absolute) is the canonical timer; delete at min(expiry, receipt + expires_after), never later. Groups share a timer in group state; 1:1 has no shared state. [EVENT_MODEL §Expiry]
- Built 1:1: off, 5 min, 1 h, 8 h, 1 day, 1 week, 4 weeks; the newest message's timer wins; expired items are tombstoned; backups omit them. [ADR-0318 §Decision]

## Content safety
- Rich text is a bounded semantic tree (never HTML, CSS or Markdown on the wire); enforce size, count and depth limits before rendering. Allowed link schemes are a registry; no `javascript:` or arbitrary `data:`; show the real destination. [RICH_TEXT_AND_CONTENT_SECURITY §RichTextV1; RICH_TEXT_AND_CONTENT_SECURITY §Links; RICH_TEXT_AND_CONTENT_SECURITY §Limits]
- Every decrypted attachment is untrusted: allowlist, size and pixel limits, no auto-extraction, no inline SVG or HTML. [RICH_TEXT_AND_CONTENT_SECURITY §Hostile content boundary]
- Mentions name current members only and render as text otherwise. [RICH_TEXT_AND_CONTENT_SECURITY §Mentions]
- Link previews: only the sender builds them and they travel sealed; receivers never fetch. No preview in disappearing chats. The web client has no fetcher; one must pass PR-007 (SSRF, rebinding, bounds) first. Maximum Privacy never auto-fetches. [ADR-0320 §Decision; RICH_TEXT_AND_CONTENT_SECURITY §2026-09-23 LinkPreview]
- Lists, voice notes and location are non-critical extensions beside a valid fallback (`om.rich-list.v1`, `om.voice-note.v1`, `om.location-card.v1`). Location is one explicit share; the `geo:` text must match the card. [MESSENGER_BASELINE_V1 §Rich-list semantics; MESSENGER_BASELINE_V1 §Voice-note; MESSENGER_BASELINE_V1 §Static location-card]

## Contacts, requests, blocking
- ContactCapsule is signed by its subject, expiring, carries only introduction data, never private delivery capabilities. A referral is local context, not reputation; "Introduced by" shows only for your own contact with a valid signature. [CONTACT_SHARING §2; CONTACT_SHARING §3]
- Unknown senders only reach Message Requests: tiny, rate limited, no large attachments, no calls, no group add without consent. Enforce where a hostile client cannot bypass. [ABUSE_SAFETY_AND_REPORTING §First-contact boundary; ABUSE_SAFETY_AND_REPORTING §Enforcement boundary]
- Blocking is local; the person is not told. Unblock exists; messages dropped while blocked do not return. [ADR-0319 §Decision]
- Report sends nothing from the chat: it blocks, then offers the external form. No universal moderator or reputation score. [ADR-0295 §Decision; ABUSE_SAFETY_AND_REPORTING §No mandatory global reputation]

## Calls
- Signaling is encrypted, ephemeral, not durable chat events; media is SFrame end to end. No server-side recording. [CALLS_AND_REALTIME_MEDIA §Signaling; CALLS_AND_REALTIME_MEDIA §Recording]
- Only accepted contacts can ring (at most a missed-call notice otherwise). Group ring needs `room.start_call`, which everyone who may send messages holds. Unknown peers, group co-members included, get relay-only candidates. [CALLS_AND_REALTIME_MEDIA §Who may ring; CALLS_AND_REALTIME_MEDIA §RoutePolicy]
- Group media keys are per sender, given only to joined devices and rotated on every join or leave; MLS epoch alone gives none. [CALLS_AND_REALTIME_MEDIA §Participant-isolated group media keys]
- Group calls are on in production and release builds, like every built feature. [ADR-0340 §Decision]
- Reactions, in 1:1 and groups: keep 64 registers per member and message, show 16, evict by event order, never by arrival. [ADR-0229 §Decision]
- A synced preference's causal vector is believed only up to what the receiver has itself received from that origin. [ADR-0229 §Decision]
