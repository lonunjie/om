// SPDX-License-Identifier: MPL-2.0
//! The real MLS engine behind [`GroupCrypto`]: stock OpenMLS 0.10.0-rc.2 (ADR-0306) with the RustCrypto provider, unmodified.
//!
//! **DEPENDS ON ADR-0187, which is a proposed delegated draft and is not accepted.** This whole module, the
//! `groups-openmls` feature, the two plumbing shims under `third_party/openmls-wasm-shims/`, the `[patch.crates-io]`
//! block in the workspace manifest and the `groups-openmls` feature of `om-wasm` exist only because of it. To revert:
//! delete this file, its `mod` line in `groups.rs`, the feature and optional dependencies in the two manifests, the
//! patch block, the shim directory and the engine-specific test files. Nothing else in Core refers to this module.
//!
//! What it is, in OM terms:
//!
//! * One value is one MLS client = one DeviceIdentity. The credential is OpenMLS' `BasicCredential` whose identity
//!   is the DeviceID plus the device-signed attestation of the leaf's dedicated signature key (so `members` and
//!   `committer` are DeviceIDs, as the trait says). The leaf key is generated here and is not the device's key. The suite is the v1 suite
//!   `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`; there is no other and no choice (CRYPTOGRAPHY_AND_AGILITY).
//! * **Randomness and time (ADR-0187 decision 3).** The stock library cannot be handed a per-call generator, so
//!   [`CryptoEnv::rng`] and [`CryptoEnv::now_ms`] are *not consumed* by this engine. The library draws entropy from
//!   `getrandom`, which in a wasm build is routed to the host import `om_host.random_fill` (the same source and
//!   route as Core's own `OsRng`), and reads the clock through the `web-time` shim, routed to `om_host.now_ms`.
//!   No new generator and no new cryptography is written here. The module comment on [`super::mls`] says the same.
//! * **Storage (D-g10).** The library's in-memory store is copied out by [`GroupCrypto::snapshot`] into an OM-owned,
//!   versioned, length-prefixed record (not the library's own persistence format, not `serde_json`), wrapped by
//!   [`super::store::GroupCryptoRec`] with a hash and the engine tag. The record holds MLS private key material, as the
//!   fake's did not; it is part of `AppState`, so the host's encrypted-at-rest storage protects it like the device keys.
//!   The library spells byte strings out as lists of numbers, and each kept past epoch repeats most of the tree, so the
//!   snapshot packs those lists as raw bytes held once each (format 3, [`pack`]). Unpacking gives back the library's
//!   values byte for byte.
//! * **Pending Commit (ADR-0163).** `add_members`/`remove_members` leave the library's own pending-commit state
//!   (stored with the group), and the exact Commit and Welcome bytes are kept beside it so [`GroupCrypto::pending`]
//!   returns identical bytes after a restore. `merge_pending` and `discard_pending` close it.
//! * The Room's encrypted context (`context_ext`, which carries the ConversationID) is an MLS GroupContext extension
//!   of the private-use type [`OM_CONTEXT_EXT`]; every KeyPackage this engine makes declares support for it. The code
//!   point is an engineering placeholder: it needs a registry entry before any group ships (report, "What remains").

use super::migration::{
    CLASSICAL_GROUP_PROFILE, EXT_GROUP_PROFILE, GroupProfileExt, group_profile_of, registry_pins,
};
use super::mls::{
    CommitInfo, CryptoEnv, Decrypted, Endpoint, EpochInfo, GroupCrypto, GroupCryptoLoader,
    KeyPackage as OmKeyPackage, MlsError, MlsResult, PAST_EPOCHS_AT_JOIN, PAST_EPOCHS_MAX,
    PreparedCommit,
};
use crate::crypto::sha256;
use ::openmls::group::PastEpochDeletionPolicy;
use ::openmls::prelude::tls_codec::{Deserialize as TlsDe, Serialize as TlsSer};
use ::openmls::prelude::*;
use ::openmls_basic_credential::SignatureKeyPair;
use ::openmls_rust_crypto::OpenMlsRustCrypto;
use ::openmls_traits::OpenMlsProvider;
use std::collections::BTreeMap;

/// Stable engine tag stored beside the snapshot. It keeps its 0.9 name: the 0.10 engine restores 0.9 snapshots unchanged
/// (`tests/groups_openmls_snapshot_compat.rs`, ADR-0306 rule 1), so a device that updates keeps its groups.
pub const OPENMLS_TAG: &str = "openmls-0.9";
/// The cipher suite of the classical group profile 2. Every suite this engine runs signs with Ed25519, so one leaf
/// signature key serves groups on either profile.
const CS: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
/// The cipher suite of the hybrid post-quantum group profile 3, at the draft code point 0x0010 (ADR-0306 rules 2 and 3).
const CS_PQ_DRAFT: Ciphersuite = Ciphersuite::MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519;
/// Every suite a leaf of this engine lists, so it can join a group on any profile the engine runs.
const SUITES: &[Ciphersuite] = &[CS, CS_PQ_DRAFT];

/// The cipher suite of group profile `profile`: the one the registry pins, if this engine runs it.
fn suite_of(profile: u64) -> MlsResult<Ciphersuite> {
    let pinned = registry_pins(profile).ok_or(E("profile_unsupported"))?;
    SUITES
        .iter()
        .copied()
        .find(|cs| u64::from(u16::from(*cs)) == pinned.ciphersuite)
        .ok_or(E("profile_unsupported"))
}
/// Private-use MLS extension type carrying Core's encrypted Room context (ConversationID). Placeholder, see module docs.
pub const OM_CONTEXT_EXT: u16 = 0xF04D;
/// Snapshot format written by this build. Formats 1 and 2 still load; a build that predates 3 refuses it
/// (`snapshot_too_new`) and leaves it alone.
const FORMAT: u32 = 3;
const MAGIC: &[u8; 8] = b"OMMLSv01";

