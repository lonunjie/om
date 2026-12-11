# ADR-0286 — Group migration record: the wire for moving a group to a new crypto profile (delegated; additive)

- **Status:** Delegated design decision (additive). Independent review remains required, including a human cryptographer before any group is moved.
- **Date:** 2026-12-11
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.")
- **Scope:** the wire encoding that [ADR-0175](ADR-0175-v019-group-migration-is-an-om-level-authenticated-transition.md) rule 5 left open, G-V19-4, G-V19-6 and G-V19-7, and the classical group profile entry that [ADR-0281](ADR-0281-first-pq-group-profile-and-equal-generation-replacement.md) rule 5 allocates with it. Adds one W1 object type (`GroupMigration`, type 69), two domain-separation labels, one MLS GroupContext extension, one `group_binding_kind` value, three `group_frame_kind` values and CryptoProfile 2. No W0 object or frozen value changes; the two W1 group corpora only move their first out-of-range negative vector (`binding_kind` 4 to 5, `frame_kind` 7 to 10), because those values are now assigned. The ADR-0107 adoption triggers are unchanged, so no group moves yet.
- **Amends:** ADR-0173 (rule 4 also re-adds a device a migration set aside, section 6), ADR-0175 (ReInit replaces the `reboot` construction, and the record takes type 69 because type 32 went to `GroupRouteRecord` in ADR-0189)
- **Source:** ADR-0175; ADR-0281; [ADR-0284](ADR-0284-size-limit-for-the-first-pq-group-profile.md); [`docs/reports/2026-12-11-pq-group-bandwidth-review.md`](../docs/reports/2026-12-11-pq-group-bandwidth-review.md) section 5 (the ReInit probe on OpenMLS 0.10.0-rc.2); [`verification/prototypes/v019-hybrid-pq-migration/README.md`](../verification/prototypes/v019-hybrid-pq-migration/README.md) G-V19-1 to G-V19-7; OpenMLS 0.10.0-rc.2 `group/mls_group/{reinit,creation}.rs`.

## Context

ADR-0175 decided what a group migration must guarantee and left its wire open. Three facts since then shape the wire:

1. **OpenMLS 0.10 implements RFC 9420 ReInit.** The probe moved a classical group into the hybrid suite with OM's credential, carried a stand-in for OM's binding in the ReInit proposal, and saw the old group stop sending. ReInit links the successor's key schedule to the old group's last epoch with a resumption PSK, which `reboot` never did (G-V19-3).
2. **ReInit has two hard rules.** A Commit that carries a ReInit proposal carries no other proposal, and the successor must have the same members as the old group (RFC 9420 section 11.2; OpenMLS checks both). A device that cannot yet join the new suite therefore cannot simply be left out of the successor (G-V19-6).
3. **Post-quantum Welcomes are large.** At suite 0x0010 a Welcome with its ratchet tree is about 50 KB for 8 members and 390 KB for 64. A group transport frame body is at most 131,000 bytes, so a Welcome with the tree inside does not fit for groups near the product's 32-member cap.

ADR-0128 rule 8 also applies: crypto profile transitions are automatic and monotone, and no governor can veto, delay or reverse them.

## Decision

### 1. ReInit is the wire

A group migration is an RFC 9420 ReInit. The `reboot` construction of ADR-0175 stays prototype evidence only, and no production build sends or accepts it. ADR-0175's OM-level properties stay normative on top of ReInit, because ReInit checks none of them and carries a downgrade as readily as an upgrade.

### 2. The record

`GroupMigration` (object type 69, W1, signature role `device`, label `OM-GROUP-MIGRATION-SIG-v1`, hash label `OM-GROUP-MIGRATION-HASH-v1`, `max_bytes` 16384; CDDL [`spec/cddl/group-migration.cddl`](../spec/cddl/group-migration.cddl)) carries:

| Key | Field | Meaning |
|---:|---|---|
| 2 | `conversation_id` | unchanged by the migration |
| 3 | `migration_id` | 16 random bytes; the successor's GroupContext names it |
| 4, 5 | `previous_state_hash`, `previous_state_version` | the GroupControlState at the parent; unchanged by the migration |
| 6 | `previous_mls_epoch` | the old group's epoch at which the first migration Commit applies |
| 7 | `old_mls_group_id` | 16 to 64 bytes |
| 8, 9 | `from_profile`, `to_profile` | CryptoProfile ids with a `security_generation.group` entry |
| 10 | `to_ciphersuite` | the MLS code point the registry pins for `to_profile` |
| 11 | `new_mls_group_id` | 16 to 64 bytes, different from the old one |
| 12 | `old_group_retention` | seconds, 3600 to 604800 (section 7) |
| 13 | `set_aside_devices` | optional set of 1 to 255 DeviceIDs (section 6) |

