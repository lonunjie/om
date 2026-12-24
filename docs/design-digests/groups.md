# Design summary: groups

<!-- sources: 5787a7a9df85f9f2f25d4b284338e361f7968b8488e3b4dcc895823735567918 -->

> Derived and non-normative (ADR-0370). If a line and its source disagree, the source wins; report the error.
> Read the cited section when a line touches your change. Group code itself needs the originals in full.

## Identity and objects
- A group (Room) has one stable random `ConversationID`; there is no separate GroupID, and it is never a relay address, domain or SpaceID. [GROUP_CHAT_ARCHITECTURE §Room/group identity; ADR-0084]
- The MLS `group_id` is a second, unrelated random value; the ConversationID travels only inside a critical encrypted GroupContext extension (`0xF04D`), never in anything a relay sees. [ADR-0128 §Decision; ADR-0189 §1 Carriage]
- The roster people see is AccountIDs; MLS members are their authorized devices. A service or bot is a typed ServicePrincipal with its own endpoints, never a fake account. [GROUP_CHAT_ARCHITECTURE §Core invariants]
- A full-member service or bot reads what its keys reach and is labelled automated; prefer sending bounded context without membership. A bridge is an explicit gateway: E2EE ends there and the UI says so. [GROUP_CHAT_ARCHITECTURE §Bots; GROUP_CHAT_ARCHITECTURE §Bridges]
- The one state object name is `GroupControlState` (wire type 28); intent 29, commit binding 30, history bundle 31 are frozen, signed with the device role. Signed bodies are at most 64 KiB: 512 members, 1024 bundle items. [ADR-0176 §Decision; GROUP_COMMIT_AND_STATE_CONVERGENCE §2026-10-01 wire freeze]
- A receiver rejects an object that breaks any of the ordered cross-field rules; check them before touching a group wire object. [ADR-0176 §3. Cross-field rules]

## Authority and roles
- Authority is capability-scoped; roles are bundles of registry capability ids ([`om-room-capabilities.json`](../../spec/registries/om-room-capabilities.json), the only vocabulary). No owner field and no all-powerful administrator. [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Capability model; ADR-0086]
- Creating or editing a role is a grant: everything in it must be inside the actor's ceiling; assigning needs the whole role inside the assigner's ceiling. [ADR-0128 §Decision]
- Restrictions beat grants. Every grant lapses when its basis is revoked; a reduction targets one immutable instance id, so it never removes a later re-created grant or member. [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §No ordinary-role deny maze; ADR-0122 §Decision; SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Immutable reduction incarnation]
- Removing, banning or restricting a governance principal needs governance authority or quorum. Bans and restrictions end only by a committed lift, never by clock. [ADR-0122 §Decision; ADR-0128 §Decision]
- If governance is lost the group is frozen for actions that need it; self-leave and removal of revoked devices still work. Nobody (SeedLife, relay) gets a takeover key. Transfer is a governance change: the creator can put a member in charge and then leave. [ADR-0367 §Decision; SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Orphaned governance; SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION §Governance]
- CryptoProfile changes are automatic and monotone, never governable. [ADR-0128 §Decision]