const E: fn(&'static str) -> MlsError = MlsError;

/// GroupContext extensions as `(type, content)`. OM puts only private-use (unknown-to-the-library) extensions in a
/// GroupContext, plus, after a settings Commit, the `required_capabilities` the library demands for them (see
/// [`settings_extensions`]), which is engine detail and is checked, not reported. Any other kind is refused.
fn ext_pairs(exts: &Extensions<GroupContext>) -> MlsResult<Vec<(u16, Vec<u8>)>> {
    let pairs: Vec<(u16, Vec<u8>)> = exts
        .iter()
        .filter(|e| !matches!(e, Extension::RequiredCapabilities(_)))
        .map(|e| match e {
            Extension::Unknown(t, UnknownExtension(b)) => Ok((*t, b.clone())),
            _ => Err(E("context_extension_invalid")),
        })
        .collect::<MlsResult<_>>()?;
    if let Some(rc) = exts.required_capabilities()
        && *rc != required_for(&pairs)
    {
        return Err(E("context_extension_invalid"));
    }
    Ok(pairs)
}

/// The `required_capabilities` a settings Commit carries: exactly OM's private-use extension types, no proposal or
/// credential types. OpenMLS accepts a GroupContextExtensions proposal only when every non-default extension in it is
/// required this way. Every KeyPackage and leaf this engine makes lists these types ([`caps`]), so nobody OM would admit
/// is shut out by it.
fn required_for(pairs: &[(u16, Vec<u8>)]) -> RequiredCapabilitiesExtension {
    let mut types: Vec<u16> = pairs.iter().map(|(t, _)| *t).collect();
    types.sort_unstable();
    let types: Vec<ExtensionType> = types.into_iter().map(ExtensionType::Unknown).collect();
    RequiredCapabilitiesExtension::new(&types, &[], &[])
}

/// The full GroupContext extensions of a settings Commit setting `pairs`.
fn settings_extensions(pairs: &[(u16, Vec<u8>)]) -> MlsResult<Extensions<GroupContext>> {
    let mut v: Vec<Extension> = pairs
        .iter()
        .map(|(t, c)| Extension::Unknown(*t, UnknownExtension(c.clone())))
        .collect();
    v.push(Extension::RequiredCapabilities(required_for(pairs)));
    Extensions::from_vec(v).map_err(|_| E("context_extension_invalid"))
}

/// The group profile a set of GroupContext extensions states (absent: the classical profile).
fn profile_in(exts: &[(u16, Vec<u8>)]) -> MlsResult<u64> {
    let stated = exts
        .iter()
        .find(|(t, _)| *t == EXT_GROUP_PROFILE)
        .map(|(_, c)| c.as_slice());
    group_profile_of(stated).map_err(|_| E("group_profile_invalid"))
}

/// The BasicCredential identity: one length byte, the DeviceID, then the device-signed attestation of the leaf key
/// (the rest). The attestation is empty only for an engine-level test client.
fn identity(device: &[u8], attestation: &[u8]) -> Vec<u8> {
    let mut v = vec![device.len() as u8];
    v.extend_from_slice(device);
    v.extend_from_slice(attestation);
    v
}

/// Split a credential's identity into (DeviceID, attestation); both empty if it is not in the form above.
fn split_identity(c: &Credential) -> (Vec<u8>, Vec<u8>) {
    let Ok(b) = BasicCredential::try_from(c.clone()) else {
        return (vec![], vec![]);
    };
    let id = b.identity();
    match id.split_first() {
        Some((n, rest)) if rest.len() >= *n as usize => {
            let (d, a) = rest.split_at(*n as usize);
            (d.to_vec(), a.to_vec())
        }
        _ => (vec![], vec![]),
    }
}

/// Pending Commit bytes kept beside the library's pending-commit state.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Held {
    commit: Vec<u8>,
    welcome: Option<Vec<u8>>,
    resulting_epoch: u64,
}

/// The OpenMLS-backed engine. See the module documentation.
pub struct OpenMlsGroupCrypto {
    device: Vec<u8>,
    provider: OpenMlsRustCrypto,
    signer: SignatureKeyPair,
    /// The device's signature over (DeviceID, leaf key), carried in the credential; empty until Core sets it.
    attestation: Vec<u8>,
    pending: BTreeMap<Vec<u8>, Held>,
}

fn caps() -> Capabilities {
    Capabilities::new(
        None,
        Some(SUITES),
        Some(&[
            ExtensionType::Unknown(OM_CONTEXT_EXT),
            ExtensionType::Unknown(EXT_GROUP_PROFILE),
        ]),
        None,
        // OpenMLS 0.10 checks that a leaf lists its own credential type (RFC 9420 section 7.2).
        Some(&[CredentialType::Basic]),
    )
}

impl OpenMlsGroupCrypto {
    /// A new client for `device_id` with a fresh signature key dedicated to MLS (entropy from the host, see the
    /// module docs). The device's own signing key never enters the engine: Core has the device sign this leaf key and
    /// stores the result with [`GroupCrypto::set_attestation`].
    pub fn new(device_id: &[u8]) -> MlsResult<Self> {
        let provider = OpenMlsRustCrypto::default();
        let signer =
            SignatureKeyPair::new(CS.signature_algorithm()).map_err(|_| E("keygen_failed"))?;
        signer
            .store(provider.storage())
            .map_err(|_| E("keygen_failed"))?;
        Ok(OpenMlsGroupCrypto {
            device: device_id.to_vec(),
            provider,
            signer,
            attestation: vec![],
            pending: BTreeMap::new(),
        })
    }

    fn cred(&self) -> CredentialWithKey {
        CredentialWithKey {
            credential: BasicCredential::new(identity(&self.device, &self.attestation)).into(),
            signature_key: self.signer.to_public_vec().into(),
        }
    }

    fn load(&self, gid: &[u8]) -> MlsResult<MlsGroup> {
        MlsGroup::load(self.provider.storage(), &GroupId::from_slice(gid))
            .map_err(|_| E("storage_failed"))?
            .ok_or(E("unknown_group"))
    }