The coordinator that commits the migration signs the record with its composite Ed25519 + ML-DSA-65 device signature, like every W1 group object, so who may move a group is never decided by one family of mathematics (G-V19-7).

### 3. How it binds to the old group

Each Commit of a migration has a `GroupCommitBinding` with the new `binding_kind` 4 (`migration`): `reducing` false, `intent_hash` the record's hash, `resulting_state_hash` equal to `previous_state_hash`, and `committer_device` the record's signer. For the ADR-0173 ordering key a migration counts as coordinator-sequenced and non-reducing, so a reduction at the same parent always wins over it, and a losing migration is simply tried again at the new parent with a new record.

A migration is one Commit, or two when devices are set aside:

1. **Set aside** (only with `set_aside_devices`): a Commit at `previous_mls_epoch` with only Remove proposals, one per set-aside device.
2. **ReInit:** a Commit with only the ReInit proposal, at `previous_mls_epoch` (or the next epoch after a set-aside). Its proposal names `new_mls_group_id`, `to_ciphersuite` and the successor's GroupContext extensions, which are `om.room_context` (unchanged) and the new `om.group_profile`.

`mls_commit_hash` in each binding binds the exact Commit bytes, so the record together with the ReInit Commit binds the successor's group id, suite and extensions before any Welcome exists (ADR-0175 rule 4, "or Commit").

### 4. Where the profile and the floor live (G-V19-4)

The GroupControlState does not change. The group's profile lives in the MLS GroupContext, in a new critical extension `om.group_profile` (`0xF04E`; content CBOR `{0: 1, 1: profile_id, ? 2: migration_id}`), registered in [`om-mls-extensions.json`](../spec/registries/om-mls-extensions.json). A group whose GroupContext has no such extension is on the classical group profile, CryptoProfile 2 (section 9).

Each device keeps a group floor that only rises: the highest `security_generation.group` it has seen for the conversation. A new member joining by Welcome takes the floor from the extension in the GroupContext it joins. So the ConversationID, roster, authority and state hash are unchanged, and the floor is still bound into authenticated group state: the successor's key schedule commits to its GroupContext.

### 5. What every receiver checks

A device applies a migration only if all of these hold, and otherwise refuses it like any invalid Commit:

1. The record verifies under the committer's device key at a validated ACS head; its signer is `committer_device` of every binding; its `intent_hash` matches.
2. The parent matches: conversation, state hash and version, old group id and epoch.
3. `from_profile` is the group's current profile, and [`Registry::migration_allowed`](../crates/om-core/src/crypto/profile.rs) admits `to_profile` against the device's floor and its validated SecurityAdvisories (ADR-0281 rule 4). A downgrade, an unregistered or test-range target, and a lateral move between two healthy profiles are refused.
4. `to_ciphersuite` is the suite the registry pins for `to_profile`, and the ReInit proposal names exactly `new_mls_group_id`, `to_ciphersuite` and an `om.group_profile` extension with `to_profile` and `migration_id`.
5. Every set-aside device is a leaf of the old group, and the committer is not among them.
6. **Size:** the old group's leaf count, counting set-aside devices, is within the target profile's `max_group_members` (ADR-0284). Setting devices aside can never be used to fit under the limit.
7. On joining the successor: its GroupContext is the one the ReInit proposal named, and its members are exactly the old group's leaves after the set-aside, compared by DeviceID and a valid composite leaf attestation (the probe showed that a suite with another leaf signature scheme changes the credential bytes, so the library's byte comparison is not enough there).

### 6. Readiness, and devices that are not ready (G-V19-6)

1. **Readiness travels in band.** A device whose client supports a higher-generation group profile sends the coordinator a KeyPackage for that suite, released for this Room only, in a new frame `profile_ready` (frame kind 9). Nothing is fetched from a Home, so no Home learns that a migration is coming.
2. **The coordinator migrates when every leaf is ready**, choosing the target by ADR-0165 selection over the profiles the leaves released, not counting profiles below the floor.
3. **Devices that are not ready are set aside, not dropped.** After a readiness wait of at least 7 days, the coordinator may set aside the devices still not ready, so that one old phone in a drawer cannot hold a whole group back. A set-aside device stays in the GroupControlState roster and is listed in the signed record. When it releases a KeyPackage for the group's profile, any member re-adds it to the successor with a recovery Commit, or it joins by its own external commit. This extends ADR-0173 rule 4, which re-adds devices of the canonical roster after a fork, to a device of the canonical roster that a migration set aside; the same roster gate applies. The readiness wait is client behaviour, like `sequencing_timeout`, not a validity rule.
4. If the ReInit Commit loses at its parent after a set-aside landed, the set-aside devices are re-added to the old group by a recovery Commit, and the next attempt lists them again if they are still not ready.

