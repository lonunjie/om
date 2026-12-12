# AI crypto review, area 9: decoders and reducers of the six newer scopes

AI crypto review · 2026-12-12 · area 9 of 9

**This is an AI review, done at the owner's direction (2026-12-12) in place of a human review.** It was done by a
Claude session that did not write the code under review, working adversarially from a fresh context. It is not an
independent audit, and the beta wording "not independently audited; no security claims" is unchanged by it.

## Design sources read

- Read: [`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md) "Publication control and signing-key continuity" and the
  PUB-01 to PUB-14 suite; [`SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY.md`](../architecture/ecosystem/SERVICE_CREATION_DISCOVERY_AND_DELEGATED_AGENCY.md) and
  [`SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md`](../architecture/ecosystem/SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md) on the random ServiceID; ADR-0262 (services wire freeze); the
  ServiceControlState and PublicationControlState entries of [`spec/registries/om-numeric-fields.json`](../../spec/registries/om-numeric-fields.json).
- Read in earlier areas: [`CANONICAL_ENCODING.md`](../architecture/crypto/CANONICAL_ENCODING.md), the crypto, identity and discovery domain documents.
- Not read in full: [`INTEROPERABILITY_BRIDGES_AND_FOREIGN_PROVENANCE.md`](../architecture/ecosystem/INTEROPERABILITY_BRIDGES_AND_FOREIGN_PROVENANCE.md), [`PLUGIN_AND_APP_EXTENSION_ARCHITECTURE.md`](../architecture/ecosystem/PLUGIN_AND_APP_EXTENSION_ARCHITECTURE.md),
  [`IMPORT_EXPORT_AND_USER_ESCAPE.md`](../architecture/ecosystem/IMPORT_EXPORT_AND_USER_ESCAPE.md), the LAN rendezvous document and the scope ADRs other than ADR-0262. The bridge,
  plugin, portability and LAN modules were therefore checked for decoding and state-machine soundness only, not
  against every rule of their documents.

## Where these scopes stand

Nearly all of this code is off in signed releases: the reducers for Publications, Spaces, the plugin host's
components, the asynchronous key responder and the wasm handles that feed them build only with `scope-engines`,
which a `production` build refuses (ADR-0268). The parts compiled into every build are the Room checks of service and
bridge control states (`room_control.rs`, behind the hidden Rooms surface) and the LAN frame codec. So nothing found
here reaches users of the current beta.

## Code reviewed

- The shared OM-CBOR strict decoder (`crates/om-codec/src/cbor.rs`): shortest-form integers and lengths, no tags,
  floats or indefinite lengths, sorted and unique map keys of one type, depth 24, 4096 items per container, 64 KiB
  strings, no trailing bytes, an overall byte bound, and wiping of partly decoded secrets. Sound; preallocation per
  container is bounded, and the scope fuzz targets check that every product decoder accepts only what this decoder and
  the frozen registry accept.
- `room_control.rs` (service and bridge control signatures), `service_control.rs` (the chain), the engine's
  `room_control_observe`.
- `publication.rs` and the wasm `communities.rs` (Publication control and events, Space control signatures).
- `lan_async_key.rs`, `lan_first_contact.rs`, `bridge_identity.rs` (head), `bridge_room.rs` display text.

## Findings

- **F9-1 (medium, fixed): a Publication signing key that was removed instead of revoked kept posting.** A Publication
  event names the control state it was signed under, and the reducer accepts an older state on purpose, stopping a
  key only when some accepted state records it as revoked with a last valid sequence number. But a successor control
  state could simply leave a key out, and that even counted as an authority-reducing step. Governance removing a stolen
  key that way would have left the thief able to post as the Publication forever, by naming the older state.
  The design says a key leaves only by "a revocation transition [that] records the key's last valid (key, seq)".
  Fix: a successor must list every key of its predecessor (a removed key is marked revoked), so it is refused with
  `DroppedKey` otherwise; a control state may not list one key twice; and a successor's version must be its
  predecessor's plus one (`BadVersion`, as the Space and service chains already require). Regression test
  `pub_10_a_key_leaves_only_by_a_recorded_revocation`. A revoked key now stays in the list, so the registry's limit
  of 64 keys bounds the number of rotations over a Publication's life; a later wire revision could add a compact
  record of retired keys if that ever matters.
- **N9-1 (note): the first service control state seen in a Room wins.** A ServiceID is random by design (ADR-0262),
  not derived from its first state, so a Room member who is someone's contact and learns a ServiceID before the real
  first state reaches that person could offer a competing first state with themselves as controller; the real one
  is then refused there. The squat is visible, because the controllers shown differ, and it needs a member already in
  the Room. Worth closing when services ship, for example by having the Room's installation record name the hash of
  the first control state.
- **N9-2 (note): the threshold of a service control state is not checked against its controller count.** The
  registry allows a threshold of 1 to 32 whatever the number of controllers, so a state can ask for more approvals
  than it has controllers and lock itself. That only harms its own controllers.
- **N9-3 (note, display): `clean_text` removes control and bidirectional-override characters but not zero-width
  characters (U+200B to U+200D, U+FEFF) or the line and paragraph separators (U+2028, U+2029).** Names and offers from
  bridges could carry invisible differences or break onto new lines. Worth adding when the bridge screens are built,
  together with the identifier rules of [`IDENTIFIER_SPOOFING_AND_DISPLAY.md`](../architecture/identity/IDENTIFIER_SPOOFING_AND_DISPLAY.md).

The asynchronous key responder (one use per capability, constant-time lookup, the bundle checked against device,
profile and expiry before sealing, every refusal the same error) and the offline first-contact model (no relationship
or key fetch from reachability alone) match their stated rules.

## Summary

One medium flaw, in code not yet in releases, fixed. The decoding layer under all six scopes is strict and sound.