## Joining, links, leaving
- Nobody is added without consent: invite over the 1:1 relationship, invitee accepts and releases KeyPackages for this group, then the MLS Add. A Welcome with no accepted invitation is dropped. [GROUP_CHAT_ARCHITECTURE §Adding a person; ADR-0128 §Decision]
- The invite card shows name, inviter and count, never member names before the one-tap Join. Members see each other: no "hide member list". [ADR-0189 §3 Room defaults]
- Under `invite_only` the add is still authored by a holder of `room.manage_admission` (an admin), automatically. [ADR-0189 §Not decided here]
- A member's invitation needs the inviter's signed offer (group only as a commitment) and the invitee's signed consent over it and its KeyPackages. One admin device at a time checks both and adds as itself; the invitee accepts that group's Welcome only if the state holds the inviter and lets the signer admit. [ADR-0372 §Decision]
- Links carry an opaque rotatable `join_ref`, never the ConversationID; they die when the issuer loses `room.invite`; `max_uses` counted in group state; admin approval by default. [GROUP_CHAT_ARCHITECTURE §Invites; ADR-0128 §Decision]
- An answering admin's device reads a link's requests with its own key and adds as itself. When a seed-holding person or device goes, it ends. [ADR-0373 §Decision]
- A member's new authorized device joins without approval by default; removing a person removes all their device leaves and advances the epoch. [GROUP_CHAT_ARCHITECTURE §New device for an existing group member; GROUP_CHAT_ARCHITECTURE §Removing a person]
- Their own device adds it, once every device accepts it inside MLS. [ADR-0380 §Decision]
- On learning a device is revoked or quarantined, a member stops sending until a Commit removes it; any member may commit that removal. In CONTROL_CONFLICT or SAFETY_FREEZE no device of that account is added. [GROUP_COMMIT_AND_STATE_CONVERGENCE §6.1 Account-control events]
- After owner recovery, "Ask to rejoin" is advisory: a member reviews, removes the revoked device, then invites normally. [ADR-0207 §Decision]

## Ordering and commits
- One member device is CommitCoordinator: operational, never authority. Reducing intents (remove, leave, revoked device, service removal) may be committed directly by any entitled member after `sequencing_timeout` (default 5 min, min 30 s, max 1 h); the replacement coordinator is the next in the recorded succession. [GROUP_COMMIT_AND_STATE_CONVERGENCE §3.1 Coordinator liveness; ADR-0173 §Decision]
- Same-parent Commits: the winner is the minimum of (non-reducing, direct, committer DeviceID, binding hash). No clock or arrival order. [GROUP_COMMIT_AND_STATE_CONVERGENCE §3.2 Same-parent ordering]
- A member merges the best valid Commit at once (its own when durable and unopposed; no timer or relay ack). If a better one arrives later, it asks winning-branch devices one at a time to re-add it, uses its own branch until a verified recovery Welcome, then resends events by EventID. Only devices in the answerer's roster are re-added. [ADR-0189 §2 G10; ADR-0173 §Decision; ADR-0367 §Decision]
- Whether a Commit was coordinator-sequenced is read from the parent state's succession, never from its label. A later state in a recovery Welcome is believed only as far as its signer could have made it alone. [ADR-0367 §Decision]
- Membership or role state and MLS epoch advance together (except key updates and in-place moves); persist intent, then exact Commit bytes, before publishing; an unknown outcome retries the same bytes; never send under a tentative branch. [GROUP_COMMIT_AND_STATE_CONVERGENCE §5 Crash/retry; ADR-0163 §Decisions]
- UI outcomes are Committed, Pending (authorization, network, reconciliation), NeedsUserAction or Rejected; a timeout is never Rejected. [ADR-0163 §Decisions]

## Messages in a group
- The MLS plaintext is a typed `ConversationEvent`; sender and account come from MLS and the group directory, never from the event's own claims. [ADR-0198 §Decision]
- Authorization is at the sending epoch: post `room.post` or `room.reply`, react `room.react`, edit as the original, delete own by authorship; only the author edits or deletes. [ADR-0121 §Decision; ADR-0198 §Decision]
- Edits, reactions, votes and pins are last-writer-wins by (sending epoch, EventClock). `past_epoch_window` defaults to 2 epochs, max 8; older late events show as a gap. [ADR-0121 §Decision; ADR-0128 §Decision]
- Threads and Topics are views inside the group, with no own members or keys; follow and mute are private preferences. [SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Lightweight threads; SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION §Persistent Topics]
- Disappearing timer is group state under `room.set_disappearing_timer`. [ADR-0128 §Decision]
- History defaults to since join. Sharing is a separate encrypted `GroupHistoryBundle`, shown as "shared by <author>", never authenticated authorship, never enters live state or dedupe, excludes expired, deleted and redacted content. [GROUP_CHAT_ARCHITECTURE §Group history; ADR-0157 §Decisions]
- Mentions only name current members; forwarding turns them into plain text. [ADR-0128 §Decision]

