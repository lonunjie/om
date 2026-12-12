# Room services and bridges: heads and records received in the Room (ADR-0303 slice 3)

Date: 2026-12-12. Scope: `services_bots` and `bridges` over `groups`. Engineering builds only (`scope-engines`, ADR-0268):
a release build refuses both new intents with `not_in_this_build`, and its decoder still rejects kinds 19 and 20 as
later-wave values (ADR-0307). No security claim.

## What was built

- **Receiving kinds 19 and 20.** The Room path decodes ordinary events with the W0 registry, which does not know these
  kinds. An engineering build now also tries the W4 registry for exactly these two kinds and requires
  `required_capabilities ["om.room.scope.v1"]`; everything else is unchanged. The member who relays the event adds no
  trust: only the signatures inside it count.
- **Control heads (kind 19).** Core opens the embedded `SignedEnvelope` with the ADR-0269 verifier: every controller
  signature must resolve to an active control device, with a committed credential, of an account Core already holds
  (our own or an active contact's). The head then goes to that service's or bridge's chain in this Room, which refuses a
  rolled-back or replayed head, a wrong version, a missing threshold, a self-bootstrapping controller and endpoint
  resurrection. A competing authority change is kept as evidence and freezes the object: from then on no head is
  trusted for it and further authority changes are refused. At most 64 services and bridges per Room.
- **Installation records (kind 20).** A service installation is kept only if it names this Room, the Room holds a
  current head for the service and the record cites that head (a full-member record must cite one), its creator's own
  Room device signed it (a device of the Room directory, checked against that device's attested key), its creator and
  its approver hold `room.install_service` in the Room now, and a full-member service has its member admit in the
  Room's control state. Updates follow the installation table's rules (one version up, the previous hash, no change of
  service, scope or mode, no return from revocation). A bridge mapping is kept only if it names this Room, cites the
  bridge's current head, has the bridge controllers' threshold of signatures, and the bridge gateway has its member admit.
  The record may carry the head it cites, which is checked first.
- **Bounds.** At most 8 scope events a second from one sending device; the rest are dropped with a notice. At most 512
  accepted heads and records per Room.
- **State.** Each Room logs what it accepted (`group_scope_log`, additive), with the controller accounts whose
  signatures verified; the chains and tables are rebuilt from the log, so a reload or another device reaches the same
  state. Signatures are checked once, at acceptance.
- **Sending.** Two intents, publish a head and announce a record, run every receiver check first and refuse with the
  same reason before anything leaves this device. A query lists the Room's services and bridges (head version, frozen,
  usable endpoints, when last observed, live installations or mappings). The Core-wasm bridge and platform types carry
  them. In an engineering build a new Room's Admin role also holds `room.install_service`.
- **Shared helper.** The list of accounts whose controller signatures Core can verify moved from the engine into
  `room_control::known_accounts`, so the host-fed ADR-0269 path and the Room path use the same list.

## Evidence

`crates/om-core/tests/groups_flow.rs`, four devices on three accounts, both with the test-only fake group engine and with
OpenMLS (`groups-openmls`), all with `scope-engines`:

- `a_service_head_travels_in_the_room_and_rollback_forks_and_strangers_are_refused`: a head relayed by a plain member
  reaches everyone; version 2 replaces it; a rolled-back head (`head_rolled_back`), a head from an unknown controller
  (`head_unknown_controller`), a competing authority change (`head_forked`, then the object shows frozen with no head) and
  a later authority change while frozen (`head_forked_frozen`) are each refused, before sending and by every receiver.
  The state survives a save and reload.
- `a_room_installation_needs_its_head_its_creators_device_the_capability_and_a_member_admit`: the Admin's selected-context
  installation, carrying its head, reaches everyone. Refused with a reason: a full-member installation without member
  admit (`installation_without_member_admit`), a creator without the capability (`installation_not_authorized`), a record
  that names another member as creator (`installation_not_signed_by_creator`), another Room's installation
  (`installation_wrong_room`) and a record citing a superseded head (`installation_stale_head`).
- `a_bridge_mapping_is_refused_without_its_gateways_member_admit_and_floods_are_cut`: a bridge head is accepted; its
  mapping is refused (`mapping_without_member_admit`); the ninth scope event in one second from one device is dropped
  (`scope_rate_limited`).

The bodies are the frozen services and bridges wire vectors, re-controlled by test accounts and re-signed by test
devices. The whole group-flow suite, Core's library tests and the ADR-0269 tests pass with and without `scope-engines`;
clippy is clean with `-D warnings`.

## Limits

- Rooms do not yet admit service or bridge members (member admit of a ServicePrincipal or BridgePrincipal), so every
  full-member installation and every bridge mapping is refused today, with a reason. Approval evidence is checked as
  "the named approver holds `room.install_service`", not against a recorded decision.
- Freshness is the time Core accepted a head (runtime clock); nothing yet asks for a newer head when one grows old.
- Authority is the Room's current control state, as for topics: this engine keeps no older epoch window.
- One agent family wrote the code and the tests. No independent review.

## Next

Slice 4: Room pages in the engineering build (topics, connected services, bridges) over this state.