    fn create_config(ctx_ext: &[u8], profile: u64) -> MlsResult<MlsGroupCreateConfig> {
        let mut exts = vec![Extension::Unknown(
            OM_CONTEXT_EXT,
            UnknownExtension(ctx_ext.to_vec()),
        )];
        // A classical group states nothing, as every group made before profile 3 (ADR-0286 section 9).
        if profile != CLASSICAL_GROUP_PROFILE {
            let p = GroupProfileExt {
                profile_id: profile,
                migration_id: None,
            };
            exts.push(Extension::Unknown(
                EXT_GROUP_PROFILE,
                UnknownExtension(p.encode()),
            ));
        }
        let exts = Extensions::from_vec(exts).map_err(|_| E("context_extension_invalid"))?;
        Ok(MlsGroupCreateConfig::builder()
            .ciphersuite(suite_of(profile)?)
            .use_ratchet_tree_extension(true)
            .max_past_epochs(PAST_EPOCHS_AT_JOIN)
            .capabilities(caps())
            .with_group_context_extensions(exts)
            .build())
    }

    fn parse_kp(&self, bytes: &[u8]) -> MlsResult<KeyPackage> {
        let kp =
            KeyPackageIn::tls_deserialize_exact(bytes).map_err(|_| E("key_package_invalid"))?;
        kp.validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(|e| match e {
                KeyPackageVerifyError::LifetimeError(_) => E("key_package_expired"),
                _ => E("key_package_invalid"),
            })
    }

    /// The DeviceID a credential names (empty when the credential is not one of ours).
    fn ident(c: &Credential) -> Vec<u8> {
        split_identity(c).0
    }

    /// The leaf as Core reads it: the DeviceID and attestation of the credential, and the leaf's signature key.
    fn endpoint(c: &Credential, key: &[u8]) -> Endpoint {
        let (device, attestation) = split_identity(c);
        Endpoint {
            device,
            signature_key: key.to_vec(),
            attestation,
        }
    }

    fn prepared(
        &self,
        gid: &[u8],
        commit: &MlsMessageOut,
        welcome: Option<&MlsMessageOut>,
        g: &MlsGroup,
    ) -> MlsResult<PreparedCommit> {
        let ser = |m: &MlsMessageOut| {
            m.tls_serialize_detached()
                .map_err(|_| E("serialize_failed"))
        };
        let p = PreparedCommit {
            commit: ser(commit)?,
            welcome: welcome.map(ser).transpose()?,
            resulting_epoch: g.epoch().as_u64() + 1,
        };
        let _ = gid;
        Ok(p)
    }

    fn hold(&mut self, gid: &[u8], p: &PreparedCommit) {
        self.pending.insert(
            gid.to_vec(),
            Held {
                commit: p.commit.clone(),
                welcome: p.welcome.clone(),
                resulting_epoch: p.resulting_epoch,
            },
        );
    }

    /// An ordinary Commit never changes the group's settings (its GroupContext extensions, which carry the profile, or
    /// a ReInit to another suite): moving a group to other settings is migration (ADR-0286). The one settings change OM
    /// sends, the in-place limit-only move (ADR-0328), goes only through `process_settings_commit`, which Core calls
    /// with the exact extensions a checked migration record allows. Refusing these here keeps a group from being moved
    /// to a weaker suite or profile by any member (ADR-0306).
    fn changes_settings(sc: &StagedCommit) -> bool {
        sc.queued_proposals().any(|q| {
            matches!(
                q.proposal(),
                Proposal::GroupContextExtensions(_) | Proposal::ReInit(_)
            )
        })
    }

    /// Why a received Commit is outside what OM ever sends, if it is. OM adds a leaf only by an Add that the
    /// Commit's intent names, and removes one only by a Remove. An external commit (a `NewMemberCommit` with
    /// `ExternalInit`) brings its sender's leaf in through the update path with no Add, so it would read as adding
    /// nothing under any intent and leave a leaf the roster does not list; any other proposal type (pre-shared keys,
    /// self-removal, custom or application-data proposals) is never sent by OM and is refused too. Settings changes
    /// keep their own refusal ([`Self::changes_settings`]).
    fn refused_shape(sender: &Sender, sc: &StagedCommit) -> Option<&'static str> {
        if matches!(sender, Sender::NewMemberCommit)
            || sc
                .queued_proposals()
                .any(|q| matches!(q.proposal(), Proposal::ExternalInit(_)))
        {
            return Some("external_commit_refused");
        }
        if Self::changes_settings(sc) {
            return Some("settings_change_refused");
        }
        if sc
            .queued_proposals()
            .any(|q| !matches!(q.proposal(), Proposal::Add(_) | Proposal::Remove(_)))
        {
            return Some("proposal_refused");
        }
        None
    }

    /// Parse a received handshake or application message, check it is for `g`'s current epoch.
    fn wire_message(bytes: &[u8]) -> MlsResult<ProtocolMessage> {
        let m = MlsMessageIn::tls_deserialize_exact(bytes).map_err(|_| E("message_invalid"))?;
        m.try_into_protocol_message()
            .map_err(|_| E("message_invalid"))
    }

    fn protocol_message(g: &MlsGroup, bytes: &[u8]) -> MlsResult<ProtocolMessage> {
        let pm = Self::wire_message(bytes)?;
        if pm.epoch() != g.epoch() {
            return Err(E("wrong_epoch"));
        }
        Ok(pm)
    }

    /// A throwaway provider holding a copy of this client's store, so a Commit can be read without applying it.
    fn scratch(&self) -> OpenMlsRustCrypto {
        let p = OpenMlsRustCrypto::default();
        let src = self.provider.storage().values.read().expect("store lock");
        *p.storage().values.write().expect("store lock") = src.clone();
        p
    }
}

