# Design sources read

Post-quantum group bandwidth review (ADR-0107 trigger 3) and an RFC 9420 ReInit probe · 2026-12-11

This report measures what a hybrid post-quantum group suite costs OM, with the real library and OM's real credential, as
ADR-0281 rule 3 asks, and records that the library now implements ReInit. It proposes a size limit and drafts the
profile entry. It registers nothing and changes no design: the profile is allocated only when all ADR-0107 triggers hold,
under the final code point.

### Read in full

- [ADR-0107](../../decisions/ADR-0107-per-conversation-pq-status-and-group-pq-transition.md),
  [ADR-0175](../../decisions/ADR-0175-v019-group-migration-is-an-om-level-authenticated-transition.md),
  [ADR-0281](../../decisions/ADR-0281-first-pq-group-profile-and-equal-generation-replacement.md)
- [CRYPTOGRAPHY_AND_AGILITY.md](../architecture/crypto/CRYPTOGRAPHY_AND_AGILITY.md) (read in full for the agility report the same day)
- [spec/registries/om-crypto-profiles.json](../../spec/registries/om-crypto-profiles.json)
- The V-019 prototype README and [`crates/om-core/src/groups/openmls.rs`](../../crates/om-core/src/groups/openmls.rs)
  (credential, capabilities, context extension), [`groups/endpoint.rs`](../../crates/om-core/src/groups/endpoint.rs)
  (`attest_leaf`, `leaf_attested`), [`crypto/sig.rs`](../../crates/om-core/src/crypto/sig.rs) (`DeviceSigner`)
- OpenMLS 0.10.0-rc.2 source: `group/mls_group/{builder,creation,proposal,exporting}.rs` (ReInit) and `tests/reinit.rs`

### Read in part

- [2026-11-13-groups-plan.md](2026-11-13-groups-plan.md) (gap G7, the provisional v1 group cap)
- [2026-12-11-crypto-agility-and-pq-readiness.md](2026-12-11-crypto-agility-and-pq-readiness.md) sections 6 and 7

## 1. What was measured

The probe is [`verification/prototypes/pq-group-bandwidth/`](../../verification/prototypes/pq-group-bandwidth/README.md);
its output is [`pq-group-bandwidth-latest.json`](../../verification/results/pq-group-bandwidth-latest.json). It runs stock
OpenMLS 0.10.0-rc.2 with OM's group credential exactly as Core builds it: one length byte, the 16-byte DeviceID, and the
composite Ed25519 + ML-DSA-65 attestation of the MLS leaf key from `attest_leaf`. A member that joined from the Welcome
checks every leaf's attestation, applies every commit and decrypts a message, so each size belongs to a working group.
All 59 checks pass.

## 2. Results

Bytes as sent. "Joiner" is the Welcome with the ratchet tree in it. An update is one member's self-update commit, which
every other member downloads: best case on a populated tree (one encryption per tree level), worst case right after a
batch add (every parent blank, one encryption per other member).

| | 0x0001 (today) | 0x0010 (ADR-0281) | 0x0020 (ML-DSA-44) |
|---|---|---|---|
| KeyPackage | 3.7 KB | 6.0 KB | 12.0 KB |
| Application message, 200 B of text | 346 B | 346 B | 2.7 KB |
| Joiner, 64 members | 238 KB | 389 KB | 628 KB |
| Joiner, 256 members | 950 KB | 1.5 MB | 2.5 MB |
| Joiner, 1000 members | 3.7 MB | 6.0 MB | 9.7 MB |
| Update, 64 members, best / worst | 4.5 KB / 9.1 KB | 19 KB / 86 KB | 25 KB / 93 KB |
| Update, 256 members, best / worst | ~5 KB / 25 KB | ~24 KB / 313 KB | ~30 KB / 324 KB |
| Update, 1000 members, best / worst | ~5 KB / 86 KB | ~29 KB / 1.2 MB | ~35 KB / 1.2 MB |

Values with ~ are calculated from the measured cost per tree level (about 2.4 KB per level for both hybrid suites,
measured at 8 and 64 members); every other value is measured.

## 3. Findings

1. **OM's own credential is most of a KeyPackage today.** The composite attestation is about 3.4 KB of the classical 3.7
   KB KeyPackage, and of the classical 3.6 MB tree for 1000 members. The hybrid KEM adds about 2.4 KB per leaf
   (the 1,216-byte X-Wing public key in the leaf and in each parent node), so a joiner downloads about 60% more, not the
   tenfold the bare algorithm sizes suggest.
2. **The real cost of 0x0010 is the worst-case commit.** Each X-Wing ciphertext is 1,120 bytes against 32 for X25519,
   so an update that must encrypt to many members separately grows about fourteenfold: 1.2 MB at 1000 members, which a
   relay sends to 999 devices (about 1.2 GB for one commit). The worst case happens right after many members are added
   at once, or after many leave, until members' own updates fill the tree again.
3. **ADR-0281's choice holds, and for one more reason.** 0x0020 signs every application message with ML-DSA-44, so each
   message carries about 2.4 KB of signature: a 200-byte text becomes 2.7 KB instead of 346 bytes. For a chat app that
   is the dominant cost, and 0x0010 avoids it while OM's composite commit binding keeps group control on two families.
4. **ADR-0281 rule 1.4's numbers were low.** They were calculated without OM's credential: about 2.7 KB per KeyPackage
   and 2.6 MB of tree at 1000 members for 0x0010. Measured with the credential they are 6.0 KB and 4.8 MB (6.0 MB with
   the Welcome). The comparison the rule draws (0x0010 is the smaller choice) is unchanged.
