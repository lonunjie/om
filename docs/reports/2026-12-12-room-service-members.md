# Services and bridges as Room members (ADR-0309 slice 1)

Date: 2026-12-12. Scope: `services_bots` and `bridges` over `groups`, in the engineering build only (`scope-engines`,
ADR-0268, ADR-0299). Release builds refuse both new intents and never bind a service or bridge leaf. No security claim.

## What was built

- **Admit.** `admit_scope_member` adds a service (object 1) or bridge (2) to a Room through the ordinary
  `control.member.admit`, principal kind 2 or 3, endpoint policy 2, no roles, one KeyPackage per endpoint (at most four).
  Each leaf must be an endpoint that the one accepted, unforked head the Room holds for that object lists as usable,
  on profile 1 (a service endpoint also in mode `remote_om`), whose credential carries the endpoint's signature over
  (endpoint ID, leaf key) under the new label `OM-GROUP-MLS-ENDPOINT-LEAF-SIG-v1`, verified with the key in the head.
  Core checks all of it before anything is sent, then prepares the Commit as for a person.
- **Who may.** The reducer, which every device runs on the Commit, now requires `room.install_service` (service) or
  `room.add_bridge` (bridge) besides admission, no roles, endpoint policy 2 and at most eight services and bridges per
  Room. A Room whose governance needs more than one approver refuses the admit until the quorum path exists. In an
  engineering build the Room's Admin role now also holds `room.add_bridge`.
- **Receiving members.** A member proves the added leaves against its own copy of the Room's head, never against
  what the sender lists. A member that does not hold the head drops the Commit (`added_endpoint_unbound`).
- **Directory apart from people.** Endpoint leaves are recorded in their own directory, not among people's devices,
  so call keys, expressive media, rejoin and route carriage never treat an endpoint as a person's device. The Room
  view lists services and bridges separately (`automated`), with their endpoint count.
- **Welcome.** When the admitting device's Commit is accepted, Core hands the Welcome and the Room's control state to
  the host (`scope_member_welcome`); the route to an endpoint is slice 3.
- **Revoked endpoint.** If a head the Room accepts later revokes, quarantines or drops an endpoint that is a leaf,
  every member stops sending (`service_endpoint_revoked`, and the view says it cannot send) until the service is
  removed. Membership Commits still work, so an admin can remove it.
- **Remove.** `remove_scope_member` removes the principal and every endpoint leaf of it (`room.remove_member`); every
  device drops it from its directory, says so (`scope_member_removed`) and owes the Room a fresh route.
- **Interim rule.** While a Room holds a service or bridge member, inviting or admitting people and adding devices is
  refused (`room_has_service_member`): a newcomer's Welcome would carry an endpoint leaf it cannot prove yet.

## Checks

- Real OpenMLS and the test engine (`crates/om-core/tests/groups_flow.rs`): a service endpoint, as its own MLS client
  with a 24-byte endpoint ID, is refused before its head is in the Room, refused with an impostor's attestation and
  refused for a member without the capability; once admitted, every member lists it apart from the people, the
  endpoint joins from the Welcome and decrypts a member's message, and the other members still read it. Inviting a
  person is refused. A head revoking the endpoint stops sends on every device; removing the service resumes them and
  the endpoint cannot read the next message. The directory survives a save and reload.
- A member without the head drops the admit Commit while the others apply it.
- The endpoint attestation does not verify as a device attestation or the other way round, nor for another leaf key,
  another endpoint ID, an ID outside 16 to 32 bytes, or the endpoint's own key.
- Every other group flow test passes on both engines, except `removing_a_member_from_the_room_takes_it_out_of_the_call`
  on OpenMLS, which already failed on main before this change (`bad_journal_state`) and belongs to the group-call work.
- Clippy (both builds), `tsc -b` and `make check`.

## Not built

- Holding an admit Commit until its head arrives (slice 1 drops it).
- Endpoint-only removal of a revoked endpoint without an admin (slice 2).
- The endpoint side: KeyPackage transport, frame routes and what a full member may post (slice 3). Messages from
  endpoint leaves are dropped.
- Screens to add and remove a service or bridge (slice 4), and newcomers to a Room that holds one (slice 5).