impl GroupCrypto for OpenMlsGroupCrypto {
    fn engine_tag(&self) -> &'static str {
        OPENMLS_TAG
    }

    fn device_id(&self) -> &[u8] {
        &self.device
    }

    fn signature_key(&self) -> Vec<u8> {
        self.signer.to_public_vec()
    }

    fn set_attestation(&mut self, attestation: Vec<u8>) -> MlsResult<()> {
        if self.device.len() > 255 || attestation.len() > 8192 {
            return Err(E("attestation_invalid"));
        }
        self.attestation = attestation;
        Ok(())
    }

    fn attestation(&self) -> Vec<u8> {
        self.attestation.clone()
    }

    fn key_package_endpoint(&self, key_package: &[u8]) -> MlsResult<Endpoint> {
        let kp = self.parse_kp(key_package)?;
        Ok(Self::endpoint(
            kp.leaf_node().credential(),
            kp.leaf_node().signature_key().as_slice(),
        ))
    }

    fn welcome_endpoints(&self, welcome: &[u8]) -> MlsResult<Vec<Endpoint>> {
        let m = MlsMessageIn::tls_deserialize_exact(welcome).map_err(|_| E("welcome_invalid"))?;
        let MlsMessageBodyIn::Welcome(w) = m.extract() else {
            return Err(E("welcome_invalid"));
        };
        let cfg = MlsGroupJoinConfig::builder()
            .use_ratchet_tree_extension(true)
            .max_past_epochs(PAST_EPOCHS_AT_JOIN)
            .build();
        // On a scratch copy of the store, so no KeyPackage of ours is consumed by reading.
        let scratch = self.scratch();
        let staged =
            StagedWelcome::new_from_welcome(&scratch, &cfg, w, None).map_err(|e| match e {
                WelcomeError::NoMatchingKeyPackage => E("no_matching_key_package"),
                _ => E("welcome_rejected"),
            })?;
        Ok(staged
            .members()
            .map(|m| Self::endpoint(&m.credential, &m.signature_key))
            .collect())
    }

    fn key_package_for(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        profile: u64,
    ) -> MlsResult<OmKeyPackage> {
        let bundle = KeyPackage::builder()
            .leaf_node_capabilities(caps())
            .build(
                suite_of(profile)?,
                &self.provider,
                &self.signer,
                self.cred(),
            )
            .map_err(|_| E("key_package_failed"))?;
        let bytes = bundle
            .key_package()
            .tls_serialize_detached()
            .map_err(|_| E("serialize_failed"))?;
        let reference = sha256(&[&bytes]);
        Ok(OmKeyPackage { bytes, reference })
    }

    fn create_group_for(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        context_ext: &[u8],
        profile: u64,
    ) -> MlsResult<()> {
        if MlsGroup::load(self.provider.storage(), &GroupId::from_slice(group_id))
            .map_err(|_| E("storage_failed"))?
            .is_some()
        {
            return Err(E("group_exists"));
        }
        let cfg = Self::create_config(context_ext, profile)?;
        MlsGroup::new_with_group_id(
            &self.provider,
            &self.signer,
            &cfg,
            GroupId::from_slice(group_id),
            self.cred(),
        )
        .map_err(|_| E("create_failed"))?;
        Ok(())
    }

    fn add_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        key_packages: &[Vec<u8>],
    ) -> MlsResult<PreparedCommit> {
        let mut g = self.load(group_id)?;
        if self.pending.contains_key(group_id) || g.pending_commit().is_some() {
            return Err(E("commit_pending"));
        }
        let kps = key_packages
            .iter()
            .map(|b| self.parse_kp(b))
            .collect::<MlsResult<Vec<_>>>()?;
        let (commit, welcome, _gi) = g
            .add_members(&self.provider, &self.signer, &kps)
            .map_err(|_| E("add_failed"))?;
        let p = self.prepared(group_id, &commit, Some(&welcome), &g)?;
        self.hold(group_id, &p);
        Ok(p)
    }

    fn remove_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        devices: &[Vec<u8>],
    ) -> MlsResult<PreparedCommit> {
        let mut g = self.load(group_id)?;
        if self.pending.contains_key(group_id) || g.pending_commit().is_some() {
            return Err(E("commit_pending"));
        }
        let own = g.own_leaf_index();
        let mut leaves = Vec::new();
        for d in devices {
            let idx = g
                .members()
                .find(|m| Self::ident(&m.credential) == *d)
                .map(|m| m.index)
                .ok_or(E("not_a_member"))?;
            if idx == own {
                return Err(E("cannot_remove_self"));
            }
            leaves.push(idx);
        }
        let (commit, welcome, _gi) = g
            .remove_members(&self.provider, &self.signer, &leaves)
            .map_err(|_| E("remove_failed"))?;
        let p = self.prepared(group_id, &commit, welcome.as_ref(), &g)?;
        self.hold(group_id, &p);
        Ok(p)
    }

    fn update_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
    ) -> MlsResult<PreparedCommit> {
        let mut g = self.load(group_id)?;
        if self.pending.contains_key(group_id) || g.pending_commit().is_some() {
            return Err(E("commit_pending"));
        }
        let bundle = g
            .self_update(&self.provider, &self.signer, LeafNodeParameters::default())
            .map_err(|_| E("update_failed"))?;
        let commit = bundle.into_commit();
        let p = self.prepared(group_id, &commit, None, &g)?;
        self.hold(group_id, &p);
        Ok(p)
    }

    fn readd_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        device: &[u8],
        key_package: &[u8],
    ) -> MlsResult<PreparedCommit> {
        let mut g = self.load(group_id)?;
        if self.pending.contains_key(group_id) || g.pending_commit().is_some() {
            return Err(E("commit_pending"));
        }
        let kp = self.parse_kp(key_package)?;
        if Self::ident(kp.leaf_node().credential()) != device {
            return Err(E("key_package_for_another_device"));
        }
        let leaf = g
            .members()
            .find(|m| Self::ident(&m.credential) == device)
            .map(|m| m.index)
            .ok_or(E("not_a_member"))?;
        if leaf == g.own_leaf_index() {
            return Err(E("cannot_remove_self"));
        }
        let out = g
            .swap_members(&self.provider, &self.signer, &[leaf], &[kp])
            .map_err(|_| E("readd_failed"))?;
        let p = self.prepared(group_id, &out.commit, Some(&out.welcome), &g)?;
        self.hold(group_id, &p);
        Ok(p)
    }

    fn forget_group(&mut self, group_id: &[u8]) -> MlsResult<()> {
        self.pending.remove(group_id);
        let g = MlsGroup::load(self.provider.storage(), &GroupId::from_slice(group_id))
            .map_err(|_| E("storage_failed"))?;
        if let Some(mut g) = g {
            g.delete(self.provider.storage())
                .map_err(|_| E("storage_failed"))?;
        }
        Ok(())
    }

    fn group_extensions(&self, group_id: &[u8]) -> MlsResult<Vec<(u16, Vec<u8>)>> {
        ext_pairs(self.load(group_id)?.extensions())
    }

    fn settings_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        extensions: &[(u16, Vec<u8>)],
    ) -> MlsResult<PreparedCommit> {
        let mut g = self.load(group_id)?;
        if self.pending.contains_key(group_id) || g.pending_commit().is_some() {
            return Err(E("commit_pending"));
        }
        // The new profile must run on this group's suite: an in-place move never changes the suite.
        let profile = profile_in(extensions)?;
        if suite_of(profile).ok() != Some(g.ciphersuite()) {
            return Err(E("profile_suite_mismatch"));
        }
        let exts = settings_extensions(extensions)?;
        let (commit, welcome, _) = g
            .update_group_context_extensions(&self.provider, exts, &self.signer)
            .map_err(|_| E("settings_commit_failed"))?;
        if welcome.is_some() {
            g.clear_pending_commit(self.provider.storage())
                .map_err(|_| E("storage_failed"))?;
            return Err(E("settings_commit_failed"));
        }
        let p = self.prepared(group_id, &commit, None, &g)?;
        self.hold(group_id, &p);
        Ok(p)
    }

    fn process_settings_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        commit: &[u8],
        committer: &[u8],
        expected: &[(u16, Vec<u8>)],
    ) -> MlsResult<EpochInfo> {
        let mut g = self.load(group_id)?;
        if self.pending.contains_key(group_id) || g.pending_commit().is_some() {
            return Err(E("commit_pending"));
        }
        let profile = profile_in(expected)?;
        if suite_of(profile).ok() != Some(g.ciphersuite()) {
            return Err(E("profile_suite_mismatch"));
        }
        let pm = Self::protocol_message(&g, commit)?;
        let processed = g
            .process_message(&self.provider, pm)
            .map_err(|_| E("commit_rejected"))?;
        if Self::ident(processed.credential()) != committer {
            return Err(E("committer_mismatch"));
        }
        let external = matches!(processed.sender(), Sender::NewMemberCommit);
        let ProcessedMessageContent::StagedCommitMessage(sc) = processed.into_content() else {
            return Err(E("not_a_commit"));
        };
        // Exactly one proposal, a GroupContextExtensions one, setting exactly the expected extensions.
        let proposed = {
            let mut proposals = sc.queued_proposals();
            match (proposals.next().map(|q| q.proposal()), proposals.next()) {
                (Some(Proposal::GroupContextExtensions(p)), None)
                    if !external && p.extensions().required_capabilities().is_some() =>
                {
                    ext_pairs(p.extensions()).map_err(|_| E("settings_change_refused"))?
                }
                _ => return Err(E("settings_change_refused")),
            }
        };
        let sorted = |x: &[(u16, Vec<u8>)]| {
            let mut v = x.to_vec();
            v.sort();
            v
        };
        if sorted(&proposed) != sorted(expected) {
            return Err(E("settings_change_refused"));
        }
        g.merge_staged_commit(&self.provider, *sc)
            .map_err(|_| E("merge_failed"))?;
        Ok(EpochInfo {
            epoch: g.epoch().as_u64(),
            still_member: g.is_active(),
        })
    }

    fn pending(&self, group_id: &[u8]) -> MlsResult<Option<PreparedCommit>> {
        self.load(group_id)?;
        Ok(self.pending.get(group_id).map(|h| PreparedCommit {
            commit: h.commit.clone(),
            welcome: h.welcome.clone(),
            resulting_epoch: h.resulting_epoch,
        }))
    }

    fn merge_pending(&mut self, group_id: &[u8]) -> MlsResult<EpochInfo> {
        let mut g = self.load(group_id)?;
        if !self.pending.contains_key(group_id) {
            return Err(E("no_pending_commit"));
        }
        g.merge_pending_commit(&self.provider)
            .map_err(|_| E("merge_failed"))?;
        self.pending.remove(group_id);
        Ok(EpochInfo {
            epoch: g.epoch().as_u64(),
            still_member: g.is_active(),
        })
    }

    fn discard_pending(&mut self, group_id: &[u8]) -> MlsResult<()> {
        let mut g = self.load(group_id)?;
        g.clear_pending_commit(self.provider.storage())
            .map_err(|_| E("storage_failed"))?;
        self.pending.remove(group_id);
        Ok(())
    }

    fn inspect_commit(&self, group_id: &[u8], commit: &[u8]) -> MlsResult<CommitInfo> {
        // Our own pending Commit cannot be opened by its author (MLS forbids it); Core already knows what it made.
        if let Some(h) = self.pending.get(group_id).filter(|h| h.commit == commit) {
            let epoch = self.load(group_id)?.epoch().as_u64();
            return Ok(CommitInfo {
                from_epoch: epoch,
                resulting_epoch: h.resulting_epoch,
                committer: self.device.clone(),
                added: vec![],
                removed: vec![],
                committer_leaf: None,
            });
        }
        let scratch = self.scratch();
        let mut g = MlsGroup::load(scratch.storage(), &GroupId::from_slice(group_id))
            .map_err(|_| E("storage_failed"))?
            .ok_or(E("unknown_group"))?;
        let from_epoch = g.epoch().as_u64();
        // A competing candidate of ours does not stop us reading someone else's Commit (on the scratch copy only).
        g.clear_pending_commit(scratch.storage())
            .map_err(|_| E("storage_failed"))?;
        let pm = Self::protocol_message(&g, commit)
            // a Commit for another epoch is reported as such; anything unreadable is "not a commit"
            .map_err(|e| {
                if e.0 == "wrong_epoch" {
                    e
                } else {
                    E("not_a_commit")
                }
            })?;
        let processed = g
            .process_message(&scratch, pm)
            .map_err(|_| E("not_a_commit"))?;
        let committer = Self::ident(processed.credential());
        let sender = processed.sender().clone();
        match processed.into_content() {
            ProcessedMessageContent::StagedCommitMessage(sc)
                if let Some(why) = Self::refused_shape(&sender, &sc) =>
            {
                Err(E(why))
            }
            ProcessedMessageContent::StagedCommitMessage(sc) => Ok(CommitInfo {
                from_epoch,
                resulting_epoch: from_epoch + 1,
                committer,
                added: sc
                    .add_proposals()
                    .map(|a| {
                        let leaf = a.add_proposal().key_package().leaf_node();
                        Self::endpoint(leaf.credential(), leaf.signature_key().as_slice())
                    })
                    .collect(),
                removed: sc
                    .remove_proposals()
                    .map(|r| {
                        let index = r.remove_proposal().removed();
                        g.members()
                            .find(|m| m.index == index)
                            .map(|m| Self::ident(&m.credential))
                            .ok_or(E("remove_target_unknown"))
                    })
                    .collect::<MlsResult<_>>()?,
                committer_leaf: sc
                    .update_path_leaf_node()
                    .map(|leaf| Self::endpoint(leaf.credential(), leaf.signature_key().as_slice())),
            }),
            _ => Err(E("not_a_commit")),
        }
    }

    fn process_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        commit: &[u8],
    ) -> MlsResult<EpochInfo> {
        let mut g = self.load(group_id)?;
        if self.pending.contains_key(group_id) || g.pending_commit().is_some() {
            return Err(E("commit_pending"));
        }
        let pm = Self::protocol_message(&g, commit)?;
        let processed = g
            .process_message(&self.provider, pm)
            .map_err(|_| E("commit_rejected"))?;
        let sender = processed.sender().clone();
        match processed.into_content() {
            ProcessedMessageContent::StagedCommitMessage(sc) => {
                if let Some(why) = Self::refused_shape(&sender, &sc) {
                    return Err(E(why));
                }
                g.merge_staged_commit(&self.provider, *sc)
                    .map_err(|_| E("merge_failed"))?;
                let info = EpochInfo {
                    epoch: g.epoch().as_u64(),
                    still_member: g.is_active(),
                };
                if !info.still_member {
                    // Out of the group: drop its state (the epoch secrets too), so a later ordinary re-invitation of this device
                    // can join under the same group id instead of meeting an inactive copy.
                    g.delete(self.provider.storage())
                        .map_err(|_| E("storage_failed"))?;
                }
                Ok(info)
            }
            _ => Err(E("not_a_commit")),
        }
    }

    fn process_welcome(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        welcome: &[u8],
    ) -> MlsResult<(Vec<u8>, EpochInfo)> {
        let m = MlsMessageIn::tls_deserialize_exact(welcome).map_err(|_| E("welcome_invalid"))?;
        let MlsMessageBodyIn::Welcome(w) = m.extract() else {
            return Err(E("welcome_invalid"));
        };
        let cfg = MlsGroupJoinConfig::builder()
            .use_ratchet_tree_extension(true)
            .max_past_epochs(PAST_EPOCHS_AT_JOIN)
            .build();
        let staged = StagedWelcome::new_from_welcome(&self.provider, &cfg, w, None).map_err(
            |e| match e {
                WelcomeError::NoMatchingKeyPackage => E("no_matching_key_package"),
                _ => E("welcome_rejected"),
            },
        )?;
        let g = staged
            .into_group(&self.provider)
            .map_err(|_| E("welcome_rejected"))?;
        Ok((
            g.group_id().as_slice().to_vec(),
            EpochInfo {
                epoch: g.epoch().as_u64(),
                still_member: g.is_active(),
            },
        ))
    }

    fn encrypt_application(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        plaintext: &[u8],
    ) -> MlsResult<Vec<u8>> {
        let mut g = self.load(group_id)?;
        if self.pending.contains_key(group_id) || g.pending_commit().is_some() {
            return Err(E("commit_pending"));
        }
        if !g.is_active() {
            return Err(E("unknown_group"));
        }
        let m = g
            .create_message(&self.provider, &self.signer, plaintext)
            .map_err(|_| E("encrypt_failed"))?;
        m.tls_serialize_detached()
            .map_err(|_| E("serialize_failed"))
    }

    fn keep_past_epochs(&mut self, group_id: &[u8], window: u64) -> MlsResult<()> {
        // A group this device has just left has nothing stored any more.
        let Ok(mut g) = self.load(group_id) else {
            return Ok(());
        };
        let policy = PastEpochDeletionPolicy::MaxEpochs(window.min(PAST_EPOCHS_MAX) as usize);
        g.set_past_epoch_deletion_policy(&self.provider, policy)
            .map_err(|_| E("storage_failed"))
    }

    fn decrypt_application(&mut self, group_id: &[u8], ciphertext: &[u8]) -> MlsResult<Decrypted> {
        let mut g = self.load(group_id)?;
        if !g.is_active() {
            return Err(E("unknown_group"));
        }
        let pm = Self::wire_message(ciphertext)?;
        let (sent, now) = (pm.epoch(), g.epoch());
        // Only an application message may come from an epoch this group has left.
        if sent > now || (sent < now && pm.is_handshake_message()) {
            return Err(E("wrong_epoch"));
        }
        let processed = g.process_message(&self.provider, pm).map_err(|_| {
            E(if sent < now {
                "wrong_epoch"
            } else {
                "decrypt_failed"
            })
        })?;
        let epoch = sent.as_u64();
        let sender = Self::ident(processed.credential());
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(a) => Ok(Decrypted {
                plaintext: a.into_bytes(),
                sender,
                epoch,
            }),
            _ => Err(E("not_application")),
        }
    }

    fn epoch(&self, group_id: &[u8]) -> MlsResult<u64> {
        Ok(self.load(group_id)?.epoch().as_u64())
    }

    fn group_profile(&self, group_id: &[u8]) -> MlsResult<u64> {
        let g = self.load(group_id)?;
        let stated = g.extensions().iter().find_map(|e| match e {
            Extension::Unknown(t, UnknownExtension(b)) if *t == EXT_GROUP_PROFILE => {
                Some(b.as_slice())
            }
            _ => None,
        });
        let profile = group_profile_of(stated).map_err(|_| E("group_profile_invalid"))?;
        if suite_of(profile).ok() != Some(g.ciphersuite()) {
            return Err(E("profile_suite_mismatch"));
        }
        Ok(profile)
    }

    fn export_secret(
        &self,
        group_id: &[u8],
        label: &str,
        context: &[u8],
        len: usize,
    ) -> MlsResult<Vec<u8>> {
        let g = self.load(group_id)?;
        g.export_secret(self.provider.crypto(), label, context, len)
            .map(|secret| secret.as_ref().to_vec())
            .map_err(|_| E("export_failed"))
    }

    fn members(&self, group_id: &[u8]) -> MlsResult<Vec<Vec<u8>>> {
        let g = self.load(group_id)?;
        let mut v: Vec<Vec<u8>> = g.members().map(|m| Self::ident(&m.credential)).collect();
        v.sort();
        Ok(v)
    }

    fn snapshot(&self) -> Vec<u8> {
        let mut w = Vec::new();
        w.extend_from_slice(MAGIC);
        put_u32(&mut w, FORMAT);
        put_bytes(&mut w, &self.device);
        put_bytes(&mut w, &self.signer.to_public_vec());
        put_bytes(&mut w, &self.attestation);
        // the library store, copied key by key in sorted order so equal states give equal bytes
        let sorted: BTreeMap<Vec<u8>, Vec<u8>> = self
            .provider
            .storage()
            .values
            .read()
            .expect("store lock")
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let mut table = pack::Table::default();
        let packed: Vec<Option<Vec<u8>>> = sorted.values().map(|v| table.pack(v)).collect();
        let entries = table.into_entries();
        put_u32(&mut w, entries.len() as u32);
        for e in &entries {
            put_bytes(&mut w, e);
        }
        put_u32(&mut w, sorted.len() as u32);
        for ((k, v), packed) in sorted.iter().zip(&packed) {
            put_bytes(&mut w, k);
            w.push(u8::from(packed.is_some()));
            put_bytes(&mut w, packed.as_deref().unwrap_or(v));
        }
        put_u32(&mut w, self.pending.len() as u32);
        for (gid, h) in &self.pending {
            put_bytes(&mut w, gid);
            put_bytes(&mut w, &h.commit);
            match &h.welcome {
                Some(x) => {
                    w.push(1);
                    put_bytes(&mut w, x);
                }
                None => w.push(0),
            }
            w.extend_from_slice(&h.resulting_epoch.to_be_bytes());
        }
        w
    }

    fn restore_snapshot(&mut self, snapshot: &[u8]) -> MlsResult<()> {
        *self = OpenMlsLoader::restore(snapshot)?;
        Ok(())
    }
}

