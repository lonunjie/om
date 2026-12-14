// SPDX-License-Identifier: MPL-2.0
//! `GroupMigration` (object 69): the record that moves a group to another crypto profile (ADR-0286, ADR-0175).
//!
//! A migration is an RFC 9420 ReInit, preceded by one Commit of Remove proposals when devices that are not ready are
//! set aside. Each of those Commits carries a `GroupCommitBinding` of `binding_kind` 4 whose `intent_hash` is this
//! record's hash. What is here is the part every receiver checks before any MLS state changes:
//!
//! * the record's strict codec, its composite device signature and its hash;
//! * the `om.group_profile` GroupContext extension (`0xF04E`), whose absence means the classical group profile 2;
//! * [`check_migration`], ADR-0286 section 5 rules 1 to 6 (record and bindings, parent, the profile rule of ADR-0281
//!   rule 4, the pinned suite, the set-aside bounds and the size limit of ADR-0284);
//! * [`check_set_aside_effect`] and [`check_reinit_proposal`], the parts of rules 4 and 5 that read what the MLS
//!   engine reports about the two Commits.
//!
//! The in-place limit-only move of ADR-0328 (profile 3 to 4: one MLS group, one settings Commit) is sent by
//! [`prepare_limit_move`] and applied by [`apply_limit_move`]. Sending a ReInit migration, the join check of rule 5.7
//! and the welcome and profile-ready frames wait for the OpenMLS 0.10.0 final move.

use super::binding::{
    BindingParams, KIND_MIGRATION, VerifiedBinding, binding_body, claimed_signer, mls_commit_hash,
    sign_binding, verify_binding,
};
use super::mls::{CryptoEnv, EpochInfo, GroupCrypto};
use super::{
    GroupError, R, a, b, digest_of, digest_value, err, map, opt, registry, req, u, unique,
};
use crate::crypto::PROFILE_V1;
use crate::crypto::profile::{ConversationType, MigrationRefusal, Registry};
use crate::crypto::sig::{
    DeviceSigner, ROLE_DEVICE, ds_hash, ds_sig, envelope, open_envelope, signature_entry,
};
use om_codec::{Value, encode};
use std::collections::BTreeSet;
use std::sync::OnceLock;

pub const OBJECT_TYPE: u64 = 69;
/// `DS-SIG` label of a signed `GroupMigration`.
pub const LBL_MIGRATION_SIG: &str = "OM-GROUP-MIGRATION-SIG-v1";
/// `DS-HASH` label of a `GroupMigration` body: the `intent_hash` of its bindings.
pub const LBL_MIGRATION_HASH: &str = "OM-GROUP-MIGRATION-HASH-v1";
/// MLS GroupContext extension type of `om.group_profile` (om-mls-extensions.json).
pub const EXT_GROUP_PROFILE: u16 = 0xF04E;
/// The group profile of a GroupContext without `om.group_profile` (ADR-0286 section 9).
pub const CLASSICAL_GROUP_PROFILE: u64 = 2;
/// `OM-Group-HybridPQ-Draft-v1`: the hybrid post-quantum group profile on the draft MLS suite 0x0010 (ADR-0306 rule 2).
pub const HYBRID_PQ_DRAFT_GROUP_PROFILE: u64 = 3;
/// `OM-Group-HybridPQ-Draft-Large-v1`: profile 3 with a higher limit and the rules of ADR-0314 decision 3 (ADR-0324).
pub const HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE: u64 = 4;
/// The profile a new group starts on (ADR-0306 rule 4). Profile 4 is used for a new Room only where the host turned
/// larger Rooms on (ADR-0324 rule 3); until a phone has been measured at 512 leaves this stays profile 3.
pub const NEW_GROUP_PROFILE: u64 = HYBRID_PQ_DRAFT_GROUP_PROFILE;
/// `old_group_retention` bounds in seconds (section 7).
pub const RETENTION_MIN: u64 = 3600;
pub const RETENTION_MAX: u64 = 604_800;
const MAX_BYTES: usize = 16_384;

/// A `GroupMigration` body.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Migration {
    pub conversation_id: Vec<u8>,
    pub migration_id: [u8; 16],
    pub previous_state_hash: [u8; 32],
    pub previous_state_version: u64,
    pub previous_mls_epoch: u64,
    pub old_mls_group_id: Vec<u8>,
    pub from_profile: u64,
    pub to_profile: u64,
    pub to_ciphersuite: u64,
    pub new_mls_group_id: Vec<u8>,
    pub old_group_retention: u64,
    /// A set: written sorted; empty when no device is set aside.
    pub set_aside_devices: Vec<Vec<u8>>,
}

fn arr<const N: usize>(x: Vec<u8>) -> R<[u8; N]> {
    x.try_into().map_err(|_| GroupError("malformed"))
}

impl Migration {
    /// The canonical body, checked by the registry codec and [`Migration::decode`] before it is returned.
    pub fn body(&self) -> R<Vec<u8>> {
        let mut m = vec![
            (0, Value::Uint(OBJECT_TYPE)),
            (1, Value::Uint(1)),
            (2, Value::Bytes(self.conversation_id.clone())),
            (3, Value::Bytes(self.migration_id.to_vec())),
            (4, digest_value(&self.previous_state_hash)),
            (5, Value::Uint(self.previous_state_version)),
            (6, Value::Uint(self.previous_mls_epoch)),
            (7, Value::Bytes(self.old_mls_group_id.clone())),
            (8, Value::Uint(self.from_profile)),
            (9, Value::Uint(self.to_profile)),
            (10, Value::Uint(self.to_ciphersuite)),
            (11, Value::Bytes(self.new_mls_group_id.clone())),
            (12, Value::Uint(self.old_group_retention)),
        ];
        if !self.set_aside_devices.is_empty() {
            let mut d = self.set_aside_devices.clone();
            d.sort();
            m.push((13, Value::Array(d.into_iter().map(Value::Bytes).collect())));
        }
        let body = encode(&map(m));
        Self::decode(&body)?;
        Ok(body)
    }

