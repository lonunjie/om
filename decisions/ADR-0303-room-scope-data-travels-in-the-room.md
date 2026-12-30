# ADR-0303 — Room-scope data travels in the Room: how services, bridges and communities learn real Room state (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive). Engineering only behind `scope-engines` (ADR-0268); nothing here reaches a release. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Amended by:** [ADR-0446](ADR-0446-both-release-modules-carry-bots-in-groups.md) (both release modules carry bots in groups; bridges stay engineering only).
- **Date:** 2026-12-12
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-12 ("Complete as many as you can autonomously. Make the best decisions to reach our goal for this messaging app.").
- **Scope:** `communities_publications` (topics, moderation), `services_bots` (Room installations and control heads), `bridges` (Room mappings and control heads). Spaces, publications and personal-scope services are out of scope.
- **Builds on:** [`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md) (GroupControlState, Bots, Bridges, Membership privacy), [`GROUP_COMMIT_AND_STATE_CONVERGENCE.md`](../docs/architecture/groups/GROUP_COMMIT_AND_STATE_CONVERGENCE.md) §4, [`SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md`](../docs/architecture/groups/SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION.md), [`METADATA_THREAT_MODEL.md`](../docs/threat-model/METADATA_THREAT_MODEL.md) §6, §12, §13, ADR-0121 (authorization epoch), ADR-0122 rule 6 and ADR-0129 rule 6 (members keep the highest validated control head), ADR-0128 rule 11 (bridge freshness), ADR-0176 (W1 group wire), ADR-0262 (services wire), ADR-0264 (bridges wire), ADR-0269 (head observation), ADR-0293 (Room MLS application messages as an authenticated channel; membership and epoch rules), ADR-0299 (engineering entry).

## Context

The engineering engines for Room topics, moderation, Room services and Room bridges are pure reducers. Today the host feeds them only from this device: nothing carries another member's topic, another member's service installation or a service's new control head from the Room. So a Room page in the engineering build would show only what this device proposed, which would mislead. ADR-0269 rule 5 left carriage of control heads out of v1 and asked for its own wire ADR, vectors and review. The constitution says such a boundary is settled in the design before code (C-26), that every signed or hashed object has canonical encoding and vectors before freeze (C-47), and that interoperability never lowers a floor (C-20).

Three facts shape the answer:

1. Part of the wire already exists. `moderation.redact` (kind 7), `pin.set` (6) and the topic kinds 11 to 14 are frozen W1 `ConversationEvent` bodies (ADR-0176, [`om-w1-event-bodies.json`](../spec/registries/om-w1-event-bodies.json)). The Room flow does not send or apply them yet.
2. Membership already has a carrier. A full-member service or a bridge gateway that holds Room keys is a member whose `principal_ref` is a ServicePrincipal; adding or removing it is a `GroupControlIntent` (member admit 1, member remove 2) bound to the MLS commit (GROUP_COMMIT §4). No new intent kind is needed for membership.
3. ADR-0293 already relies on Room MLS application messages as an authenticated channel: MLS sender authentication binds a message to the sender's leaf and so to one DeviceID, the message binds the epoch, and the Room keeps no past epochs beyond its window.

## Decision

1. **One carrier: the Room itself.** Room-scope data travels only inside the Room: as Room MLS application messages (`ConversationEvent`s) or, for anything that changes who holds Room keys, as `GroupControlIntent`s bound to an MLS commit. It never travels by a side channel, a provider-readable message, a gossip protocol between members or a directory. A host may still hand Core a head it got some other way (ADR-0269 rule 1), and Core verifies it the same way; such a head carries no more trust than one from the Room.
2. **Who sent it is what MLS says.** A receiver takes the sending device from the MLS message, never from the body, as ADR-0293 does. It drops a message from a device that is not a member in that message's epoch, from a revoked or quarantined device, or from an epoch outside the Room's window. Authority is checked against the Room's `GroupControlState` as of the message's epoch (ADR-0121): the sender's roles give its capabilities, and a reducer gets those capabilities and nothing else.
3. **Frozen bodies first, no new wire.** Slice 1 carries the bodies that are already frozen: the topic kinds 11 to 14 (`room.create_topic`, `room.manage_topics`, `room.post`, as the topic reducer already checks) and `moderation.redact` (7, `room.redact_others`). The Room flow sends them, decodes them strictly against the W1 structs, and applies them to the Room's own topic and moderation state. Pins and the rest of moderation follow the same path later.
4. **State is per Room.** Topic, moderation, service and bridge state is kept per (profile, ConversationID), in the Room's snapshot, never per profile. Leaving a Room keeps what was learned while a member (METADATA §6: former members keep what they learned) and stops applying anything new.
5. **Membership changes stay group intents.** Installing a full-member service or admitting a bridge gateway is a member admit whose authorization carries the installation's or mapping's approval evidence (ADR-0262, ADR-0264); removing one is a member remove, which rotates Room keys like any removal. Removal of a revoked service endpoint keeps ADR-0122's rule: no capability needed, coordinator first, then any member after `sequencing_timeout`. No new `GroupControlIntent` kind.
6. **Two new event kinds, frozen before any code sends them.** Control heads and installation records need a carrier that does not exist. Slice 2 freezes two W1 `ConversationEvent` kinds, by the V-005 method (CDDL, registered fields and labels, positive and negative vectors, two independently written codecs agreeing) and additively under ADR-0165:
   - `scope.control_head`: carries one `SignedEnvelope` of a `ServiceControlState` or `BridgeControlState`, as exact bytes. A receiver verifies it as ADR-0269 rule 2 says (controller signatures resolved to active control devices of a single account Core holds; highest validated head kept; rollback refused; a fork freezes; a reducing successor accepted) and stamps freshness from the runtime clock (ADR-0269 rule 4). Any member may relay a head; the sender's identity adds no trust to it.
   - `scope.installation`: announces one `ServiceInstallation` or bridge mapping record of the Room, as exact signed bytes with its `state_head`. A receiver keeps it only if the record names this Room, its head verifies, and the Room's `GroupControlState` shows the matching member admit (for a full member) or the approval the record cites; otherwise it is shown as unverified or dropped, never trusted on the sender's word.
   Each carries `required_capabilities` naming a new capability (`om.room.scope.v1`), so a client without it rejects the event cleanly instead of half-applying it. Kinds and capability are assigned in the freeze, not here.
7. **Bounds.** A body is at most the W1 limit of 64 KiB. A receiver keeps at most 64 heads per Room (the ServiceChain bound per service still applies) and ignores more than 8 scope events per second from one sending device, saying so in the Room's notices, as ADR-0293 rule 7 does for call signals.
8. **What stays private.** Everything here is encrypted to the Room. The delivery provider sees Room ciphertext and its size and timing, as for any Room message; it learns no topic title, no installed service, no bridge and no controller (METADATA §6, §12, §13). Members learn which services and bridges the Room has and who controls them, which is what the design requires them to be shown.
9. **Off for users.** All of it is behind `scope-engines` in Core and the engineering entry in the web app (ADR-0268, ADR-0299). A release decoder keeps rejecting the two new kinds as later-wave values, and keeps ignoring kinds 11 to 14 and 7 as today.

## Slices

| Slice | Content | Done when |
|---|---|---|
| 1 | (done: [report](../docs/reports/2026-12-12-room-topics-carriage.md)) Topics and `moderation.redact` through the Room flow: send intents, strict decode, authorization at the message's epoch, per-Room state, queries | Two devices in a test Room see the same topics and the same redaction; an unauthorized or stale-epoch event changes nothing |
| 2 | Wire freeze of `scope.control_head` and `scope.installation` (done: [ADR-0307](ADR-0307-room-scope-carriage-wire.md), kinds 19 and 20) | Both codecs agree on every vector; registries and CDDL updated additively |
| 3 | (done: [report](../docs/reports/2026-12-12-room-scope-receive.md)) Core receive path for both kinds, per Room | A rolled-back head, a forked head, a head from an unknown controller and an installation without its member admit are each refused with a reason |
| 4 | (done: [report](../docs/reports/2026-12-12-room-scope-pages.md)) Room pages in the engineering build (topics, connected services, bridges) over that state | The pages show another member's changes, not only this device's |

## Why this and not the alternatives

- **Gossip of heads between members outside the Room:** a second channel with its own authentication and metadata, for no gain over the Room's own messages.
- **Putting heads into `GroupControlState`:** would make every head change a commit and a coordinator round, and would change a frozen W1 object.
- **A provider-hosted service registry:** a mandatory authority (C-01) and provider-visible service metadata (METADATA §12).

## Consequences

- Slice 1 needs no wire change and starts now.
- Slice 2 changes registries and CDDL additively and needs the freeze evidence before slice 3 sends anything.
- ADR-0269 rule 5 is answered for Rooms by rule 6 here; kind 2 to 4 controllers stay out.

## Departure

None from audited text. Like ADR-0293, review is by AI at the owner's direction; a finding by anyone would change this ADR.

## What stays open

- Bans, timeouts and restrictions beyond redaction, which need a carrier of their own or a `GroupControlState` field.
- Space-level carriage and publications.
- Independent review.