fn put_u32(w: &mut Vec<u8>, n: u32) {
    w.extend_from_slice(&n.to_be_bytes());
}
fn put_bytes(w: &mut Vec<u8>, b: &[u8]) {
    put_u32(w, b.len() as u32);
    w.extend_from_slice(b);
}

/// Test builds only: the library's own store and the leaf's public signature key, for a test that acts as a modified
/// client holding the same secrets.
#[cfg(feature = "insecure-test-rng")]
impl OpenMlsGroupCrypto {
    pub fn library_store_for_test(&self) -> (BTreeMap<Vec<u8>, Vec<u8>>, Vec<u8>) {
        let store = self
            .provider
            .storage()
            .values
            .read()
            .expect("store lock")
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        (store, self.signer.to_public_vec())
    }
}

struct Rd<'a>(&'a [u8]);
impl<'a> Rd<'a> {
    fn take(&mut self, n: usize) -> MlsResult<&'a [u8]> {
        if self.0.len() < n {
            return Err(E("snapshot_corrupt"));
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn u32(&mut self) -> MlsResult<u32> {
        Ok(u32::from_be_bytes(
            self.take(4)?.try_into().expect("4 bytes"),
        ))
    }
    fn bytes(&mut self) -> MlsResult<Vec<u8>> {
        let n = self.u32()? as usize;
        Ok(self.take(n)?.to_vec())
    }
}

/// The reversible packing of a library value: each list of numbers 0 to 255 written as `[1,2,3]` becomes a marker and an
/// index into a table of byte strings held once. It works on the text, not on the meaning of the JSON, so anything it
/// does not match stays as it is and unpacking gives back the same bytes.
mod pack {
    use super::{E, MlsResult};
    use std::collections::BTreeMap;