    /// Strict decode: the registry codec first, then the cross-field rules.
    pub fn decode(body: &[u8]) -> R<Self> {
        registry()
            .check_body("GroupMigration", body)
            .map_err(GroupError)?;
        let v = om_codec::decode(body, om_codec::Limits::OM, MAX_BYTES).map_err(GroupError)?;
        if u(req(&v, 0)?)? != OBJECT_TYPE {
            return err("wrong_type");
        }
        let x = Migration {
            conversation_id: b(req(&v, 2)?)?,
            migration_id: arr(b(req(&v, 3)?)?)?,
            previous_state_hash: arr(digest_of(req(&v, 4)?)?)?,
            previous_state_version: u(req(&v, 5)?)?,
            previous_mls_epoch: u(req(&v, 6)?)?,
            old_mls_group_id: b(req(&v, 7)?)?,
            from_profile: u(req(&v, 8)?)?,
            to_profile: u(req(&v, 9)?)?,
            to_ciphersuite: u(req(&v, 10)?)?,
            new_mls_group_id: b(req(&v, 11)?)?,
            old_group_retention: u(req(&v, 12)?)?,
            set_aside_devices: opt(&v, 13, |s| a(s)?.iter().map(b).collect())?.unwrap_or_default(),
        };
        // The same group id is the in-place limit-only move (ADR-0328), which never sets a device aside; whether the
        // two profiles really differ only in their limit is checked against the registry in `check_migration`.
        if x.in_place() && !x.set_aside_devices.is_empty() {
            return err("group_id_reused");
        }
        if x.from_profile == x.to_profile {
            return err("migration_no_change");
        }
        if !(RETENTION_MIN..=RETENTION_MAX).contains(&x.old_group_retention) {
            return err("retention_out_of_range");
        }
        if !unique(&x.set_aside_devices) {
            return err("set_aside_duplicate");
        }
        Ok(x)
    }

    /// ADR-0328: the record moves the group in place (one MLS group, one settings Commit), not by ReInit.
    pub fn in_place(&self) -> bool {
        self.new_mls_group_id == self.old_mls_group_id
    }

    /// `DS-HASH("OM-GROUP-MIGRATION-HASH-v1", body)`.
    pub fn hash_of_body(body: &[u8]) -> [u8; 32] {
        ds_hash(LBL_MIGRATION_HASH, body)
    }
}

/// The signed record: one device signature by the committing coordinator. `rnd` is the FIPS 204 hedging input.
pub fn sign_migration(
    signer: &DeviceSigner,
    device_id: &[u8],
    body: &[u8],
    rnd: [u8; 32],
) -> Vec<u8> {
    let s = signer.sign_with(
        &ds_sig(LBL_MIGRATION_SIG, PROFILE_V1, ROLE_DEVICE, device_id, body),
        rnd,
    );
    envelope(
        body.to_vec(),
        vec![signature_entry(device_id, PROFILE_V1, ROLE_DEVICE, s)],
    )
}

/// A verified record with the exact body it was signed over, its signer and its hash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedMigration {
    pub record: Migration,
    pub body: Vec<u8>,
    pub signer: Vec<u8>,
    pub hash: [u8; 32],
}

/// The device the envelope names as signer, read without verifying, so Core can find its key at a validated ACS head.
pub fn migration_signer(signed: &[u8]) -> Option<Vec<u8>> {
    claimed_signer(signed)
}

/// Verify a signed record under `signer_pk`, the key Core found for [`migration_signer`]. Nothing here trusts a key
/// carried in the message.
pub fn verify_migration(signed: &[u8], signer_pk: &[u8]) -> R<VerifiedMigration> {
    let signer = claimed_signer(signed).ok_or(GroupError("malformed"))?;
    let body = open_envelope(
        signed,
        LBL_MIGRATION_SIG,
        PROFILE_V1,
        ROLE_DEVICE,
        &signer,
        signer_pk,
    )
    .map_err(|_| GroupError("bad_signature"))?;
    let record = Migration::decode(&body)?;
    let hash = Migration::hash_of_body(&body);
    Ok(VerifiedMigration {
        record,
        body,
        signer,
        hash,
    })
}

// ------------------------------------------------------------------ om.group_profile

/// The content of `om.group_profile`: `{0: 1, 1: profile_id, ? 2: migration_id}`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GroupProfileExt {
    pub profile_id: u64,
    pub migration_id: Option<[u8; 16]>,
}

impl GroupProfileExt {
    pub fn encode(&self) -> Vec<u8> {
        let mut m = vec![(0, Value::Uint(1)), (1, Value::Uint(self.profile_id))];
        if let Some(id) = self.migration_id {
            m.push((2, Value::Bytes(id.to_vec())));
        }
        encode(&map(m))
    }

    /// Strict: canonical bytes, version 1, a profile id in 1..65535, at most the three known keys.
    pub fn decode(bytes: &[u8]) -> R<Self> {
        let v = om_codec::decode(bytes, om_codec::Limits::OM, 64).map_err(GroupError)?;
        let Value::Map(entries) = &v else {
            return err("malformed");
        };
        for (k, _) in entries {
            if !matches!(k, Value::Uint(0..=2)) {
                return err("unknown_field");
            }
        }
        if u(req(&v, 0)?)? != 1 {
            return err("unknown_version");
        }
        let profile_id = u(req(&v, 1)?)?;
        if !(1..=65_535).contains(&profile_id) {
            return err("malformed");
        }
        let migration_id = opt(&v, 2, |x| arr::<16>(b(x)?))?;
        let x = GroupProfileExt {
            profile_id,
            migration_id,
        };
        if x.encode() != bytes {
            return err("non_canonical");
        }
        Ok(x)
    }
}

/// The group profile a GroupContext states: the `om.group_profile` content when present, else the classical profile.
pub fn group_profile_of(ext: Option<&[u8]>) -> R<u64> {
    ext.map_or(Ok(CLASSICAL_GROUP_PROFILE), |e| {
        GroupProfileExt::decode(e).map(|x| x.profile_id)
    })
}

// ------------------------------------------------------------------ registry pins

/// What the crypto-profile registry pins for a group profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GroupPins {
    /// `group_mls_ciphersuite.code_point`.
    pub ciphersuite: u64,
    /// `max_group_members`, counted in leaves (ADR-0284); `None` when the profile sets no limit of its own.
    pub max_group_members: Option<u64>,
    /// `max_commit_adds`: the most new leaves one Commit may add (ADR-0314 decision 3.1); `None` when unlimited.
    pub max_commit_adds: Option<u64>,
    /// Digest of everything that protects the group (hash, generation, suite, commit binding and leaf attestation
    /// signatures). Two profiles with the same bundle differ only in their limits (ADR-0314 decision 4).
    pub bundle: [u8; 32],
}

/// The digest [`GroupPins::bundle`] holds for one registry row.
fn bundle_of(p: &serde_json::Value) -> [u8; 32] {
    let parts = serde_json::json!([
        p["hash_alg"],
        p["security_generation"]["group"],
        p["group_mls_ciphersuite"]["code_point"],
        p["group_commit_binding_signatures"],
        p["leaf_attestation_signatures"],
    ]);
    crate::crypto::sha256(&[b"OM-GROUP-PROFILE-BUNDLE-v1", parts.to_string().as_bytes()])
}

