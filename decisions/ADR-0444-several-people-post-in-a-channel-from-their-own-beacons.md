# ADR-0444 — Several people post in a channel, each from their own Beacon

- **Status:** Accepted. The operator chose this form (Majal, 2026-12-29: "Let's have it on their own beacon."), after
  being told that readers collect from every poster, that posters need their own Beacon, that readers can see each
  poster's Beacon address, that older versions show only the owner's posts and that it is several jobs. The smaller
  choices below are by the agent under
  [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09
  (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently
  audited; no security claims".
- **Date:** 2026-12-29
- **Class:** additive. The frozen Publication objects are unchanged. It uses several current keys in
  `signing_key_state`, which the frozen object already allows, and registers one optional non-critical extension
  (`om.publication.writers.v1`, key 23) through the reserved extension mechanism
  ([`PROTOCOL_EXTENSIBILITY.md`](../docs/constitution/PROTOCOL_EXTENSIBILITY.md) section 7). No Beacon change.
- **Amends:** [`ADR-0365`](ADR-0365-channels-a-publication-with-its-own-account-on-the-owners-beacon.md) decision 5 (a
  posting key's log may be on another Beacon), decision 8 (more than one device posts, each with its own key) and "Not in
  this version".
- **Builds on:** ADR-0087, ADR-0122, ADR-0128 rule 13, ADR-0160, ADR-0273, ADR-0439,
  [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../docs/architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md)
  (PUB-01 to PUB-14).
- **Design sources read:** in full, the documents and ADRs the design gate lists for `communities_broadcast_topics`,
  `client_endpoint_distribution`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy`,
  `storage_retention` and `ux_accessibility_personalization` (the constitution by its digest); the summaries of
  `discovery_first_contact`, `relay_reachability` and `time_ordering_events`.

## Context

A channel has one writer, and only the Beacon's owner can write to a Beacon. The design lets a publication's control
state list several signing keys and lets untrusted mirrors serve signed posts. So a second person needs no new right on
the owner's Beacon: they can keep their own log on their own.

## Decision

1. **Who is who.** The owner is unchanged: the channel's account alone signs the control state. A **poster** is someone
   whose signing key the owner lists as current. A poster cannot rename or delete the channel, add anyone or appoint a
   key.
2. **The key is made where it is used.** The poster's device makes its own signing key. The private half never leaves it.
   The owner gets only the key reference (the SHA-256 of the public key) and the poster's Beacon address.
3. **How it reaches the owner.** The poster opens the channel and asks to post. OM makes a link,
   `https://<app>/#channel-poster/<PublicationID>~<key reference>~<Beacon address>`, which the poster sends the owner in
   any chat. The owner opens it, sees what it does and confirms, and may give the poster a name kept on the owner's
   device. No new private message type and no change to messaging.
4. **Where posts are kept.** The poster's events are a `posts` log under the same PublicationID and key reference, on the
   poster's own Beacon, through the existing publication mirror feature. That Beacon needs the feature and counts the
   channel among the ten it keeps. A guest on someone else's Beacon cannot post.
5. **Where readers look.** The extension `om.publication.writers.v1` on the control state lists, for each poster key, the
   Beacon address of its log. Readers read the control log from the owner's Beacon and each poster's log from that
   poster's Beacon. The owner's current key stays last in the key list.
6. **What readers accept from a poster.** The signature, chain, sequence and revocation rules are the frozen ones. In
   addition: a poster can edit or take back only posts from their own log (the same Beacon address); the owner can take
   back any post and edits only their own. Nothing wrong, missing or unreachable in a poster's log stops the rest of the
   channel from being shown.
7. **Removing a poster.** The owner retires the key at the last post they have seen and records the hash of that post in
   the extension. Readers show a removed poster's log only when it reaches that exact post, so it cannot be rewritten
   afterwards. When the owner has seen no post, or their Beacon never answered, the entry keeps no address and nothing
   from that key is shown.
8. **Posts appear as the channel.** Readers are not told who wrote which post; no name, AccountID or device goes into the
   published state. The owner sees the names they gave.
9. **Limits.** 16 posters at a time. All keys, past and present, share the frozen limit of 64. One poster key signs at
   most 500 events; then the poster asks again with a new key.
10. **Backup.** A poster's key for a channel is kept and backed up like a channel's own keys (ADR-0365 amendment
    2026-12-23). A restored device reads its log from its Beacon before it signs.
11. **Said before doing.** Before asking to post, the person is told that readers can see their Beacon's address and can
    tell which posts came from it. Before following, and on the channel's page, a reader is told that posters' Beacons
    also see them when they read. Opening a link without following asks the owner's Beacon alone.

## What others learn

- **Anyone with the channel link:** how many posters there are or were, each one's Beacon address, and which posts share
  a log. A Beacon address is the one that poster's contacts know, so it can identify them.
- **Each poster's Beacon:** the network address, time and pages of every reader, as the owner's Beacon already sees
  (ADR-0365 amendment on the app). A reader who follows contacts posters' Beacons added later without being asked again.
- **The owner:** the poster's Beacon address, which a contact usually has already.
- **The poster:** nothing about readers beyond what their own Beacon sees.

## Where did authority go?

- **Owner:** as before, and now decides who else may post. Can hide a removed poster's posts from new readers, and can
  take any post back.
- **Poster:** may add, edit and take back their own events until removed. Can stop serving them at any time.
- **Poster's Beacon:** can withhold or delay that poster's posts. It cannot forge or reorder them.
- **Replaceable:** any Beacon; the owner can list a new address.

## Residual risk

- A poster or their Beacon can stop serving their posts, including old ones.
- A post's time is what its author's device said.
- A removed poster keeps what they could already read, which is public.
- Someone who sends the owner a poster link and gets it confirmed can post. The link is not signed: the owner's own
  confirmation is what grants it.

## Older builds

A follower on an older build ignores the extension, finds no log for a poster's key on the owner's Beacon and shows the
owner's posts alone, with a "taken back" line for a poster's post the owner took back. An owner who restores the channel
on an older build cannot post in a channel that has posters without breaking their keys' status; they should update
first. An older build cannot restore a backup that holds a posting key.

## Not in this version

Posting from a poster's second device under the same key, names shown to readers, unread counts of posters' posts for the
owner, and alerts.

## Amendment 2026-12-30: stopping, and the owner's unread count

The operator asked for the small gaps that need no choice of theirs ("Let's build what you can build", Majal, 2026-12-30).

- **A poster can stop serving their posts** from the channel's About. Their Beacon removes the channel's mirror (ADR-0365
  decision 5), which leaves a tombstone, so that Beacon can never hold posts for this channel again. The screen says so
  before the yes. The device drops the posting key and remembers the Beacon, and refuses to ask from it again.
- **The owner sees an unread count** of posters' posts. It is counted while OM is open; there are still no alerts.

## Amendment 2026-12-30: a poster's second device, and names readers see

The operator asked for both ("Build 1-3, explain 4", Majal, 2026-12-30). The smaller choices are by the agent under P-09.

- **A second device is another key at the same Beacon address.** The person follows the channel on that device and asks
  to post there; the owner confirms it as before. The owner's Core keeps the older key at that address unless all its 500
  numbers are used, so both devices post. The two logs are one person's: either device edits or takes back what the other
  posted, and removing the poster stops both. The owner sees them as one person.
- **The Beacon lets each log be claimed by the capability that first wrote it** ([`home-api.md`](../spec/protocol/home-api.md)
  section 9.3). Without this the second device could not write, because a publication was claimed for one capability and
  capabilities are never synced between devices ([`MULTI_DEVICE_SYNC.md`](../docs/architecture/crypto/MULTI_DEVICE_SYNC.md)).
  Every writer already holds the owner's admission, which only that person's devices do (ADR-0377). A Beacon that has not
  been updated refuses the second device.
- **A name readers see, only when the poster adds one.** The field is empty unless the poster types in it. The name goes
  in the request link, the owner sees it and can leave it out, and it is published as field 3 of that key's entry in
  `om.publication.writers.v1` (a nickname by the ADR-0196 rule). This amends decision 8: a post still appears as the
  channel unless its author asked for a name and the owner kept it. Readers, and anyone with the channel link, then see it.
  A removed poster's earlier posts keep the name.
- **Where did authority go?** Nowhere new: the owner still decides who posts and what is published.