    /// Shorter lists are left as text: a reference would save next to nothing.
    const MIN_LEN: usize = 8;
    /// Marks a table reference in a packed value. A value that already holds this byte is not packed.
    const MARK: u8 = 0;

    #[derive(Default)]
    pub(super) struct Table(BTreeMap<Vec<u8>, u32>);

    impl Table {
        /// The packed form of `value`, or `None` when it has to be stored as it is.
        pub(super) fn pack(&mut self, value: &[u8]) -> Option<Vec<u8>> {
            if value.contains(&MARK) {
                return None;
            }
            let mut out = Vec::new();
            let mut i = 0;
            while i < value.len() {
                match list_at(&value[i..]) {
                    Some((bytes, used)) if bytes.len() >= MIN_LEN => {
                        let next = self.0.len() as u32;
                        let index = *self.0.entry(bytes).or_insert(next);
                        out.push(MARK);
                        out.extend_from_slice(&index.to_be_bytes());
                        i += used;
                    }
                    _ => {
                        out.push(value[i]);
                        i += 1;
                    }
                }
            }
            Some(out)
        }

        /// The byte strings in the order of their indexes.
        pub(super) fn into_entries(self) -> Vec<Vec<u8>> {
            let mut v: Vec<(Vec<u8>, u32)> = self.0.into_iter().collect();
            v.sort_unstable_by_key(|(_, i)| *i);
            v.into_iter().map(|(b, _)| b).collect()
        }
    }