/// ADR-0314 decision 4: a move from `from` to `to` that changes only the limit. `Some(true)` when the limit rises (the
/// move is allowed although the two have one generation), `Some(false)` when it falls (always refused), `None` when
/// the two differ in anything that protects the group, or either is unknown.
pub fn limit_only_move(
    pins: &dyn Fn(u64) -> Option<GroupPins>,
    from: u64,
    to: u64,
) -> Option<bool> {
    let (f, t) = (pins(from)?, pins(to)?);
    if from == to || f.bundle != t.bundle {
        return None;
    }
    // A profile with no limit of its own is unlimited, so it is the highest.
    let lim = |p: GroupPins| p.max_group_members.unwrap_or(u64::MAX);
    (lim(f) != lim(t)).then(|| lim(t) > lim(f))
}

/// The pins of `id` in `spec/registries/om-crypto-profiles.json`.
pub fn registry_pins(id: u64) -> Option<GroupPins> {
    static PINS: OnceLock<Vec<(u64, GroupPins)>> = OnceLock::new();
    PINS.get_or_init(|| {
        let raw = include_str!("../../../../spec/registries/om-crypto-profiles.json");
        let v: serde_json::Value = serde_json::from_str(raw).expect("frozen registry parses");
        v["profiles"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| {
                let cs = p["group_mls_ciphersuite"]["code_point"].as_u64()?;
                Some((
                    p["id"].as_u64()?,
                    GroupPins {
                        ciphersuite: cs,
                        max_group_members: p["max_group_members"].as_u64(),
                        max_commit_adds: p["max_commit_adds"].as_u64(),
                        bundle: bundle_of(p),
                    },
                ))
            })
            .collect()
    })
    .iter()
    .find(|(i, _)| *i == id)
    .map(|(_, p)| *p)
}

// ------------------------------------------------------------------ receiver checks

/// The old group as this device holds it at the parent.
#[derive(Clone, Copy, Debug)]
pub struct OldGroup<'a> {
    pub conversation_id: &'a [u8],
    pub state_hash: [u8; 32],
    pub state_version: u64,
    pub mls_group_id: &'a [u8],
    pub mls_epoch: u64,
    /// The group's current profile ([`group_profile_of`] its GroupContext).
    pub profile: u64,
    /// DeviceIDs of the old group's leaves, set-aside devices included.
    pub leaves: &'a [Vec<u8>],
}

/// This device's profile policy: the table, its pins, the group floor and the ids a validated advisory forbids.
pub struct Policy<'a> {
    pub registry: Registry,
    pub pins: &'a dyn Fn(u64) -> Option<GroupPins>,
    pub floor: u64,
    pub forbidden: &'a [u64],
}

/// One Commit of the migration with its verified binding, in order: the set-aside Commit first when there is one.
#[derive(Clone, Copy, Debug)]
pub struct MigrationCommit<'a> {
    pub binding: &'a VerifiedBinding,
    pub commit: &'a [u8],
}

fn refusal(r: MigrationRefusal) -> GroupError {
    GroupError(match r {
        MigrationRefusal::TargetNotAdmissible => "migration_target_not_admissible",
        MigrationRefusal::Downgrade => "migration_downgrade",
        MigrationRefusal::LateralWithoutRetirement => "migration_lateral",
        MigrationRefusal::TargetDeprecated => "migration_target_deprecated",
        MigrationRefusal::NoChange => "migration_no_change",
    })
}

/// ADR-0286 section 5 rules 1 to 6. Returns the target's group generation, the floor the device moves to once the
/// migration is applied. Rules 4 (the ReInit proposal) and 5.7 read MLS: see [`check_reinit_proposal`].
pub fn check_migration(
    rec: &VerifiedMigration,
    commits: &[MigrationCommit<'_>],
    old: &OldGroup<'_>,
    policy: &Policy<'_>,
) -> R<u64> {
    let m = &rec.record;
    // Rule 1: one binding per Commit, each by the record's signer, naming the record and its parent epoch in order.
    let expected = 1 + usize::from(!m.set_aside_devices.is_empty());
    if commits.len() != expected {
        return err("migration_commit_count");
    }
    for (i, c) in commits.iter().enumerate() {
        let bd = &c.binding.binding;
        if bd.binding_kind != KIND_MIGRATION {
            return err("migration_binding_kind");
        }
        if bd.committer_device != rec.signer {
            return err("signer_not_committer");
        }
        if bd.intent_hash.as_deref() != Some(rec.hash.as_slice()) {
            return err("intent_hash_mismatch");
        }
        if bd.conversation_id != m.conversation_id
            || bd.previous_state_hash != m.previous_state_hash
            || bd.previous_state_version != m.previous_state_version
            || bd.previous_mls_epoch != m.previous_mls_epoch + i as u64
        {
            return err("migration_binding_mismatch");
        }
        if bd.mls_commit_hash != mls_commit_hash(c.commit) {
            return err("commit_hash_mismatch");
        }
    }
    // Rule 2: the parent.
    if m.conversation_id != old.conversation_id
        || m.previous_state_hash != old.state_hash
        || m.previous_state_version != old.state_version
        || m.old_mls_group_id != old.mls_group_id
        || m.previous_mls_epoch != old.mls_epoch
    {
        return err("stale_parent");
    }
    // Rule 3: from the current profile, to one ADR-0281 rule 4 admits.
    if m.from_profile != old.profile {
        return err("migration_from_mismatch");
    }
    // ADR-0314 decision 4: a limit-only move never goes to a lower limit, and to a higher one it is allowed although
    // the two profiles share a generation (it is neither an upgrade nor a downgrade).
    let limit_only = limit_only_move(policy.pins, m.from_profile, m.to_profile);
    if limit_only == Some(false) {
        return err("migration_limit_lowered");
    }
    // ADR-0328: only a limit-only move to a higher limit may keep the group id (move in place); every other move is
    // a ReInit to a new group.
    if m.in_place() && limit_only != Some(true) {
        return err("group_id_reused");
    }
    let generation = match policy.registry.migration_allowed(
        ConversationType::Group,
        m.from_profile,
        m.to_profile,
        policy.floor,
        policy.forbidden,
    ) {
        Err(MigrationRefusal::LateralWithoutRetirement) if limit_only == Some(true) => policy
            .registry
            .get(m.to_profile)
            .and_then(|p| p.generation(ConversationType::Group))
            .ok_or(GroupError("migration_target_not_admissible"))?,
        r => r.map_err(refusal)?,
    };
    // Rule 4: the suite is the one the registry pins.
    let pins = (policy.pins)(m.to_profile).ok_or(GroupError("suite_not_pinned"))?;
    if pins.ciphersuite != m.to_ciphersuite {
        return err("suite_not_pinned");
    }
    // Rule 5: set-aside devices are old leaves, and never the committer. The committer is itself a leaf.
    let leaves: BTreeSet<&[u8]> = old.leaves.iter().map(Vec::as_slice).collect();
    if !leaves.contains(rec.signer.as_slice()) {
        return err("committer_not_leaf");
    }
    for d in &m.set_aside_devices {
        if *d == rec.signer {
            return err("set_aside_committer");
        }
        if !leaves.contains(d.as_slice()) {
            return err("set_aside_not_leaf");
        }
    }
    // Rule 6: the size limit counts every old leaf, set-aside devices included.
    if let Some(max) = pins.max_group_members
        && leaves.len() as u64 > max
    {
        return err("too_many_members");
    }
    Ok(generation)
}

/// Rule 5 on the set-aside Commit as the engine reports it: it removes exactly the listed devices and adds nobody.
pub fn check_set_aside_effect(m: &Migration, added: &[Vec<u8>], removed: &[Vec<u8>]) -> R<()> {
    let want: BTreeSet<&Vec<u8>> = m.set_aside_devices.iter().collect();
    let got: BTreeSet<&Vec<u8>> = removed.iter().collect();
    if !added.is_empty() || got.len() != removed.len() || want != got {
        return err("set_aside_mismatch");
    }
    Ok(())
}

/// The ReInit proposal as the engine reports it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReInitView {
    pub group_id: Vec<u8>,
    pub ciphersuite: u64,
    /// The successor's GroupContext extensions, `(type, content)`.
    pub extensions: Vec<(u16, Vec<u8>)>,
}