### 7. The old group

After the ReInit Commit merges, the old group sends and commits nothing (the library enforces this) and keeps only tail decryption within `past_epoch_window`. A device deletes the old group's state, including its classical secrets, at `old_group_retention` after it applied the migration, or earlier once every device admitted to the successor has sent there, because after that no tail can still arrive (G-V19-1, G-V19-2).

### 8. Carriage

Three frame kinds are added to `group_frame_kind`, each carried like every group frame inside the sealed 1:1 delivery to one device:

| Kind | Name | Body |
|---:|---|---|
| 7 | `migration` | the signed record, the signed binding and the MLS Commit (set-aside or ReInit) |
| 8 | `migration_welcome` | `migration_id`, a Welcome for this device only, and the successor's ratchet tree, inline when it fits or as an encrypted blob reference |
| 9 | `profile_ready` | the profile id and one group release (KeyPackage, DeviceCredential, route) |

A Welcome is split per recipient (one `EncryptedGroupSecrets` entry each, the same encrypted GroupInfo), and the ratchet tree travels outside the Welcome. The joiner checks the tree against the GroupContext's tree hash, so a blob store gains nothing by changing it. This is what lets a post-quantum group near the product cap fit the frame limit.

### 9. The classical group profile

CryptoProfile 2, `OM-Group-Classical-v1`, status `experimental` like profile 1, is the group profile every v1 group already runs: MLS suite 0x0001 (X25519, AES-128-GCM, SHA-256, Ed25519), OM's composite commit binding and leaf attestation, `security_generation.group` 1, and no 1:1 entry. Allocating it changes no group: it names what exists, so a floor and a `from_profile` can be written down.

### 10. What the person sees

Nothing during the readiness wait. When a group moves to a profile with post-quantum confidentiality, each member sees one line in the conversation: "Messages in this group now use post-quantum encryption." The group's security label follows (ADR-0107). A set-aside device sees, in that group only, that it needs an update to keep getting new messages there. Nobody sees cipher suites, epochs or the set-aside of someone else's device.

### 11. Abuse and metadata

- **Forced downgrade:** refused by rule 5.3 at every receiver, whoever signs.
- **Churn:** an upgrade happens at most once per generation, and an equal-generation move only away from a deprecated or forbidden profile, so a coordinator cannot make every member pay for repeated migrations.
- **Exclusion by set-aside:** visible in the signed record, bounded to old leaves, never the committer, and undone by the device itself the moment it is ready, because its external commit is gated only by the roster. It never helps a group fit a size limit.
- **Replay and races:** the record names its parent, so a replay fails rule 5.2, and competing migrations are ordered by ADR-0173.
- **Relays and Homes** see sealed frames whose sizes look like a large add: one bigger Commit and one Welcome per device. They do not learn that a migration happened or which suite the group uses. The group's routes are per Room and do not change (ADR-0189), so no new route links the old and the new MLS group.

## Consequences

- Wire: [`spec/cddl/group-migration.cddl`](../spec/cddl/group-migration.cddl); the ranges of `binding_kind` in [`group.cddl`](../spec/cddl/group.cddl) and `frame_kind` in [`group-transport.cddl`](../spec/cddl/group-transport.cddl) grow by addition; [`om-object-types.json`](../spec/registries/om-object-types.json), [`om-numeric-fields.json`](../spec/registries/om-numeric-fields.json), [`om-domain-separation.json`](../spec/registries/om-domain-separation.json), [`om-mls-extensions.json`](../spec/registries/om-mls-extensions.json) and [`om-crypto-profiles.json`](../spec/registries/om-crypto-profiles.json) gain rows.
- Core: the record's codec, signature and receiver checks of section 5 rules 1 to 6 are built and tested in [`crates/om-core/src/groups/migration.rs`](../crates/om-core/src/groups/migration.rs) and the binding rules in `groups.rs`. Sending a migration, rule 5.7 and the frames wait for the OpenMLS 0.10.0 final move, which needs its own ADR replacing ADR-0187's 0.9.0 pin.
- G-V19-4, G-V19-6 and G-V19-7 are closed; G-V19-1 to G-V19-3 are closed by ReInit and section 7.
- Still open, as before: the final IANA code point, two interoperable implementations, independent review, and V-019 rerun on 0.10.0 final with the literal ReInit.
