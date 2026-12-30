# Design summary: communities, broadcast and topics

<!-- sources: ca5fd8288c5c764ba5a86aee75480fc2b7f114188b9c76ca80b71223e96c3737 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.

## Object classes
- Three separate classes: `SpaceID` (organising container, shown as "Community"), `ConversationID` (interactive group), `PublicationID` (public signed feed). A Community is not a second object, and a Space is not a chat or a giant MLS group. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Decision summary; ADR-0085]
- A private announcement channel is an ordinary group with `room.post` limited; a large public feed is a signed Publication, never a giant group. No massive private broadcast crypto in V1. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Private announcement; ADR-0087]
- Frozen wire: object types 24 SpaceControlState, 25 SpaceDelegatedIntent, 26 PublicationControlState, 27 PublicationEvent; logical JSON schemas are views only. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Canonical W3 wire freeze]

## Spaces
- Child links are bilateral (Space proposes, child accepts); either side revokes. A one-sided reference is shown as external. A Space-side unlink ends the authority binding; re-linking needs the group's quorum. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Child links; ADR-0122]
- Joining a Space never joins its groups. Space membership can be admission evidence only; each group still admits and does its own MLS change, and fails closed if eligibility cannot be checked. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Linking does not imply membership; SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Space membership as admission evidence]
- A group has at most one authority-parent Space, with a named capability list. Security policy, bridges, service install and governance are excluded unless granted explicitly; CryptoProfile never. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Space-managed rooms]
- Space authority acts through a `SpaceDelegatedIntent` that any group member may commit; reductions use the coordinator-timeout path. Admission on a Space head older than `freshness_bound` fails closed. No live transitive checks and no authority through nesting. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §SpaceDelegatedIntent; SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Nested Spaces]
- Control state is hash-chained; competing authority-adding successors freeze privileged changes (never pick by time or provider), while reductions stay applicable. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Space control-state convergence; ADR-0122]
- No permanent owner. Transfer is add successor then remove predecessor; lost governance freezes and nobody outside can take over. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Governance; ADR-0086]
- Visual templates never override security warnings or bridge boundaries. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Shared style and policy]
- V1 limits are the wire bounds: 1024 Space memberships, 128 roles, 512 child links, 64 governors, 64 publishers and 64 signing keys; over a limit fails closed, never truncates. [ADR-0265 §Decision]

## Publications (public feeds)
- Posts are signed and chained per key (`seq`, `prev_post_hash`, `control_state_hash`). Validity is by sequence, never clock: a revocation records the last valid seq. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Publication control; ADR-0128]
- Readers keep the highest control head and refuse rollback; the same key and seq twice with different content is a conflict. The 14 cases PUB-01 to PUB-14 are the conformance suite and first tests. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Publication conformance suite; ADR-0261]
- Followers are never members and are not disclosed; following is local. A discussion group is a separate object with no shared authority. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Subscriber privacy; SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Public replies]
- Retraction shows "publisher retracted", never "never existed"; no erasure promise. [SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Public deletion]