/// Rule 4 on the ReInit proposal: it names the record's new group id and suite, an `om.group_profile` with the
/// target profile and this `migration_id`, and otherwise exactly the old GroupContext's extensions, unchanged.
pub fn check_reinit_proposal(
    m: &Migration,
    proposal: &ReInitView,
    old_extensions: &[(u16, Vec<u8>)],
) -> R<()> {
    if proposal.group_id != m.new_mls_group_id || proposal.ciphersuite != m.to_ciphersuite {
        return err("reinit_mismatch");
    }
    let types: Vec<u16> = proposal.extensions.iter().map(|(t, _)| *t).collect();
    if !unique(&types) {
        return err("reinit_mismatch");
    }
    let mut profile = None;
    let mut rest: Vec<&(u16, Vec<u8>)> = Vec::new();
    for e in &proposal.extensions {
        if e.0 == EXT_GROUP_PROFILE {
            profile = Some(GroupProfileExt::decode(&e.1)?);
        } else {
            rest.push(e);
        }
    }
    let want = GroupProfileExt {
        profile_id: m.to_profile,
        migration_id: Some(m.migration_id),
    };
    if profile != Some(want) {
        return err("reinit_profile_mismatch");
    }
    let mut kept: Vec<&(u16, Vec<u8>)> = old_extensions
        .iter()
        .filter(|(t, _)| *t != EXT_GROUP_PROFILE)
        .collect();
    kept.sort();
    rest.sort();
    if kept != rest {
        return err("reinit_extensions_changed");
    }
    Ok(())
}

// ------------------------------------------------------------------ in-place limit-only move (ADR-0328)

fn mls<T>(r: Result<T, super::mls::MlsError>) -> R<T> {
    r.map_err(|e| GroupError(e.0))
}

/// The GroupContext extensions after an in-place move: the old ones unchanged, with `om.group_profile` replaced by
/// `{to_profile, migration_id}`. The old ones must state `from_profile`.
pub fn in_place_extensions(m: &Migration, old: &[(u16, Vec<u8>)]) -> R<Vec<(u16, Vec<u8>)>> {
    let types: Vec<u16> = old.iter().map(|(t, _)| *t).collect();
    if !unique(&types) {
        return err("context_extension_invalid");
    }
    let stated = old
        .iter()
        .find(|(t, _)| *t == EXT_GROUP_PROFILE)
        .map(|(_, c)| c.as_slice());
    if group_profile_of(stated)? != m.from_profile {
        return err("migration_from_mismatch");
    }
    let profile = GroupProfileExt {
        profile_id: m.to_profile,
        migration_id: Some(m.migration_id),
    }
    .encode();
    let mut out: Vec<(u16, Vec<u8>)> = old
        .iter()
        .filter(|(t, _)| *t != EXT_GROUP_PROFILE)
        .cloned()
        .collect();
    out.push((EXT_GROUP_PROFILE, profile));
    Ok(out)
}

/// One in-place move as it travels in a `migration` frame (kind 7): the signed record, the signed binding and the
/// settings Commit. Large Rooms send it through a `large` frame (ADR-0322) like any migration Commit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LimitMove {
    pub signed_record: Vec<u8>,
    pub signed_binding: Vec<u8>,
    pub commit: Vec<u8>,
}

/// The sender of ADR-0328: prepare the in-place limit-only move of `old` to `to_profile` as `device_id`. The engine
/// holds the Commit pending; the caller merges it once the Commit is canonical, or discards it. Every check a
/// receiver runs ([`check_migration`]) runs here first, so a move this device could not apply is never sent.
#[allow(clippy::too_many_arguments)]
pub fn prepare_limit_move(
    engine: &mut dyn GroupCrypto,
    env: &mut CryptoEnv<'_>,
    signer: &DeviceSigner,
    old: &OldGroup<'_>,
    policy: &Policy<'_>,
    to_profile: u64,
    migration_id: [u8; 16],
) -> R<LimitMove> {
    let device_id = engine.device_id().to_vec();
    if limit_only_move(policy.pins, old.profile, to_profile) != Some(true) {
        return err("not_a_limit_raise");
    }
    if mls(engine.epoch(old.mls_group_id))? != old.mls_epoch
        || mls(engine.group_profile(old.mls_group_id))? != old.profile
    {
        return err("stale_parent");
    }
    let pins = (policy.pins)(to_profile).ok_or(GroupError("suite_not_pinned"))?;
    let record = Migration {
        conversation_id: old.conversation_id.to_vec(),
        migration_id,
        previous_state_hash: old.state_hash,
        previous_state_version: old.state_version,
        previous_mls_epoch: old.mls_epoch,
        old_mls_group_id: old.mls_group_id.to_vec(),
        from_profile: old.profile,
        to_profile,
        to_ciphersuite: pins.ciphersuite,
        new_mls_group_id: old.mls_group_id.to_vec(),
        old_group_retention: RETENTION_MIN,
        set_aside_devices: vec![],
    };
    let mut rnd = || {
        let mut r = [0u8; 32];
        env.rng.fill_bytes(&mut r);
        r
    };
    let (r1, r2) = (rnd(), rnd());
    let signed_record = sign_migration(signer, &device_id, &record.body()?, r1);
    let rec = verify_migration(&signed_record, &signer.public())?;
    let extensions =
        in_place_extensions(&record, &mls(engine.group_extensions(old.mls_group_id))?)?;
    let prepared = mls(engine.settings_commit(env, old.mls_group_id, &extensions))?;
    let built = (|| -> R<LimitMove> {
        let body = binding_body(&BindingParams {
            conversation_id: record.conversation_id.clone(),
            binding_kind: KIND_MIGRATION,
            reducing: false,
            previous_state_hash: old.state_hash,
            previous_state_version: old.state_version,
            previous_mls_epoch: old.mls_epoch,
            resulting_mls_epoch: prepared.resulting_epoch,
            intent_hash: Some(rec.hash),
            mls_commit_hash: mls_commit_hash(&prepared.commit),
            resulting_state_hash: old.state_hash,
            committer_device: device_id.clone(),
            readded_devices: vec![],
        })?;
        let signed_binding = sign_binding(signer, &device_id, &body, r2);
        let binding = verify_binding(&signed_binding, &signer.public())?;
        let commit = [MigrationCommit {
            binding: &binding,
            commit: &prepared.commit,
        }];
        check_migration(&rec, &commit, old, policy)?;
        Ok(LimitMove {
            signed_record,
            signed_binding,
            commit: prepared.commit.clone(),
        })
    })();
    if built.is_err() {
        let _ = engine.discard_pending(old.mls_group_id);
    }
    built
}

