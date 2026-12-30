# ADR-0365 — Channels: a Publication with its own account, kept on the owner's Beacon

- **Amended 2026-12-29 ([ADR-0439](ADR-0439-a-discussion-group-linked-to-a-channel.md)):** the owner can link a channel to a discussion group, which "Not in this version" had left for later.
- **Amended 2026-12-29 ([ADR-0444](ADR-0444-several-people-post-in-a-channel-from-their-own-beacons.md)):** the owner can let others post, each from their own Beacon.
- **Status:** Accepted by operator delegation (the operator's instruction of 2026-12-22: Publications, called "Channel" on screen, are packaged into release builds with a UI before the first release; decisions follow the constitution and are recorded as ADRs). It amends no audited text and no frozen wire object. OM stays in construction (ADR-0340); "not independently audited; no security claims" stands.
- **Date:** 2026-12-22
- **Builds on:** ADR-0128 rule 13, ADR-0160 (frozen Publication wire), ADR-0261 (scope), ADR-0265 (limits), ADR-0273 (read model, local follow), ADR-0354 (guests), ADR-0356 (free-use steps), ADR-0347 (review and second implementation belong to the stability phase).
- **Design sources read for this decision:** [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../docs/architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md) in full, [`space-publication.cddl`](../spec/cddl/space-publication.cddl) in full, ADR-0265, ADR-0273, ADR-0278, the constitution digest, the Core feed (`publication.rs`) and its wasm host (`communities.rs`), the Home's descriptor store. **Not read in full:** [`home-api.md`](../spec/protocol/home-api.md), the metadata threat model, ADR-0122, ADR-0160. Whoever builds each part reads what the design gate lists for it.

## Context

Core can check a public feed: hash-chained control states, posts chained per signing key, revocation, retraction. Three things were missing before a person could have a channel: something that writes one, somewhere to keep it, and a way for a stranger to check who controls it. The checker only accepts control signatures from accounts the reader already knows, and a follower is a stranger.

## Decision

1. **What it is.** A channel is a public, one-to-many feed of text posts. Anyone with its link can read it. The screens say so before the first post.
2. **A channel has its own account.** Creating one makes a new random AccountID, one new device credential and a genesis AccountControlState, used for nothing else: no inbox, no address, no key pool. That account is the only governance principal and the only publisher (threshold 1). The person's own AccountID, devices and name appear nowhere in the channel. This uses the existing account principal kind and the existing signatures; there is no new primitive, role or principal kind.
3. **Posts are signed by a subordinate key** (role 7), self-certifying as today (`signing_key_ref` is the SHA-256 of the public key). One key signs at most 500 events. Then a control transition retires it with its `last_valid_seq` and names a new one. Each key's run is a **segment**. A reader needs every control state, but only the segments it wants to show. With the frozen limit of 64 keys a channel holds up to 32,000 events; at the limit posting stops with a plain message.
4. **The link pins the channel.** A link carries the Beacon's address, the PublicationID and a 32-byte pin: `DS-HASH("OM-PUBLICATION-LINK-v1", publication_id || hash(genesis AccountControlState) || hash(genesis PublicationControlState))`. A reader accepts a channel only when the genesis objects it fetched match the pin. A Beacon or mirror can therefore withhold, but never replace, a channel. The label is a new entry in the domain-separation registry.
5. **Kept as pages on the owner's Beacon**, by a new optional Home feature `om.publication.mirror.v1`. Two append-only logs per channel: `control` (genesis account state and credential, then each signed control state) and one `posts` log per segment (the public key, then signed events). A log is cut into pages of at most 64 KiB; only the last page of a log ever changes.
   - `PUT /v1/publications/{id}/{log}/{page}`: owner admission and a publish capability claimed by the first write. Guests cannot use it.
   - `GET` of the same address: public, with `ETag` and `If-None-Match`; no cookie, account or follower identifier is asked for or accepted.
   - `DELETE /v1/publications/{id}`: removes everything and leaves a tombstone, so the id cannot be claimed by someone else.
   - Limits (operational, advertised): 10 channels, 16 MiB each, a read rate per channel.
   - The Home treats page bytes as opaque and is never authority for them.
6. **The owner's messages come first.** When the Beacon's free use for the day reaches 80%, channel reads are held; from 90%, channel writes too. They are the first thing the 80% step of ADR-0356 holds. A popular channel cannot stop its owner's private messages.
7. **Following is private.** It is a local choice, stored on the device, never sent to the owner or to other followers (PUB-13). The app checks a followed channel when it is opened and at most every 15 minutes while OM is on screen. The Beacon, like any web server, sees the network address and time of each check. The follow screen says this in one plain line. There are no alerts for channels while OM is closed.
8. **One device posts.** Two devices signing the same sequence number would be an equivocation, so only the device that made the channel posts. The channel's keys are stored in the encrypted vault like the device's own keys and go into the person's sealed backup. A device restored from a backup reads the channel's logs from the Beacon first and continues after the last event it finds; if the Beacon holds events the backup does not know, it adopts them only when they verify under the channel's own key.
9. **Edit and retract** are ordinary events. A retracted post shows "Taken back by the channel" and says that copies may remain. Nothing promises erasure.
10. **Moving.** The PublicationID and the pin do not name the Beacon, so the same logs can be put on another Beacon and shared under a new link. Followers of the old link have to be given the new one.
11. **In release builds.** A Cargo feature `publications` (feed, account check, authoring) is allowed with the `production` marker and packaged in both release modules. Spaces, delegated authority, topics and the community directory stay in the engineering module.

## Not in this version

Photos and files in posts (a Beacon's photo space is a week-long hand-over area, not public hosting), comments and linked discussion groups, several publishers, channel search or a public list, alerts while OM is closed, following without an OM install.

## Where did authority go?

- **Channel owner:** the holder of the channel account's key on one device; can post, edit, retract, rotate keys. Gains nothing over any follower or group.
- **Beacon:** can withhold or delay, and sees who (by network address) fetches when. It cannot forge, reorder or replace, because of the pin and the chains.
- **OM project:** nothing. No directory, no approval, no hosting.
- **Replaceable:** the Beacon, by re-hosting the same logs. Losing the owner's key without a backup ends the channel; no one can hand it to someone else.

## Consequences

- The Home gains one Durable Object class and one feature; Homes without it simply cannot host a channel, and the button to make one is not shown there.
- A public channel run by one person can still be recognised by its content, its Beacon address or the owner telling people. The separate account avoids a cryptographic link, not every link: the Beacon address in the link is the same one the owner's contacts know. The create screen says this.

Design-Departures: ADR-0261 point 4 (independent review before release moved to the stability phase by ADR-0347).

## Amendment 2026-12-23: measured size

Measured with `publications` in both release modules: `om_wasm.wasm` 11,246,366 bytes (3,148,394 gzip), `om_wasm_groups.wasm` 13,458,303 bytes (3,811,085 gzip). The groups-minus-base delta that ADR-0187 budgets is +2,211,937 raw and +662,691 gzip, over the limit of +2,169,546 and +652,950. It was already over before this change (ADR-0341 recorded +2,213,154 and +663,083), and the limit is left as it is.

## Amendment 2026-12-23: channel keys in the sealed backup

This builds decision 8.

- **Publish capability.** Each channel's stored state now holds the 32 random bytes of its Beacon publish capability (decision 5) with its keys, so a restored device can still upload and remove.
- **Backup file (`OMB-1`, ADR-0184).** Body version 4 adds key 5, `{0: "om.publication.controller.private", 1: [[PublicationID, channel state]...]}`, at most 64 channels, ids strictly ascending. It is written only when the profile writes a channel, so other files stay byte for byte as before; a build from before this amendment refuses a version 4 file as a whole.
- **Restore.** A channel already on the device is left alone. A restored one reads its logs from the Beacon before it signs.
- **Never in a plain export.** `om.publication.controller.private` is in the secret type lists of the archive reader and writer (with `om.prekey.private`, which was in the registry and missing from them). The sealed backup file is the only place the keys go.
- **What changes for ADR-0184.** The file is no longer history only: with the password it can post as the channels in it. It still holds no account, device, recovery or session key and cannot send as the person. [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../docs/architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md) section 7 keeps raw private keys out of a history archive; `OMB-1` is not that archive (ADR-0184 erratum), and the section is in its own typed part of the sealed file. The backup screen's sentence about what the file does not hold must name channels when channels get screens.
- **Not carried: the RecoveryRecord.** ADR-0199's record is written by one steward device for every controller, and everything in it opens with the RecoveryRoot. Channel keys belong to the one device that made the channel and are kept separate from identity recovery, so a recovered account gets them from its backup file.
- **Size.** A backup file is at most 6 MiB. A channel with very many posts and key changes can take hundreds of KiB.

## Amendment 2026-12-23: the app's host layer

This fills in decisions 4, 6 and 7 for `apps/web/src/channels/`. No wire object, signed byte or authority changes.

- **Link syntax.** `https://<app>/#channel/<PublicationID>~<pin>~<Beacon address>`, each part base64url; canonical form `om:channel/<the same>`. Everything is in the fragment, so the app's web server sees none of it. The Beacon address must pass the same rules as any Beacon address (https).
- **Where following is kept.** In the identity's vault-sealed store under `ui/channels/`, like the lists of muted and archived chats: per channel its link's parts, name, last post, last-read position and time of the last check, and the pages of its logs. It is not synced or backed up. A link that is opened and not followed keeps nothing. At most 64 channels are followed (Core's bound on open views).
- **When a Beacon is asked.** Not before the person opens a link or follows it. Then when the channel is opened, and when it was last asked 15 minutes ago or more while OM is on screen. An answer of `quota` or `rate_limited` is left alone for its `Retry-After`, or 15 minutes when it gives none (a free-use hold covers all channels on that Beacon).
- **What a Beacon sees of a follower** (or of someone opening a link): the network address, the time, which channel and which pages, the version tag of a page already held (so how up to date the reader is), and what a browser sends with any cross-origin request (the app's origin, the browser's identification). Requests from one address for several channels can be put together. No cookie, account, name, follower identifier or referrer is sent.
- **Owner's uploads.** What is stored is sent in order (control states, then the one waiting event); after a reopen or a restore the logs are read back before anything is signed. A channel restored from a backup does not carry its Beacon address: the main Beacon is used, and a channel that is not found there is left alone.

## Amendment 2026-12-30: alerts while closed, a follower count, and names by choice

The operator's words, 2026-12-30: "How about people who follow the channel? Shouldn't they get notifs too? With their
prefs on notifs?"; on names, "Maybe let's leave it as a choice for users whether they are revealed to the channel admins,
or they should only be counted as numbers"; "Build it that way"; and "Make it per channel and global. We want blanket as
well as ganular control." This amends decision 7 ("never sent to the owner", "no alerts for channels while OM is closed")
and the line "no name, cookie or follower id" of the app's host layer.

1. **Alerts for a followed channel start off.** The follower turns them on for one channel or for all, after being told
   what can be learned. The follower's own Beacon watches the channel's logs (home-api.md section 9.6) and sends the empty
   push of ADR-0210. The text is the same generic notice as for a message.
2. **Alerts for posters' posts in one's own channel start on** where the device has notifications on, for one channel or
   all.
3. **Followers are counted.** Each following device keeps an entry on the channel's Beacon under a random id made for that
   channel alone (section 9.5), renews it about weekly and removes it on unfollow. The owner sees "about N followers".
4. **A name only by choice, off by default,** for one channel or all. It is sealed to a key the owner publishes in the
   non-critical extension `om.publication.followers.v1` of the control state, so the Beacon keeps it without reading it.
   The key is derived from the channel's controller key, so a restore has it again. A channel made before gets it in one
   new control state when its owner next opens it.

What others learn:

- The channel's Beacon learns, for each follower entry, its random id and when it is renewed, and with it the network
  address, as it already does for reads. The ids of one device in two channels cannot be matched; the network address can.
- The owner learns the count, and the names of those who chose to show them.
- With alerts on, the Beacons of the owner and of posters see requests from the follower's Beacon. Cloudflare names the
  requesting Worker's zone in a `CF-Worker` header, so an altered Beacon could learn the follower's `workers.dev` name.
  The app says this before alerts are turned on. No way was found to remove it without a relay that would see more.
- The follower's Beacon learns which channels its owner wants alerts for.

No alerts: a person in a browser without their own Beacon (a guest), a Beacon not yet updated, notifications off, and an
iPhone without OM on the Home Screen (Apple gives Web Push only to Home Screen apps). The Android app looks for itself and
asks no Beacon ([ADR-0364](ADR-0364-android-host-bridge-and-persistent-wake.md), amendment 2026-12-30).

## Amendment 2026-12-23: screens and the beta declaration

This builds decisions 1, 7, 9 and 11 in the app. No wire object, signed byte or authority changes.

- **Screens.** Channels are rows in the chat list, marked "Channel". "New channel" and "Open a channel link" are in the New conversation sheet, the empty chat list and search. The create sheet says that posts are public, that copies can remain and that the link points to the Beacon the owner's contacts know; the follow sheet says what the service that holds the channel sees and that there are no alerts while OM is closed. "New channel" is shown only where the person's Beacon can hold one.
- **A full channel.** A `quota` answer whose detail is of class 4 (storage) is shown as "This channel is full"; on the first upload of a new channel it means the Beacon keeps no more channels. Other `quota` answers are a hold.
- **Declaration.** `om-open-beta-1` lists the scope `communities_publications` for Channels alone, with ADR-0347 as the record that outside evidence is due in the stability phase. Spaces, topics and delegated moderation have no screens and are not offered.

