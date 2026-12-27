# ADR-0405 — Status and live location

- **Status:** Accepted. The scope is the operator's ruling; the details are by the agent under it and ADR-0379 (P-09), and the operator may change them.
- **Date:** 2026-12-27
- **Decided by:** the operator (Majal). Asked whether Status and live location should both stay out of the first release, as the design said ([`2026-12-27-status-and-live-location.md`](../docs/reports/2026-12-27-status-and-live-location.md)), Majal answered: **"Build them."**
- **Class:** `additive_noncritical_extension` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)).
- **Amends:** [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) (the Live location and Stories/status rows and the location-card section), [`RELEASE_WAVES_AND_SCOPED_ENGINEERING_UNLOCK.md`](../docs/process/RELEASE_WAVES_AND_SCOPED_ENGINEERING_UNLOCK.md) (stories leave the "outside V1" list), ADR-0387 (the quiet deposit also carries location moves and statuses). **Builds on:** ADR-0155, ADR-0318, ADR-0356.
- **Threat model:** [`STATUS_AND_LIVE_LOCATION_THREAT_MODEL.md`](../docs/threat-model/STATUS_AND_LIVE_LOCATION_THREAT_MODEL.md).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy`, `time_ordering_events` and `ux_accessibility_personalization`; the constitution digest; the summaries of `discovery_first_contact`, `messenger_baseline` and `relay_reachability`; ADR-0318 (its decision and amendments), ADR-0387, ADR-0401, ADR-0403.

## Context

The baseline put both after the first release: live location needed a threat model of continuous disclosure, expiry and background access, and a status feed was not to bring social-network behaviour into Core. The operator has now asked for both.

## Decision

Both are ordinary messages between two people, marked by a non-critical extension. No new event kind, server, list or account.

### Live location (`om.live-location.v1`)

1. **Off unless a person starts it**, each time, from a chat. One-to-one chats only.
2. **A clear time limit:** 15 minutes, 1 hour or 8 hours. No "until I stop". A receiver never follows a share for more than 8 hours from when it first saw it (plus 5 minutes of clock difference), and a later edit can only bring the end closer.
3. **A visible stop** wherever the share is shown, and on screen while anything is being shared.
4. **One message.** It starts as a `message.create` and each move is a `message.edit` of it. Each version's text carries the exact `geo:` token of its point (ADR-0155), so an app that does not know the extension shows text and a place.
5. **One share per chat per device** at a time.
6. **No trail.** An OM app keeps only the newest point. Sent moves that were replaced are dropped from the sending device's queue records.
7. **Moves never ring.** They use the quiet deposit (ADR-0387). A Beacon without it gets no moves, and the sender is told; the end of the share still goes the ordinary way, so the other person is never left watching a place that stopped.
8. **Only while OM is on screen.** The web app cannot read the location while it is closed or the screen is off, and says so before sharing starts. Reopened within the time limit, it carries on, with the on-screen notice and Stop. A move is sent only when the place changed by more than about 30 metres, at most about once a minute, with a slow heartbeat.

### Status (`om.status.v1`)

1. **A short text to people you pick**, 500 characters at most. There is no "everyone" default and no list of followers. Photos and video are not built.
2. **It lasts 24 hours**, or less where the chat's own disappearing timer is shorter. It never changes that timer: the message carries the chat's `expiry` as usual and `expires_after` of 86400.
3. **One ordinary message to each person picked**, encrypted for them alone. Nobody can tell who else got it. The app groups the copies for the author.
4. **No views, reactions, counts, delivery or read marks.** A reply opens the chat.
5. **Kept out of the chat** and its "last message" time; shown in one Status place reached from the chat list. It never rings (quiet deposit; an older Beacon gets the ordinary way, so it still arrives and may show "New message").
6. **It can be taken back**, by deleting it, like any message.

### Added 2026-12-27: "Open in maps", and Status has an address

A shared place, one-shot or live, has **Open in maps** on an Android phone, an iPhone or an iPad. It is a link the person follows: `geo:`
on Android, Apple Maps' `maps:` on iPhone and iPad. Nothing is sent or fetched until it is tapped; then the maps app gets the point. A computer
shows no button. Status is now the place `/status`, so the phone's Back button leaves it for the chat list.

## What an older app does

It shows the text (with the `geo:` place for live location) as a normal message in the chat, updated by each edit. A status stays there until the chat's own timer removes it, because an older app does not act on `expires_after`. Forwarding either is refused by apps that know them.

## Cost

Each move and each status copy is one deposit on the recipient's Beacon. An 8-hour share costs about 480 at most. From 80% of the free allowance the Beacon holds quiet deposits (ADR-0356): moves then stop, as they should.

## Not covered

- Groups.
- Background location in a native shell. The Android host reads the location only when the person shares (commit cc96bf4), and a live share there follows the same on-screen rule; this was not tried on a phone. Reading it in the background needs its own decision.
- Status photos.

## Verification

`crates/om-core/tests/chat_live_status.rs` and the web tests named in the threat model.