/// The receiver of ADR-0328: verify and apply an in-place limit-only move. `key_of` is the committer's device key
/// at a validated ACS head (never a key carried in the frame). Nothing changes unless every check passes: the
/// record and binding signatures, ADR-0286 section 5 rules 1 to 6 with ADR-0314 decision 4, and then, in the engine,
/// a Commit whose only proposal sets exactly the old extensions with the new `om.group_profile`, committed by the
/// record's signer. Returns the target's group generation (the floor the device moves to) and the new epoch.
#[allow(clippy::too_many_arguments)]
pub fn apply_limit_move(
    engine: &mut dyn GroupCrypto,
    env: &mut CryptoEnv<'_>,
    key_of: &dyn Fn(&[u8]) -> Option<Vec<u8>>,
    signed_record: &[u8],
    signed_binding: &[u8],
    commit: &[u8],
    old: &OldGroup<'_>,
    policy: &Policy<'_>,
) -> R<(u64, EpochInfo)> {
    let signer = migration_signer(signed_record).ok_or(GroupError("malformed"))?;
    let pk = key_of(&signer).ok_or(GroupError("non_roster_sender"))?;
    let rec = verify_migration(signed_record, &pk)?;
    let binding = verify_binding(signed_binding, &pk)?;
    if !rec.record.in_place() {
        // A ReInit to a new group (another suite) is ADR-0286's path, which is not built.
        return err("frame_kind_not_wired");
    }
    if mls(engine.group_profile(old.mls_group_id))? != old.profile
        || mls(engine.epoch(old.mls_group_id))? != old.mls_epoch
    {
        return err("stale_parent");
    }
    let generation = check_migration(
        &rec,
        &[MigrationCommit {
            binding: &binding,
            commit,
        }],
        old,
        policy,
    )?;
    let expected = in_place_extensions(
        &rec.record,
        &mls(engine.group_extensions(old.mls_group_id))?,
    )?;
    let info =
        mls(engine.process_settings_commit(env, old.mls_group_id, commit, &rec.signer, &expected))?;
    Ok((generation, info))
}

#[cfg(test)]
mod tests {
    use super::super::binding::{BindingParams, binding_body, sign_binding, verify_binding};
    use super::*;
    use crate::crypto::profile::{Profile, Status};
    use crate::crypto::rng::insecure_test_rng::InsecureTestRng;

    const CONV: [u8; 32] = [3; 32];
    const STATE: [u8; 32] = [4; 32];
    const OLD_GID: [u8; 16] = [5; 16];
    const NEW_GID: [u8; 16] = [6; 16];
    const COORD: [u8; 16] = [1; 16];
    const LATE: [u8; 16] = [2; 16];
    const OTHER: [u8; 16] = [9; 16];
    const PQ: u64 = 14;
    const PQ_SUITE: u64 = 0x0010;

    /// The real table plus a stand-in post-quantum group profile at generation 2 (the real one waits on its code point).
    const TABLE: &[Profile] = &[
        Profile {
            id: 2,
            name: Some("OM-Group-Classical-v1"),
            status: Status::Experimental,
            one_to_one: None,
            group: Some(1),
        },
        Profile {
            id: PQ,
            name: None,
            status: Status::Experimental,
            one_to_one: None,
            group: Some(2),
        },
    ];

    fn pins(id: u64) -> Option<GroupPins> {
        match id {
            2 => registry_pins(2),
            PQ => Some(GroupPins {
                ciphersuite: PQ_SUITE,
                max_group_members: Some(3),
                max_commit_adds: None,
                bundle: [14; 32],
            }),
            _ => None,
        }
    }

    fn record(set_aside: &[[u8; 16]]) -> Migration {
        Migration {
            conversation_id: CONV.to_vec(),
            migration_id: [8; 16],
            previous_state_hash: STATE,
            previous_state_version: 7,
            previous_mls_epoch: 40,
            old_mls_group_id: OLD_GID.to_vec(),
            from_profile: 2,
            to_profile: PQ,
            to_ciphersuite: PQ_SUITE,
            new_mls_group_id: NEW_GID.to_vec(),
            old_group_retention: 86_400,
            set_aside_devices: set_aside.iter().map(|d| d.to_vec()).collect(),
        }
    }

    struct Fixture {
        signer: DeviceSigner,
        rng: InsecureTestRng,
    }

    impl Fixture {
        fn new() -> Self {
            let mut rng = InsecureTestRng::from_label(b"migration");
            Fixture {
                signer: DeviceSigner::generate(&mut rng),
                rng,
            }
        }

        fn sign(&mut self, m: &Migration) -> VerifiedMigration {
            let signed = sign_migration(&self.signer, &COORD, &m.body().unwrap(), [1; 32]);
            verify_migration(&signed, &self.signer.public()).unwrap()
        }