    /// The list at the start of `s`, only in the one spelling [`unpack`] writes back (no spaces, no leading zeros,
    /// nothing over 255): its bytes and how much of `s` it takes.
    fn list_at(s: &[u8]) -> Option<(Vec<u8>, usize)> {
        if s.first() != Some(&b'[') {
            return None;
        }
        let mut bytes = Vec::new();
        let mut i = 1;
        loop {
            let start = i;
            let mut n: u32 = 0;
            while i - start < 3 && s.get(i).is_some_and(u8::is_ascii_digit) {
                n = n * 10 + u32::from(s[i] - b'0');
                i += 1;
            }
            if i == start || (i - start > 1 && s[start] == b'0') {
                return None;
            }
            bytes.push(u8::try_from(n).ok()?);
            match s.get(i) {
                Some(b',') => i += 1,
                Some(b']') => return Some((bytes, i + 1)),
                _ => return None,
            }
        }
    }

    pub(super) fn unpack(packed: &[u8], table: &[Vec<u8>]) -> MlsResult<Vec<u8>> {
        let mut out = Vec::new();
        let mut rest = packed;
        while let Some(at) = rest.iter().position(|b| *b == MARK) {
            out.extend_from_slice(&rest[..at]);
            let index = rest.get(at + 1..at + 5).ok_or(E("snapshot_corrupt"))?;
            let index = u32::from_be_bytes(index.try_into().expect("4 bytes")) as usize;
            let bytes = table.get(index).ok_or(E("snapshot_corrupt"))?;
            out.push(b'[');
            for (n, b) in bytes.iter().enumerate() {
                if n > 0 {
                    out.push(b',');
                }
                if *b >= 100 {
                    out.push(b'0' + b / 100);
                }
                if *b >= 10 {
                    out.push(b'0' + b / 10 % 10);
                }
                out.push(b'0' + b % 10);
            }
            out.push(b']');
            rest = &rest[at + 5..];
        }
        out.extend_from_slice(rest);
        Ok(out)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn back(values: &[&[u8]]) -> (usize, usize) {
            let mut table = Table::default();
            let packed: Vec<_> = values.iter().map(|v| table.pack(v)).collect();
            let entries = table.into_entries();
            let mut held = 0;
            for (v, p) in values.iter().zip(&packed) {
                match p {
                    Some(p) => {
                        assert_eq!(unpack(p, &entries).unwrap(), *v);
                        held += p.len();
                    }
                    None => held += v.len(),
                }
            }
            (held, entries.len())
        }

        #[test]
        fn every_value_comes_back_byte_for_byte() {
            let all: Vec<u8> = serde_json::to_vec(&(0..=255u8).collect::<Vec<u8>>()).unwrap();
            back(&[&all]);
            back(&[
                b"",
                b"[",
                b"[]",
                b"[1,2,3]",
                b"[1,2,3,4,5,6,7,8",
                b"[1,2,3,4,5,6,7,8,]",
                b"[01,2,3,4,5,6,7,8]",
                b"[00,2,3,4,5,6,7,8]",
                b"[256,2,3,4,5,6,7,8]",
                b"[1000,2,3,4,5,6,7,8]",
                b"[-1,2,3,4,5,6,7,8]",
                b"[1, 2,3,4,5,6,7,8]",
                b"[1.5,2,3,4,5,6,7,8]",
                b"[[0,0,0,0,0,0,0,0],[255,255,255,255,255,255,255,255]]",
                b"[9,[1,2,3,4,5,6,7,8]]",
                b"a\0[1,2,3,4,5,6,7,8]",
            ]);
        }

        #[test]
        fn a_list_that_repeats_is_held_once() {
            let list = serde_json::to_vec(&vec![200u8; 1000]).unwrap();
            let two = [br#"{"a":"#.as_slice(), &list, br#","b":"#, &list, b"}"].concat();
            let (held, entries) = back(&[&two, &two]);
            assert_eq!(entries, 1);
            assert!(held < 60, "{held}");
        }

        #[test]
        fn a_reference_outside_the_table_is_refused() {
            assert!(unpack(&[MARK, 0, 0, 0, 0], &[]).is_err());
            assert!(unpack(&[MARK, 0, 0], &[vec![1]]).is_err());
        }
    }
}

/// Rebuilds [`OpenMlsGroupCrypto`] from a snapshot.
pub struct OpenMlsLoader;

impl GroupCryptoLoader for OpenMlsLoader {
    type Engine = OpenMlsGroupCrypto;