## Product behaviour (ADR-0366)
- "Who can send messages: everyone / only admins" edits the Member role (keeps react, not calls); off by default, unconfirmed; the composer follows `canPost`, not role names. [ADR-0366 §Decision]
- Only the creator can appoint or remove admins; at least one admin must remain (`last_admin`). [ADR-0366 §Decision]
- Name and description bounded 64 and 500 characters on screen. [ADR-0366 §Decision]
- Admin removal of a message is `moderation.redact`, asks first, stays listed as "Removed by an admin". Any member may pin unless a role says otherwise; pins are for groups only. [ADR-0366 §Decision]

## Protection defaults
- Recommended: anyone can add, `invite_only`, links off, history since join, no timer, new devices automatic. Hardened and Maximum Privacy: only admins add, admin approval (Maximum also approves new devices). [ADR-0189 §3 Room defaults]
- Loosening is explicit, separately confirmed and announced to all members; updates or themes never change an existing group. [ADR-0189 §3 Room defaults]

## Delivery and routes
- No group server. Each copy is separately sealed per destination device through that device's per-group route; relays never see raw MLS. [GROUP_CHAT_ARCHITECTURE §Delivery; ADR-0189 §1 Carriage]
- Each device mints its own route and deposit capability per group (own queue); after a removal everyone rotates routes and revokes the old one. A sender with no live route queues, never falls back. [ADR-0189 §1 Carriage; ADR-0214 §Decision]
- A route lasts 30 days, renewing from about day 15; a returning device sends its fresh route over the 1:1 lane (kind 21). [ADR-0346 §Decision; ADR-0351 §Decision]
- A Commit or Welcome too big for one frame is sealed as pieces in a BlobStore, the pointer and key sent end to end (up to 32 MiB). [ADR-0317 §Decision; ADR-0337 §Decision]
- Early Commits wait in a bounded queue (8 entries, 7 days); buffering grants no authority. [ADR-0212 §Decision]
- Admission evidence (ACS chain) travels in the Welcome or Add Commit and never replaces existing pins. A Room's pin is per (Room, AccountID), advances only along verified descendants, not across recovery; a direct pin wins. [ADR-0212 §Decision; ADR-0229 §Decision]

## Cryptography and honesty
- MLS (RFC 9420). New groups use the hybrid post-quantum profile 3 on a draft suite; "classically confidential" statements mean profile 2. Sender authentication is not post-quantum, not deniable, and nothing is independently audited. [ADR-0306 §Decision; GROUP_CHAT_ARCHITECTURE §Authentication and deniability boundary]
- Profile generation never goes down; equal-generation replacement only from a deprecated or forbidden profile (a limit-only raise is allowed). [ADR-0281 §Decision; ADR-0324 §Decision]
- Migration is a signed RFC 9420 ReInit keeping ConversationID, roster and authority; profile in GroupContext `om.group_profile`; floors only rise; unready devices are set aside. [ADR-0175 §Decision; ADR-0286 §Decision]

## Not built, or off (as the sources state)
- Groups run on profile 4 where larger groups are on (ADR-0340), else profile 3; the product cap is 512 people and devices (else 256 devices), a one-sender limit. [ADR-0340 §Decision; ADR-0369 §Size]
- Ordinary changes are not yet sent to one coordinator; a race is repaired afterwards. A split older than `past_epoch_window`, or in a group with a service or bridge, is not repaired. [ADR-0367 §Decision; ADR-0367 §Consequences]
- Buffering of early state events, past-epoch window, expiry, attachments, mentions and threads were not built for group events when ADR-0198 landed; check code before relying on either. [ADR-0198 §Evidence and what is not covered]
- ReInit is not sent or applied, no floor is recorded; only the in-place limit move is wired. [ADR-0286 §Consequences; ADR-0331 §Decision]
- Key updates (kind 5, frame 11): profile 4 only, no ACS change, lose every same-parent race, timing not enforced by receivers. [ADR-0331 §Decision]
- Topics, services and bridges shared across a group are engineering builds only. [ADR-0303 §Decision; ADR-0366 §Decision]