5. **Two crypto backends agree.** A creator on the RustCrypto provider and a joiner on the libcrux provider exchange a
   Welcome, an update and a message in both hybrid suites. This is one library, so it is not trigger 2 (two independent
   interoperable implementations).

## 4. Proposed size limit for the first post-quantum group profile

ADR-0281 rule 3 says this review sets a size limit. Proposed: **the first post-quantum group profile applies to groups of
up to 256 members.** At that size a joiner downloads about 1.5 MB once, a typical commit is about 24 KB, and the worst
commit stays near 300 KB. Above it, the worst commit grows past 1 MB per member on mobile networks. A larger group stays
on the classical profile and is labeled as classically confidential, as every group is today (R-173). The limit does not
bind the reference client now, whose provisional group cap is 32 (groups plan, gap G7), and it is written into the profile
entry when the entry is allocated. It should be checked again on a real phone under the V-022 performance budgets.

**Decided the same day:** [ADR-0284](../../decisions/ADR-0284-size-limit-for-the-first-pq-group-profile.md) adopts the
256 limit. It counts MLS leaves, refuses new members above it, never refuses a current member's new device, and lets
only groups at or under it move to the profile.

## 5. ReInit: OpenMLS 0.10 implements it, and it fits OM

ADR-0175 built the group migration on OpenMLS 0.9.0's `reboot`, because 0.9.0 had no ReInit, and its consequences say
the literal RFC 9420 reading of V-019 "is not met and cannot be until a library implements it". OpenMLS 0.10.0-rc.2
implements it: `propose_reinit`, the successor builder `reinit(..).build_reinit(..)`, and joining with
`StagedWelcome::build_from_reinit`, with a resumption PSK that links the successor's key schedule to the old group's last
epoch. The probe shows, with OM's credential:

- A classical group of three reinitializes into 0x0010. All three merge the ReInit commit, the old group stops sending,
  the successor runs on 0x0010 under a new group id with the same three attested devices, and its tags and messages agree.
- **OM's binding can ride in the ReInit itself.** The proposal names the successor's GroupContext extensions, so a
  stand-in for the ADR-0175 rule 4 binding put there is committed in the old group (where OM's composite commit binding
  would sign it too) and arrives in every member's new GroupContext.
- A successor that drops a member is refused by the member check.
- **Into a suite whose leaf signature changes (0x0020), OpenMLS' member check does not fit OM.** It compares credentials
  byte for byte, and OM's credential carries the attestation of the leaf key, which a new signature scheme changes. The
  same three devices are refused. With that check off, OM's own check (same DeviceIDs, each attestation valid) admits them.
  So for such a suite OM must compare members by DeviceID and attestation itself, as ADR-0175 rule 2 already has each
  joiner check the roster. For 0x0010 the leaf signature stays Ed25519, devices keep their keys, and the library check fits.

What this means, without changing any ADR: when OM moves to OpenMLS 0.10.0 final (a new ADR replacing ADR-0187's 0.9.0
pin; a release candidate is not pinned in the product), RFC 9420 ReInit can carry the ADR-0175 migration. ADR-0175 already
allows this ("an implementation that has a conforming ReInit may use it"). Its OM-level properties stay normative: the
signed transition by an authorized roster device, the unchanged ConversationID and state hash, the monotone floor of
ADR-0165 and ADR-0281 rule 4 (`Registry::migration_allowed`), and the retirement of the old group. ReInit does not check
any of those, and it would carry a downgrade as readily as an upgrade, so the floor check stays OM's. V-019 should be
rerun on 0.10.0 final with the draft's code point and the literal ReInit.

## 6. Draft profile entry (not registered)

For review only. It is allocated when all ADR-0107 triggers hold, under the final code point, in the same change as or
after the classical group entry and the migration wire (ADR-0281 rule 5).

```json
{
  "id": "<assigned at allocation; test range 65280..65535 until then>",
  "name": "<assigned at allocation>",
  "status": "experimental",
  "group_mls_ciphersuite": {
    "name": "MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519",
    "code_point": "<final IANA value; 0x0010 in draft-ietf-mls-pq-ciphersuites -07 and -08>",
    "kem": "MLKEM768-X25519",
    "kem_id": 25722,
    "signature": "Ed25519",
    "spec": "<the published RFC>"
  },
  "group_commit_binding_signatures": ["Ed25519", "ML-DSA-65"],
  "leaf_attestation_signatures": ["Ed25519", "ML-DSA-65"],
  "max_group_members": 256,
  "security_generation": { "group": 2 },
  "note": "Hybrid PQ group confidentiality (X25519 + ML-KEM-768). MLS-layer sender authentication is Ed25519 only and is not claimed post-quantum; group control is two families through OM's composite commit binding and leaf attestation (ADR-0281 rule 2). Groups above max_group_members stay on the classical group profile."
}
```

## 7. Trigger state after this review

| ADR-0107 trigger | State |
|---|---|
| Published suite with assigned code points | Not yet: the draft is with the IESG and IANA has not assigned them |
| Two interoperable implementations | Not yet shown; this probe covers one library with two crypto backends |
| OM bandwidth and commit-size review | **Done by this report**, with the size limit proposed in section 4 |
| New immutable profile entry | Drafted in section 6, not allocated |

Nothing here needs the operator now. When the code points are assigned and interop is shown, the operator's decision is
whether to accept the size limit and allocate the entry.