        fn bind(&mut self, rec: &VerifiedMigration, epoch: u64, commit: &[u8]) -> VerifiedBinding {
            let body = binding_body(&BindingParams {
                conversation_id: CONV.to_vec(),
                binding_kind: KIND_MIGRATION,
                reducing: false,
                previous_state_hash: STATE,
                previous_state_version: 7,
                previous_mls_epoch: epoch,
                resulting_mls_epoch: epoch + 1,
                intent_hash: Some(rec.hash),
                mls_commit_hash: mls_commit_hash(commit),
                resulting_state_hash: STATE,
                committer_device: COORD.to_vec(),
                readded_devices: vec![],
            })
            .unwrap();
            let signed = sign_binding(&self.signer, &COORD, &body, [2; 32]);
            verify_binding(&signed, &self.signer.public()).unwrap()
        }
    }

    fn leaves(n: &[[u8; 16]]) -> Vec<Vec<u8>> {
        n.iter().map(|d| d.to_vec()).collect()
    }

    fn old(leaves: &[Vec<u8>]) -> OldGroup<'_> {
        OldGroup {
            conversation_id: &CONV,
            state_hash: STATE,
            state_version: 7,
            mls_group_id: &OLD_GID,
            mls_epoch: 40,
            profile: 2,
            leaves,
        }
    }

    fn policy(floor: u64, forbidden: &[u64]) -> Policy<'_> {
        Policy {
            registry: Registry(TABLE),
            pins: &pins,
            floor,
            forbidden,
        }
    }

    #[test]
    fn the_classical_group_profile_is_pinned_and_is_the_default() {
        assert_eq!(
            registry_pins(2),
            Some(GroupPins {
                ciphersuite: 1,
                max_group_members: None,
                max_commit_adds: None,
                bundle: registry_pins(2).unwrap().bundle,
            })
        );
        assert_eq!(registry_pins(1), None, "profile 1 has no group suite");
        assert_eq!(group_profile_of(None), Ok(CLASSICAL_GROUP_PROFILE));
        let e = GroupProfileExt {
            profile_id: PQ,
            migration_id: Some([8; 16]),
        };
        assert_eq!(GroupProfileExt::decode(&e.encode()), Ok(e));
        assert_eq!(group_profile_of(Some(&e.encode())), Ok(PQ));
        // unknown version, unknown key, zero profile, non-canonical: refused
        let bad = |m: Vec<(u64, Value)>| GroupProfileExt::decode(&encode(&map(m)));
        assert!(bad(vec![(0, Value::Uint(2)), (1, Value::Uint(14))]).is_err());
        assert!(
            bad(vec![
                (0, Value::Uint(1)),
                (1, Value::Uint(14)),
                (3, Value::Uint(0))
            ])
            .is_err()
        );
        assert!(bad(vec![(0, Value::Uint(1)), (1, Value::Uint(0))]).is_err());
        assert!(
            bad(vec![
                (0, Value::Uint(1)),
                (1, Value::Uint(14)),
                (2, Value::Bytes(vec![1; 15]))
            ])
            .is_err()
        );
    }

    #[test]
    fn the_record_round_trips_and_its_signature_binds_the_signer() {
        let mut f = Fixture::new();
        let m = record(&[LATE]);
        let body = m.body().unwrap();
        assert_eq!(Migration::decode(&body), Ok(m.clone()));
        let signed = sign_migration(&f.signer, &COORD, &body, [1; 32]);
        assert!(signed.len() <= MAX_BYTES);
        assert_eq!(migration_signer(&signed), Some(COORD.to_vec()));
        let v = verify_migration(&signed, &f.signer.public()).unwrap();
        assert_eq!(v.hash, Migration::hash_of_body(&body));
        let other = DeviceSigner::generate(&mut f.rng);
        assert_eq!(
            verify_migration(&signed, &other.public()),
            Err(GroupError("bad_signature"))
        );
    }

    #[test]
    fn a_malformed_record_is_refused() {
        // The same group id is only the in-place limit-only move (ADR-0328), which never sets a device aside ...
        let reuse = Migration {
            new_mls_group_id: OLD_GID.to_vec(),
            ..record(&[LATE])
        };
        assert_eq!(reuse.body(), Err(GroupError("group_id_reused")));
        // ... and never moves to another suite or generation: here 2 to the post-quantum profile.
        let mut f = Fixture::new();
        let rec = f.sign(&Migration {
            new_mls_group_id: OLD_GID.to_vec(),
            ..record(&[])
        });
        let bd = f.bind(&rec, 40, b"commit");
        let l = leaves(&[COORD, LATE]);
        assert_eq!(
            check_migration(
                &rec,
                &[MigrationCommit {
                    binding: &bd,
                    commit: b"commit"
                }],
                &old(&l),
                &policy(1, &[])
            ),
            Err(GroupError("group_id_reused"))
        );
        let same = Migration {
            to_profile: 2,
            ..record(&[])
        };
        assert_eq!(same.body(), Err(GroupError("migration_no_change")));
        for r in [RETENTION_MIN - 1, RETENTION_MAX + 1] {
            let m = Migration {
                old_group_retention: r,
                ..record(&[])
            };
            assert!(m.body().is_err(), "retention {r}");
        }
        assert!(record(&[LATE, LATE]).body().is_err(), "duplicate set-aside");
    }

    #[test]
    fn an_upgrade_from_the_classical_profile_is_accepted() {
        let mut f = Fixture::new();
        let rec = f.sign(&record(&[]));
        let b = f.bind(&rec, 40, b"reinit");
        let l = leaves(&[COORD, LATE, OTHER]);
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        assert_eq!(check_migration(&rec, &c, &old(&l), &policy(1, &[])), Ok(2));
    }

    /// ADR-0314 decision 4 on the real registry: profile 3 moves to profile 4, never back, and nothing else counts
    /// as a limit-only move.
    #[test]
    fn a_limit_only_move_goes_from_profile_3_to_4_and_never_back() {
        use crate::crypto::profile::CURRENT;
        let (p3, p4) = (
            HYBRID_PQ_DRAFT_GROUP_PROFILE,
            HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE,
        );
        assert_eq!(limit_only_move(&registry_pins, p3, p4), Some(true));
        assert_eq!(limit_only_move(&registry_pins, p4, p3), Some(false));
        assert_eq!(limit_only_move(&registry_pins, p3, p3), None);
        assert_eq!(
            limit_only_move(&registry_pins, 2, p4),
            None,
            "another suite"
        );
        assert_eq!(limit_only_move(&registry_pins, p4, 99), None, "unknown");
        let real = |floor: u64, forbidden: &'static [u64]| Policy {
            registry: CURRENT,
            pins: &registry_pins,
            floor,
            forbidden,
        };
        let mut f = Fixture::new();
        let l = leaves(&[COORD, LATE, OTHER]);
        let up = f.sign(&Migration {
            from_profile: p3,
            to_profile: p4,
            to_ciphersuite: PQ_SUITE,
            ..record(&[])
        });
        let b = f.bind(&up, 40, b"reinit");
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        let on = |profile| OldGroup { profile, ..old(&l) };
        assert_eq!(check_migration(&up, &c, &on(p3), &real(2, &[])), Ok(2));
        assert_eq!(
            check_migration(&up, &c, &on(p3), &real(2, &[4])),
            Err(GroupError("migration_target_not_admissible")),
            "a forbidden target stays refused"
        );
        let down = f.sign(&Migration {
            from_profile: p4,
            to_profile: p3,
            to_ciphersuite: PQ_SUITE,
            ..record(&[])
        });
        let b = f.bind(&down, 40, b"reinit");
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        assert_eq!(
            check_migration(&down, &c, &on(p4), &real(2, &[])),
            Err(GroupError("migration_limit_lowered"))
        );
        assert_eq!(
            check_migration(&down, &c, &on(p4), &real(2, &[4])),
            Err(GroupError("migration_limit_lowered")),
            "not even away from a forbidden profile 4"
        );
    }

    /// Profile 4 is profile 3 with a higher limit and the add rule: the registry rows differ in nothing else.
    #[test]
    fn profile_4_differs_from_profile_3_only_in_its_limits() {
        let raw = include_str!("../../../../spec/registries/om-crypto-profiles.json");
        let v: serde_json::Value = serde_json::from_str(raw).unwrap();
        let row = |id: u64| {
            let mut r = v["profiles"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == id)
                .unwrap()
                .as_object()
                .unwrap()
                .clone();
            for k in ["id", "name", "note", "max_group_members", "max_commit_adds"] {
                r.remove(k);
            }
            r
        };
        assert_eq!(row(3), row(4));
        let (p3, p4) = (registry_pins(3).unwrap(), registry_pins(4).unwrap());
        assert_eq!(p3.bundle, p4.bundle);
        assert_eq!(
            (p3.max_group_members, p3.max_commit_adds),
            (Some(256), None)
        );
        assert_eq!(
            (p4.max_group_members, p4.max_commit_adds),
            (Some(2000), Some(16))
        );
        assert_ne!(registry_pins(2).unwrap().bundle, p3.bundle);
    }

    #[test]
    fn a_set_aside_migration_needs_both_commits_in_order() {
        let mut f = Fixture::new();
        let rec = f.sign(&record(&[LATE]));
        let s = f.bind(&rec, 40, b"remove");
        let r = f.bind(&rec, 41, b"reinit");
        let l = leaves(&[COORD, LATE, OTHER]);
        let p = policy(1, &[]);
        let both = [
            MigrationCommit {
                binding: &s,
                commit: b"remove",
            },
            MigrationCommit {
                binding: &r,
                commit: b"reinit",
            },
        ];
        assert_eq!(check_migration(&rec, &both, &old(&l), &p), Ok(2));
        assert_eq!(
            check_migration(&rec, &both[1..], &old(&l), &p),
            Err(GroupError("migration_commit_count"))
        );
        let swapped = [both[1], both[0]];
        assert_eq!(
            check_migration(&rec, &swapped, &old(&l), &p),
            Err(GroupError("migration_binding_mismatch"))
        );
        let wrong_bytes = [
            both[0],
            MigrationCommit {
                binding: &r,
                commit: b"other",
            },
        ];
        assert_eq!(
            check_migration(&rec, &wrong_bytes, &old(&l), &p),
            Err(GroupError("commit_hash_mismatch"))
        );
        assert_eq!(
            check_set_aside_effect(&rec.record, &[], &leaves(&[LATE])),
            Ok(())
        );
        assert!(check_set_aside_effect(&rec.record, &[], &leaves(&[OTHER])).is_err());
        assert!(check_set_aside_effect(&rec.record, &leaves(&[OTHER]), &leaves(&[LATE])).is_err());
        assert!(check_set_aside_effect(&rec.record, &[], &leaves(&[LATE, OTHER])).is_err());
    }

    #[test]
    fn a_binding_for_another_record_or_signer_is_refused() {
        let mut f = Fixture::new();
        let rec = f.sign(&record(&[]));
        let other = f.sign(&Migration {
            migration_id: [7; 16],
            ..record(&[])
        });
        let b = f.bind(&other, 40, b"reinit");
        let l = leaves(&[COORD, OTHER]);
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        assert_eq!(
            check_migration(&rec, &c, &old(&l), &policy(1, &[])),
            Err(GroupError("intent_hash_mismatch"))
        );
        let mut by_other = rec.clone();
        by_other.signer = OTHER.to_vec();
        let b = f.bind(&rec, 40, b"reinit");
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        assert_eq!(
            check_migration(&by_other, &c, &old(&l), &policy(1, &[])),
            Err(GroupError("signer_not_committer"))
        );
    }

    #[test]
    fn a_replay_at_another_parent_is_refused() {
        let mut f = Fixture::new();
        let rec = f.sign(&record(&[]));
        let b = f.bind(&rec, 40, b"reinit");
        let l = leaves(&[COORD, OTHER]);
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        let p = policy(1, &[]);
        let moved = OldGroup {
            mls_epoch: 41,
            ..old(&l)
        };
        assert_eq!(
            check_migration(&rec, &c, &moved, &p),
            Err(GroupError("stale_parent"))
        );
        let newer = OldGroup {
            state_version: 8,
            ..old(&l)
        };
        assert_eq!(
            check_migration(&rec, &c, &newer, &p),
            Err(GroupError("stale_parent"))
        );
        let elsewhere = OldGroup {
            mls_group_id: &NEW_GID,
            ..old(&l)
        };
        assert_eq!(
            check_migration(&rec, &c, &elsewhere, &p),
            Err(GroupError("stale_parent"))
        );
    }

    #[test]
    fn downgrades_lateral_moves_and_unpinned_suites_are_refused() {
        let mut f = Fixture::new();
        let l = leaves(&[COORD, OTHER]);
        // PQ -> classical, signed by a valid coordinator: refused at every receiver (section 11).
        let down = f.sign(&Migration {
            from_profile: PQ,
            to_profile: 2,
            to_ciphersuite: 1,
            ..record(&[])
        });
        let b = f.bind(&down, 40, b"reinit");
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        let on_pq = OldGroup {
            profile: PQ,
            ..old(&l)
        };
        assert_eq!(
            check_migration(&down, &c, &on_pq, &policy(2, &[])),
            Err(GroupError("migration_target_not_admissible")),
            "below the floor"
        );
        assert_eq!(
            check_migration(&down, &c, &on_pq, &policy(0, &[])),
            Err(GroupError("migration_downgrade"))
        );
        // A record that misstates the current profile.
        let rec = f.sign(&record(&[]));
        let b = f.bind(&rec, 40, b"reinit");
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        assert_eq!(
            check_migration(&rec, &c, &on_pq, &policy(1, &[])),
            Err(GroupError("migration_from_mismatch"))
        );
        // A target an advisory forbids.
        assert_eq!(
            check_migration(&rec, &c, &old(&l), &policy(1, &[PQ])),
            Err(GroupError("migration_target_not_admissible"))
        );
        // A suite other than the pinned one.
        let wrong = f.sign(&Migration {
            to_ciphersuite: 0x0003,
            ..record(&[])
        });
        let b = f.bind(&wrong, 40, b"reinit");
        let c = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        assert_eq!(
            check_migration(&wrong, &c, &old(&l), &policy(1, &[])),
            Err(GroupError("suite_not_pinned"))
        );
    }

    #[test]
    fn set_aside_is_bounded_and_never_fits_a_group_under_the_limit() {
        let mut f = Fixture::new();
        let p = policy(1, &[]);
        // the committer may not set itself aside
        let rec = f.sign(&record(&[COORD]));
        let s = f.bind(&rec, 40, b"remove");
        let r = f.bind(&rec, 41, b"reinit");
        let both = |s, r| {
            [
                MigrationCommit {
                    binding: s,
                    commit: b"remove",
                },
                MigrationCommit {
                    binding: r,
                    commit: b"reinit",
                },
            ]
        };
        let l = leaves(&[COORD, LATE]);
        assert_eq!(
            check_migration(&rec, &both(&s, &r), &old(&l), &p),
            Err(GroupError("set_aside_committer"))
        );
        // only old leaves can be set aside
        let rec = f.sign(&record(&[OTHER]));
        let s = f.bind(&rec, 40, b"remove");
        let r = f.bind(&rec, 41, b"reinit");
        assert_eq!(
            check_migration(&rec, &both(&s, &r), &old(&l), &p),
            Err(GroupError("set_aside_not_leaf"))
        );
        // a committer that is not a leaf
        let rec = f.sign(&record(&[]));
        let b = f.bind(&rec, 40, b"reinit");
        let one = [MigrationCommit {
            binding: &b,
            commit: b"reinit",
        }];
        assert_eq!(
            check_migration(&rec, &one, &old(&leaves(&[LATE, OTHER])), &p),
            Err(GroupError("committer_not_leaf"))
        );
        // 4 leaves against a limit of 3: refused, and setting one aside does not help
        let four = leaves(&[COORD, LATE, OTHER, [10; 16]]);
        assert_eq!(
            check_migration(&rec, &one, &old(&four), &p),
            Err(GroupError("too_many_members"))
        );
        let rec = f.sign(&record(&[LATE]));
        let s = f.bind(&rec, 40, b"remove");
        let r = f.bind(&rec, 41, b"reinit");
        assert_eq!(
            check_migration(&rec, &both(&s, &r), &old(&four), &p),
            Err(GroupError("too_many_members"))
        );
    }

    #[test]
    fn a_migration_binding_leaves_the_state_alone_and_sorts_as_sequenced() {
        let mut f = Fixture::new();
        let rec = f.sign(&record(&[]));
        let mut p = BindingParams {
            conversation_id: CONV.to_vec(),
            binding_kind: KIND_MIGRATION,
            reducing: false,
            previous_state_hash: STATE,
            previous_state_version: 7,
            previous_mls_epoch: 40,
            resulting_mls_epoch: 41,
            intent_hash: Some(rec.hash),
            mls_commit_hash: mls_commit_hash(b"reinit"),
            resulting_state_hash: STATE,
            committer_device: COORD.to_vec(),
            readded_devices: vec![],
        };
        let body = binding_body(&p).unwrap();
        let b = super::super::Binding::decode(&body).unwrap();
        // sequenced, so a coordinator-sequenced kind 1 key and this one differ only after the committer
        assert!(!b.ordering_key(&body).1);
        p.resulting_state_hash = [5; 32];
        assert_eq!(binding_body(&p), Err(GroupError("migration_state_changed")));
        p.resulting_state_hash = STATE;
        p.reducing = true;
        assert_eq!(binding_body(&p), Err(GroupError("migration_reducing")));
        p.reducing = false;
        p.intent_hash = None;
        assert_eq!(binding_body(&p), Err(GroupError("intent_hash_missing")));
        p.intent_hash = Some(rec.hash);
        p.readded_devices = vec![LATE.to_vec()];
        assert_eq!(
            binding_body(&p),
            Err(GroupError("readded_outside_recovery"))
        );
    }

    #[test]
    fn the_reinit_proposal_must_name_the_record() {
        let m = record(&[]);
        let room = (0xF04Du16, vec![1, 2, 3]);
        let ext = GroupProfileExt {
            profile_id: PQ,
            migration_id: Some(m.migration_id),
        }
        .encode();
        let good = ReInitView {
            group_id: NEW_GID.to_vec(),
            ciphersuite: PQ_SUITE,
            extensions: vec![room.clone(), (EXT_GROUP_PROFILE, ext.clone())],
        };
        let old_ext = vec![room.clone()];
        assert_eq!(check_reinit_proposal(&m, &good, &old_ext), Ok(()));
        let v = |f: &dyn Fn(&mut ReInitView)| {
            let mut x = good.clone();
            f(&mut x);
            check_reinit_proposal(&m, &x, &old_ext)
        };
        assert_eq!(
            v(&|x| x.group_id = OLD_GID.to_vec()),
            Err(GroupError("reinit_mismatch"))
        );
        assert_eq!(
            v(&|x| x.ciphersuite = 1),
            Err(GroupError("reinit_mismatch"))
        );
        assert_eq!(
            v(&|x| x.extensions.truncate(1)),
            Err(GroupError("reinit_profile_mismatch"))
        );
        let other_id = GroupProfileExt {
            profile_id: PQ,
            migration_id: Some([1; 16]),
        }
        .encode();
        assert_eq!(
            v(&|x| x.extensions[1].1 = other_id.clone()),
            Err(GroupError("reinit_profile_mismatch"))
        );
        assert_eq!(
            v(&|x| x.extensions[0].1 = vec![9]),
            Err(GroupError("reinit_extensions_changed"))
        );
        assert_eq!(
            v(&|x| x.extensions.push((0xF0FF, vec![]))),
            Err(GroupError("reinit_extensions_changed"))
        );
        assert_eq!(
            v(&|x| x.extensions.push(room.clone())),
            Err(GroupError("reinit_mismatch"))
        );
    }
}