    fn engine_tag() -> &'static str {
        OPENMLS_TAG
    }

    fn restore(snapshot: &[u8]) -> MlsResult<OpenMlsGroupCrypto> {
        let mut r = Rd(snapshot);
        if r.take(8)? != MAGIC {
            return Err(E("snapshot_corrupt"));
        }
        let format = r.u32()?;
        if format > FORMAT {
            return Err(E("snapshot_too_new"));
        }
        let device = r.bytes()?;
        let sig_pk = r.bytes()?;
        // format 1 had no attestation: such a client never binds until Core attests it again
        let attestation = if format >= 2 { r.bytes()? } else { vec![] };
        // formats 1 and 2 kept each library value as the library wrote it
        let mut table = vec![];
        if format >= 3 {
            for _ in 0..r.u32()? {
                table.push(r.bytes()?);
            }
        }
        let provider = OpenMlsRustCrypto::default();
        let n = r.u32()?;
        {
            let mut m = provider.storage().values.write().expect("store lock");
            for _ in 0..n {
                let k = r.bytes()?;
                let packed = if format >= 3 { r.take(1)?[0] } else { 0 };
                let v = r.bytes()?;
                let v = match packed {
                    0 => v,
                    1 => pack::unpack(&v, &table)?,
                    _ => return Err(E("snapshot_corrupt")),
                };
                m.insert(k, v);
            }
        }
        let mut pending = BTreeMap::new();
        for _ in 0..r.u32()? {
            let gid = r.bytes()?;
            let commit = r.bytes()?;
            let welcome = match r.take(1)?[0] {
                0 => None,
                1 => Some(r.bytes()?),
                _ => return Err(E("snapshot_corrupt")),
            };
            let resulting_epoch = u64::from_be_bytes(r.take(8)?.try_into().expect("8 bytes"));
            pending.insert(
                gid,
                Held {
                    commit,
                    welcome,
                    resulting_epoch,
                },
            );
        }
        let signer = SignatureKeyPair::read(provider.storage(), &sig_pk, CS.signature_algorithm())
            .ok_or(E("snapshot_corrupt"))?;
        Ok(OpenMlsGroupCrypto {
            device,
            provider,
            signer,
            attestation,
            pending,
        })
    }
}