## Channels (the built product form of a Publication)
- "Channel" on screen. Public text feed; anyone with the link reads it, and the screens say so before the first post. [ADR-0365 §Decision]
- Each channel has its own new account and device, sole governor and publisher; the person's account and name appear nowhere. The create screen says the Beacon address still links it. [ADR-0365 §Decision; ADR-0365 §Consequences]
- One signing key signs at most 500 events, then is retired by a control change; 64 keys give 32,000 events. [ADR-0365 §Decision]
- A link carries Beacon address, PublicationID and a 32-byte pin of the genesis objects; a Beacon can withhold, never replace. [ADR-0365 §Decision]
- Stored as pages of at most 64 KiB on the owner's Beacon (feature `om.publication.mirror.v1`): public GET without identifiers, owner-only PUT, delete leaves a tombstone; 10 channels, 16 MiB each. At 80% of the day's free use reads are held, at 90% writes. [ADR-0365 §Decision]
- Followed channels are checked on open and at most every 15 minutes on screen. Alerts while closed: for followed channels off until turned on (global or per channel, after a warning that an altered Beacon could learn the follower's Beacon address), for posters' posts in one's own on; the person's own Beacon watches and sends an empty push, except in the Android app, which looks itself (ADR-0364). Followers are counted under random per-channel ids; a name, off by default, is sealed to the owner. [ADR-0365 §Amendment 2026-12-30: alerts while closed, a follower count, and names by choice] Only the creating device signs for the owner; keys and the publish capability go in the sealed backup, never in a plain export or the RecoveryRecord. [ADR-0365 §Decision; ADR-0365 §Amendment 2026-12-23: channel keys in the sealed backup]
- Following is kept per identity (at most 64), never synced or backed up; opening a link without following keeps nothing and nothing is asked before. A read shows a Beacon the reader's network address, time, channel and pages, held-page tag, app origin and browser; no name, cookie or follower id. [ADR-0365 §Amendment 2026-12-23: the app's host layer]
- Core feature `publications` ships in release modules; Spaces, delegated authority and the directory stay engineering only; group topics are in every build. [ADR-0365 §Decision; ADR-0335 §Decision; ADR-0412 §Decision]
- Not in this version: photos or files in posts, comments, search or list, following without OM. [ADR-0365 §Not in this version]
- The owner may let up to 16 others post: each makes their own key and keeps their log on their own Beacon; the owner lists the key and Beacon address in the non-critical extension `om.publication.writers.v1`. Readers see those addresses and which posts share a log, and posters' Beacons see them read. A poster changes only their own posts; the owner can take back any; a removed poster's log is shown only up to the post the owner recorded. [ADR-0444 §Decision; ADR-0444 §What others learn]
- A poster's second device is another key at the same Beacon address, listed by the owner beside the first; either edits the other's posts and removal stops both. The Beacon lets each posts log be claimed by the capability that first wrote it. A poster may add a name readers see, empty unless typed, which the owner may leave out. [ADR-0444 §Amendment 2026-12-30: a poster's second device, and names readers see]
- A poster may stop serving their posts: their Beacon removes the channel's mirror for good, so it cannot hold posts for that channel again. The owner sees a count of posters' unread posts, with no alerts. [ADR-0444 §Amendment 2026-12-30: stopping, and the owner's unread count]
- The owner may link one of their own groups as the discussion group (added later). Only its ConversationID goes into the signed state, so channel readers and its Beacon can read it; it admits no one, and a reader sees a way in only if already in that group. [ADR-0439 §Decision; ADR-0439 §What others learn]

## Topics and threads
- A thread is `thread_root_event_id` on a message, needs only `room.reply`, and may be flattened. [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Lightweight threads; ADR-0121]
- A Topic is a named unit inside one group (open, resolved, archived), no members or keys of its own. `room.create_topic` and `room.manage_topics`; the author (while holding `room.post`) or a manager may move a message. [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Persistent Topics; SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Moving messages]
- Mode `chat`, `forum` (new posts need a topic) or `announcement` is presentation only; rules come from capabilities. [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Chat mode]
- The earliest `topic.create` for an id wins; titles, status and placement are last-writer-wins by (epoch, clock). [MESSENGER_BASELINE_V1 §2026-09-24 verification rulings; ADR-0121]
- Following or muting a topic is private preference. [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Follow, mute]

## Built and not built (as the sources state)
- Scope is authorized for engineering; releasing Spaces or claiming moderation guarantees still waits for independent vectors and review (under ADR-0340 gathered later). [ADR-0261 §Decision]
- No wire object for a join request: join actions are rejected as unsupported and offers are read-only; no community search. [ADR-0273 §Decisions]
- Topics between group members are in every build (ADR-0412); Space-level carriage and bans beyond redaction have no carrier. [ADR-0303 §What stays open; ADR-0303 §Decision]
