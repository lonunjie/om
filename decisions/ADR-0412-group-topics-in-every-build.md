# ADR-0412 — Group topics for everyone

- **Status:** Accepted. The operator was told that communities and group topics waited for their decision and answered "Yes to all you've suggested. Build everything." (Majal, 2026-12-28); the details below are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-28
- **Class:** shipping and product choices over frozen wire. No wire object, registry or CDDL changes: the bodies are the W1 ones (`message.create` key 6, kinds 11 to 14).
- **Amends:** ADR-0365 rule 11 and ADR-0366 point 4, for topics only: they no longer stay in the engineering build.
- **Builds on:** ADR-0087, ADR-0121 rule 7, ADR-0303 slice 1, ADR-0347 (maturity gates belong to the stability phase), ADR-0366, ADR-0371.
- **Design sources read:** in full, the documents and ADRs that the design gate lists for `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy`, `time_ordering_events` and `ux_accessibility_personalization`, with ADR-0303, ADR-0365 and ADR-0366; as summaries, `client_endpoint_distribution`, `discovery_first_contact`, `relay_reachability` and `communities_broadcast_topics`.

## Context

Core carried Room topics since ADR-0303 slice 1, behind the engineering feature only, and the only screen was a test
section. The design makes a Topic a named organizational unit inside one group, with no members or keys of its own.

## Decision

1. **In every build.** Making, renaming, resolving and archiving a topic, sending into one and moving a message are no
   longer behind `scope-engines`. Services and bridges stay engineering only.
2. **Who runs topics.** A new group's Admin role holds `room.create_topic` and `room.manage_topics`; the admin right
   "Manage topics" gives them to another admin. A group made before this names neither capability in any role, so nobody
   there could be given them: its Admin role holders hold both. Every member derives this from the same group state.
3. **Chat mode only.** A group stays one chat; "All" shows everything. A topic is a filter with its own writing box. The
   row of topics appears once the group has one. Forum and announcement modes get no setting.
4. **What goes into a topic.** Text, replies, mentions, link cards, files, photos, voice and video. A reply takes the
   topic of the message it answers. Polls, stickers and view-once messages are offered outside a topic only.
5. **A topic a device has not heard of** does not drop the message: it shows in "All", and under the topic once the topic
   arrives. Refusing it would lose words. A rename or status change that comes before its topic is kept and applies
   when the topic does (ADR-0121 rule 6).
6. **Newcomers are told the topics.** The topic messages sent before someone joined cannot be read by them. When an
   account is let in, or a member's new device is, one account says each open or resolved topic again as ordinary
   `topic.create` and `topic.status.set` events: whoever let them in if they hold `room.create_topic`, else the first
   member account by AccountID that does. Members that already have the topic change nothing. Archived topics are not
   repeated.
7. **Archiving hides.** An archived topic leaves the row; its messages stay in "All".

## Where did authority go?

Nowhere new. Every receiver checks the sender's capabilities in the group, as before.

## Consequences

- A build from before this (web 0.4.1) shows no topics and does not show messages sent into one. A release note must say
  that everyone in a group needs the update before using topics.
- If the person who must repeat the topics is offline, the newcomer sees them when that person next runs the app.
- Someone who was told a topic again sees the teller as its maker. That matters only for a custom role that can make
  topics and not manage them.
- A move of a message a device does not have is refused there, not held.
- Topic follow and mute, and scoped per-topic moderators, are not built.
