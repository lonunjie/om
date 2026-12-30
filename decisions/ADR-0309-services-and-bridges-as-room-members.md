# ADR-0309 — Services and bridges as full Room members: admission, leaf keys, removal (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive). Engineering only (`scope-engines`, ADR-0268, ADR-0299): a release build refuses the new intents with `not_in_this_build` and never binds a service or bridge leaf. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Amended by:** [ADR-0448](ADR-0448-both-release-modules-carry-bots-in-groups.md) (both release modules carry bots in groups; bridges stay engineering only).
- **Date:** 2026-12-12
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-12 ("Complete as many as you can autonomously. Make the best decisions to reach our goal for this messaging app.").
- **Builds on:** [`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md) ("Human roster vs cryptographic clients", "OM authentication for MLS", "Bots", "Bridges"), [`SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md`](../docs/architecture/ecosystem/SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md) ("Service endpoint credentials", mode 4 "Full Room service member", "Revocation in Rooms"), [`INTEROPERABILITY_BRIDGES_AND_FOREIGN_PROVENANCE.md`](../docs/architecture/ecosystem/INTEROPERABILITY_BRIDGES_AND_FOREIGN_PROVENANCE.md) §6, ADR-0122 (no self-bootstrap, anti-rollback), ADR-0128 rules 1 and 8, ADR-0129 (two positions only; revoked endpoints leave every Room), ADR-0189 1.4 (leaf binding), ADR-0284 (256-leaf cap of the first PQ profile), ADR-0291 rule 2 (a full member acts only in its own Room), ADR-0293 (Room messages as an authenticated channel), [ADR-0303](ADR-0303-room-scope-data-travels-in-the-room.md) (heads and records travel in the Room), [ADR-0307](ADR-0307-room-scope-carriage-wire.md).

## Context

ADR-0303 made a service's or bridge's signed control head and its installation or mapping travel in the Room, checked by every member. A full-member installation and every bridge mapping already require the principal's member admit in `GroupControlState`, but no Room can make that admit: the add path knows only accounts, whose leaves are proven by account control heads (ADR-0189 1.4). The frozen W1 `GroupControlState` already has typed principals (kind 2 service, 3 bridge) and `endpoint_policy` 2 (`service_endpoints`), and the room capabilities registry already names `room.install_service` and `room.add_bridge` (both protected). What is missing is the rule that proves a service endpoint's MLS leaf, who may commit the admit, and how other members see and undo it.

## Decision

1. **Same admit, typed principal.** A service or bridge joins a Room through the existing `control.member.admit` intent with principal kind 2 (service) or 3 (bridge), `endpoint_policy` 2 and no roles. No wire changes: the W1 structures already carry all of it.
2. **Who may add.** The acting member needs `room.manage_admission` (the admit) and, for a service, `room.install_service`, for a bridge, `room.add_bridge`, at the parent state (ADR-0121 rule 1). Both are protected, so they are never minted by `room.manage_roles` alone. Where a Room's governance needs more than one approver (ADR-0128 rule 8), the admit is refused (`quorum_not_supported`) until the quorum path exists: it fails closed rather than skipping the quorum. Rooms created today need one approver, and in an engineering build their Admin role holds both capabilities. Every member re-checks this on the Commit; nobody else's word counts.
3. **The Room must already hold the principal's head.** The admitter's device and every receiving member require an accepted, unforked head for that service or bridge in the Room (ADR-0303 slice 3). The admitter publishes the head in the Room before the admit, and one sender's messages arrive in order, so members hold it when the Commit arrives. A member that does not hold it drops the Commit as unbound, the same bounded failure as a missing account head; holding such Commits until the head arrives is later work (What stays open).
4. **Endpoint leaves.** A service endpoint is an MLS client of its own, with a dedicated leaf signature key generated in its engine. Its BasicCredential carries the endpoint ID and the endpoint's signature over (endpoint ID, leaf key) under the new label `OM-GROUP-MLS-ENDPOINT-LEAF-SIG-v1` (`DS-SIG`, role 3, signer the endpoint ID), verified with the endpoint key that the Room's current head lists. A leaf binds only if that endpoint is active in every tip of the chain and revoked in none, its key uses crypto profile 1, and for a service its execution mode is `remote_om` (2); a `local_component` or `remote_web_service` endpoint never enters a Room. The label differs from the device leaf label, so a device attestation can never be read as an endpoint's or the other way round. Nothing a KeyPackage, release or Commit asserts about a leaf is authority: Core compares it with the head, as for devices.
5. **What an admit may add.** At least one leaf, every leaf an endpoint of that one principal, no endpoint twice, and at most 4 endpoints of one principal in a Room. At most 8 service and bridge principals in a Room. Endpoint leaves count toward the profile's leaf cap (256 for the first PQ profile, ADR-0284) and principals toward the Room's member cap. The admit fails before anything is sent if any of this does not hold. Members check the same on the Commit (`commit_roster_mismatch`, `added_endpoint_unbound`, `group_full`).
6. **Consent.** A service or bridge consents by its controllers listing the endpoint in a signed head and by the endpoint releasing its KeyPackage to the admitting member. There is no invitation over a 1:1, because a service has no account relationship. How the admitting host obtains the KeyPackage is the service's transport; Core trusts only the head.
7. **Directory.** Each admitted endpoint is recorded with its principal kind and its endpoint key in a directory of its own, apart from the people's devices. Code that reasons about people's devices (call keys, expressive recipients, device evidence, rejoin, route carriage) therefore never sees an endpoint. Expressive media is refused in a Room with an endpoint leaf, because its recipient proof needs every leaf to be a person's device.
8. **Removal.** `control.member.remove` of the service or bridge (`room.remove_member`, basis unchanged) removes every leaf the directory holds for that principal and no other, exactly as for an account. A full-member service or bridge cannot leave by itself in this ADR, because its endpoints do not commit yet.
9. **Revoked endpoints fail closed.** If a head accepted in the Room revokes, quarantines or no longer lists an endpoint whose leaf is in the Room, members send no application messages there and say why (`service_endpoint_revoked`) until a Commit removes it. Until slice 2 builds the endpoint-only removal (ADR-0129, needs no capability, ADR-0128 rule 1 liveness), an admin removes the whole principal. Stopping sends never depends on the service.
10. **What others see.** The Room view lists services and bridges apart from the people, with their kind and endpoint count; the screens (slice 4) say plainly that a service can read everything in the Room and that a bridge carries messages out of OM (GROUP_CHAT_ARCHITECTURE "Bridges"), and show an admit and a removal in the Room's notices.
11. **What a full member may do.** Nothing yet: messages authored by service or bridge leaves are dropped until slice 3 defines their posting basis (the installation's trigger filter and ADR-0291 rule 2 scope, ADR-0297 limits), and endpoints never commit. A full member can read; it cannot act.
12. **No newcomers meanwhile.** While a Room holds a service or bridge member, inviting or admitting people and adding devices is refused (`room_has_service_member`). A newcomer's Welcome would carry an endpoint leaf it cannot prove, because the Room's heads do not travel with the Welcome yet, and it would refuse the Welcome. Slice 5 lifts this. Removing the service or bridge lifts it at once.
13. **Handing out the Welcome.** Once the admitting device's Commit is accepted, Core hands the Welcome and the Room's control state to the host as an event (`scope_member_welcome`), because the route to an endpoint is slice 3.
14. **Off for users.** Behind `scope-engines` in Core and the engineering entry in the web app. A release Core refuses both intents and binds no endpoint leaf, so a Commit adding one is dropped.

## Slices

| Slice | Content | Done when |
|---|---|---|
| 1 (done) | Admit and remove a service or bridge through the Room flow: leaf binding by the Room's head, authority, caps, directory kind, fail-closed sends on a revoked endpoint, roster kind in the views | A real endpoint engine joins from the Welcome and reads a member's message; another member applies the same Commit; an unauthorized admit, a missing or forked head, an unattested or revoked endpoint and a removal each behave as above |
| 2 | Endpoint-only removal of a revoked endpoint by any member after `sequencing_timeout` | A head revoking an endpoint ends with its leaf removed and sends resumed, without an admin |
| 3 | The endpoint side: routes for its frames, and the posting basis of a full member | A full-member service answers in the Room within its installation's scope and limits |
| 4 | Engineering screens: add and remove from the Room page, roster labels, notices | Two members see the same service, labelled as reading everything |
| 5 | Newcomers to a Room with a service or bridge: the Welcome carries the Room's heads, so the joiner can prove the endpoint leaves | A person joins a Room that holds a service and reads its messages |

## Why this and not the alternatives

- **Reuse the device leaf label for endpoints:** one fewer label, but a signature by a key that is both a device credential and an endpoint key would bind in both roles. A separate label costs nothing.
- **A new admit operation for services:** a wire change to a frozen W1 operation set for no gain; typed principals already exist.
- **Admit all endpoints the head lists:** offline endpoints have no KeyPackage to give; requiring all would block admission on the least available endpoint.
- **Let the service post at once:** a service reading the Room is the trust step members can judge; acting needs the trigger filter and limits that slice 3 decides.

## Consequences

- A test Room can hold a service or bridge that reads its messages, visible to every member, removable by an admin.
- One label is added to `om-domain-separation.json` (additive registry change). No wire, event kind or capability is added.

## Departure

None. The design documents already describe full-member services and bridges as MLS members with endpoint credentials; this ADR names the leaf proof and the bounds.

## What stays open

- Holding an admit Commit whose head has not arrived yet, instead of dropping it.
- The endpoint side (slice 3): KeyPackage transport, frame routes, posting.
- Quorum for protected transitions, for Rooms that configure one.
- Independent review before any release.
