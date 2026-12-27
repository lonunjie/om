// SPDX-License-Identifier: MPL-2.0
//! `GroupCrypto`: exactly what Core needs from an MLS (RFC 9420) engine, and nothing of any library's own types.
//!
//! One engine value is one MLS client, i.e. one DeviceIdentity (GROUP_CHAT_ARCHITECTURE: one MLS client per
//! authorized device). Core owns the surrounding policy: the OM `GroupControlState`, the `GroupCommitBinding`, the
//! ADR-0163 journal and the storage format. The engine owns only MLS key schedule state.
//!
//! Boundary rules (CRYPTOGRAPHY_AND_AGILITY, ADR-0118, G2 in the groups plan):
//!
//! * Randomness and time: [`CryptoEnv`] carries Core's RNG and clock on every call, and the test-only fake draws
//!   from it, so its tests are reproducible. The real engine (stock OpenMLS) cannot be handed a per-call generator, so
//!   it draws entropy and reads the clock from the host by the same route Core's own `OsRng` uses (on wasm: the
//!   `om_host.random_fill` and `om_host.now_ms` imports) and ignores `CryptoEnv`. It never invents a generator. This
//!   rewording of D-g9 is proposed by ADR-0187 (a delegated draft, not accepted).
//! * Everything crossing the trait is opaque bytes (KeyPackages, Commits, Welcomes) or plain integers. A library's
//!   serialization of its own state leaves only through [`GroupCrypto::snapshot`] and is stored by
//!   [`super::store`] as an opaque, versioned, engine-tagged blob; it is never the canonical format.
//! * A Commit is created *pending*: the engine keeps the tentative post-commit state beside the live epoch until Core
//!   calls [`GroupCrypto::merge_pending`] (canonical acceptance, ADR-0163 rule 5) or
//!   [`GroupCrypto::discard_pending`] (superseded or abandoned). [`GroupCrypto::pending`] returns the exact bytes
//!   again after a restore, which is what makes a crash retry replay identical bytes (ADR-0163 rule 4).
//! * No application message is produced under a pending epoch; that is Core policy, enforced by the journal.
//!
//! Implementations: [`super::fake::FakeGroupCrypto`] (test-only) and, with the `groups-openmls` feature,
//! [`super::openmls::OpenMlsGroupCrypto`] (OpenMLS 0.10.0-rc.2, ADR-0177, ADR-0306; depends on the proposed ADR-0187).

use crate::crypto::rng::RngCore;

/// A failure inside the engine. The code is a stable, provider-neutral string; no library detail crosses.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MlsError(pub &'static str);

impl core::fmt::Display for MlsError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for MlsError {}

pub type MlsResult<T> = Result<T, MlsError>;

/// Everything non-deterministic an engine may use, supplied by Core on each call.
pub struct CryptoEnv<'a> {
    /// Core's RNG (the host's entropy). The fake draws from here; the real engine uses the host directly (see above).
    pub rng: &'a mut dyn RngCore,
    /// Core's clock, milliseconds since the Unix epoch, as the host reports it (the fake's KeyPackage lifetimes).
    pub now_ms: u64,
}

/// A freshly generated KeyPackage: the opaque public message and the identifier Core tracks it by.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyPackage {
    /// The serialized KeyPackage message, as released to an inviter.
    pub bytes: Vec<u8>,
    /// Engine-independent reference: `SHA-256(bytes)` (Core can compute it without the engine).
    pub reference: [u8; 32],
}

/// A Commit that is created and held pending, with the Welcome for any added members.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreparedCommit {
    /// The exact MLS Commit message bytes; `mls_commit_hash` of the binding hashes these (OM-GROUP-MLS-COMMIT-HASH-v1).
    pub commit: Vec<u8>,
    /// The Welcome for the added members, if the Commit adds any.
    pub welcome: Option<Vec<u8>>,
    /// The epoch the group has after the Commit merges: the current epoch plus one.
    pub resulting_epoch: u64,
}

/// What a processed Commit or Welcome left the group at.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EpochInfo {
    pub epoch: u64,
    /// Whether this client is still a member (false after a Commit that removed it).
    pub still_member: bool,
}

/// One MLS leaf as the engine reads it: the DeviceID its credential names, the signature public key its leaf is
/// signed with (a key dedicated to MLS, never the device's own key) and the device-signed attestation of that key
/// carried in the credential. Core verifies the attestation against an ACS-committed `DeviceCredential` before it
/// admits or accepts the leaf; nothing a peer merely asserts about a leaf is authority.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    pub device: Vec<u8>,
    pub signature_key: Vec<u8>,
    /// The device's signature over (DeviceID, `signature_key`); empty when the leaf carries none (it then never binds).
    pub attestation: Vec<u8>,
}

/// What an engine can say about a Commit without applying it: enough for Core to bind it before it merges.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommitInfo {
    pub from_epoch: u64,
    pub resulting_epoch: u64,
    /// DeviceIDs of the committing leaf.
    pub committer: Vec<u8>,
    /// The leaves this Commit adds, read from the KeyPackages inside it.
    pub added: Vec<Endpoint>,
    /// DeviceIDs of the leaves removed from the parent tree.
    pub removed: Vec<Vec<u8>>,
    /// The committer's new leaf when the Commit carries an update path (it may change the leaf's credential and key).
    pub committer_leaf: Option<Endpoint>,
}

/// An application message opened by [`GroupCrypto::decrypt_application`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Decrypted {
    pub plaintext: Vec<u8>,
    /// DeviceID of the sending leaf.
    pub sender: Vec<u8>,
    /// The epoch the message was sent in (its authorization epoch, ADR-0121).
    pub epoch: u64,
}

/// One MLS client. See the module documentation for the contract.
/// `past_epoch_window` until the group's own value is applied: the default (ADR-0121 rule 4).
#[cfg(any(test, feature = "test-loopback", feature = "groups-openmls"))]
pub(super) const PAST_EPOCHS_AT_JOIN: usize = 2;
/// The wire's upper bound of `past_epoch_window`.
#[cfg(any(test, feature = "test-loopback", feature = "groups-openmls"))]
pub(super) const PAST_EPOCHS_MAX: u64 = 8;

pub trait GroupCrypto {
    /// Stable engine tag stored beside the snapshot (for example `"openmls-0.9"`); selects the loader on restore.
    fn engine_tag(&self) -> &'static str;

    /// The DeviceID this client acts as (its credential identity).
    fn device_id(&self) -> &[u8];

    /// The signature public key of this client's leaf: a key generated inside the engine for MLS only. The engine
    /// never holds the device's own signing key. Core has the device sign it (see `groups::endpoint`) and hands the
    /// result back through [`Self::set_attestation`].
    fn signature_key(&self) -> Vec<u8>;

    /// Store the device-signed attestation of [`Self::signature_key`]. It is carried in the BasicCredential of every
    /// KeyPackage and group this client makes from now on (a credential already in a group is unchanged).
    fn set_attestation(&mut self, attestation: Vec<u8>) -> MlsResult<()>;

    /// The attestation stored, empty if none.
    fn attestation(&self) -> Vec<u8>;

    /// Parse and validate a KeyPackage and report the leaf it would add. Fails `key_package_invalid` / `key_package_expired`.
    fn key_package_endpoint(&self, key_package: &[u8]) -> MlsResult<Endpoint>;

    /// Every leaf of the group a Welcome would join (read from its ratchet tree) without joining it. Fails
    /// `welcome_invalid`, `no_matching_key_package` or `welcome_rejected`.
    fn welcome_endpoints(&self, welcome: &[u8]) -> MlsResult<Vec<Endpoint>>;

    /// Generate one single-use KeyPackage for a group on crypto profile `profile` (ADR-0306 rule 4): a KeyPackage is
    /// bound to one MLS cipher suite, the one the registry pins for that profile. Its private half stays inside the
    /// engine until a Welcome consumes it. Fails `profile_unsupported` for a profile this engine cannot run.
    fn key_package_for(&mut self, env: &mut CryptoEnv<'_>, profile: u64) -> MlsResult<KeyPackage>;

    /// [`Self::key_package_for`] the classical group profile 2.
    fn key_package(&mut self, env: &mut CryptoEnv<'_>) -> MlsResult<KeyPackage> {
        self.key_package_for(env, super::migration::CLASSICAL_GROUP_PROFILE)
    }

    /// Create group `group_id` at epoch 0 on crypto profile `profile`, with only this client as a member. `context_ext`
    /// is the opaque bytes of the encrypted GroupContext extension (which carries the ConversationID; never visible
    /// outside the group). A group on any profile but the classical one also states it in `om.group_profile`
    /// (ADR-0286 section 9, ADR-0306 rule 4). Fails `profile_unsupported` for a profile this engine cannot run.
    fn create_group_for(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        context_ext: &[u8],
        profile: u64,
    ) -> MlsResult<()>;

    /// [`Self::create_group_for`] the classical group profile 2.
    fn create_group(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        context_ext: &[u8],
    ) -> MlsResult<()> {
        self.create_group_for(
            env,
            group_id,
            context_ext,
            super::migration::CLASSICAL_GROUP_PROFILE,
        )
    }

    /// The crypto profile the group states (its `om.group_profile`, absent meaning profile 2), checked against the
    /// cipher suite it actually runs: a group whose suite is not the one the registry pins for that profile fails
    /// `profile_suite_mismatch`.
    fn group_profile(&self, group_id: &[u8]) -> MlsResult<u64>;

    /// Create a pending Commit that adds the clients behind `key_packages`. Refused while another Commit is pending.
    fn add_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        key_packages: &[Vec<u8>],
    ) -> MlsResult<PreparedCommit>;

    /// Create a pending Commit that removes the leaves of `devices`. Refused while another Commit is pending.
    fn remove_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        devices: &[Vec<u8>],
    ) -> MlsResult<PreparedCommit>;

    /// Create a pending Commit that changes no membership: a self-update of this client's own leaf. It carries the
    /// transitions that change Room policy or roles without adding or removing anyone (ADR-0189 section 3). Refused
    /// while another Commit is pending.
    fn update_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
    ) -> MlsResult<PreparedCommit>;

    /// Create a pending Commit that replaces the leaf of `device` by the one in `key_package`, in one step (ADR-0367: the
    /// roster stays as it is). Refused while another Commit is pending, for this client's own leaf, and for a
    /// KeyPackage that names another device.
    fn readd_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        device: &[u8],
        key_package: &[u8],
    ) -> MlsResult<PreparedCommit>;

    /// Forget a group, its secrets and any pending Commit. Only for a branch this client is being moved off
    /// (ADR-0367), right before the Welcome of the other one is processed. Unknown groups are no error.
    fn forget_group(&mut self, group_id: &[u8]) -> MlsResult<()>;

    /// The group's GroupContext extensions as `(type, content)`, in the group's order.
    fn group_extensions(&self, group_id: &[u8]) -> MlsResult<Vec<(u16, Vec<u8>)>> {
        let _ = group_id;
        Err(MlsError("settings_commit_unsupported"))
    }

    /// Create a pending Commit whose only proposal sets the GroupContext extensions to exactly `extensions` (with an
    /// update path, no membership change). Only the in-place limit-only move of ADR-0328 sends one; Core checks the
    /// move before it asks. Refused while another Commit is pending, and by engines that do not support it.
    fn settings_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        extensions: &[(u16, Vec<u8>)],
    ) -> MlsResult<PreparedCommit> {
        let _ = (env, group_id, extensions);
        Err(MlsError("settings_commit_unsupported"))
    }

    /// Apply a received settings Commit (never one this client made), only if its one proposal sets the GroupContext
    /// extensions to exactly `expected` (as a set), it adds and removes nobody and its committing leaf is `committer`;
    /// anything else is refused (`settings_change_refused`, `committer_mismatch`) before anything merges.
    /// [`Self::process_commit`] keeps refusing every settings change.
    fn process_settings_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        commit: &[u8],
        committer: &[u8],
        expected: &[(u16, Vec<u8>)],
    ) -> MlsResult<EpochInfo> {
        let _ = (env, group_id, commit, committer, expected);
        Err(MlsError("settings_commit_unsupported"))
    }

    /// The pending Commit, byte for byte, if one exists (also after a snapshot restore).
    fn pending(&self, group_id: &[u8]) -> MlsResult<Option<PreparedCommit>>;

    /// Merge the pending Commit: it was accepted as canonical. The epoch advances.
    fn merge_pending(&mut self, group_id: &[u8]) -> MlsResult<EpochInfo>;

    /// Drop the pending Commit and its tentative state: it was superseded or abandoned. The epoch is unchanged.
    fn discard_pending(&mut self, group_id: &[u8]) -> MlsResult<()>;

    /// Read a received Commit without applying it. Fails `not_a_commit` / `unknown_group`.
    fn inspect_commit(&self, group_id: &[u8], commit: &[u8]) -> MlsResult<CommitInfo>;

    /// Apply a received Commit (never one this client made). Refused `wrong_epoch` unless it is for the current
    /// epoch, and refused while a Commit of this client is pending (Core discards or merges that first).
    fn process_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        commit: &[u8],
    ) -> MlsResult<EpochInfo>;

    /// Join from a Welcome that adds one of this client's KeyPackages. Returns the group id and the epoch joined.
    /// Whether an accepted invitation precedes it is Core's decision, made before this is called.
    fn process_welcome(
        &mut self,
        env: &mut CryptoEnv<'_>,
        welcome: &[u8],
    ) -> MlsResult<(Vec<u8>, EpochInfo)>;

    /// Encrypt one application message under the current merged epoch (one MLS ciphertext; Core wraps it per
    /// recipient device). Refused `commit_pending` while a Commit of this client is pending (ADR-0163 rule 6).
    fn encrypt_application(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        plaintext: &[u8],
    ) -> MlsResult<Vec<u8>>;

    /// How many epochs this group has left that application messages may still be opened from (ADR-0121 rule 4:
    /// `past_epoch_window`). Secrets further back are deleted at once. A group this device no longer has is not an error.
    fn keep_past_epochs(&mut self, group_id: &[u8], window: u64) -> MlsResult<()>;

    /// Open an application message of the current merged epoch or of one still kept (see [`Self::keep_past_epochs`]);
    /// `Decrypted::epoch` is the epoch it was sent in. Refused `wrong_epoch` for a later epoch, or an earlier one that
    /// cannot be opened here, `unknown_group` when this client is not (or no longer) a member.
    fn decrypt_application(&mut self, group_id: &[u8], ciphertext: &[u8]) -> MlsResult<Decrypted>;

    /// The merged epoch of the group.
    fn epoch(&self, group_id: &[u8]) -> MlsResult<u64>;

    /// MLS exporter secret for the current merged epoch (RFC 9420 section 8.5).
    fn export_secret(
        &self,
        group_id: &[u8],
        label: &str,
        context: &[u8],
        len: usize,
    ) -> MlsResult<Vec<u8>>;

    /// DeviceIDs of the current merged members, sorted.
    fn members(&self, group_id: &[u8]) -> MlsResult<Vec<Vec<u8>>>;

    /// The engine's complete state as opaque bytes, including any pending Commit. Tagged by [`Self::engine_tag`].
    fn snapshot(&self) -> Vec<u8>;

    /// Restore a tentative inbound attempt before processing another frame in the same Core transaction.
    fn restore_snapshot(&mut self, snapshot: &[u8]) -> MlsResult<()>;
}

/// Rebuilds an engine from a snapshot, selected by the stored tag and version (see [`super::store`]).
pub trait GroupCryptoLoader {
    type Engine: GroupCrypto;
    /// The tag this loader reads.
    fn engine_tag() -> &'static str;
    /// Restore from `snapshot` (an engine-defined blob, which carries its own format version).
    fn restore(snapshot: &[u8]) -> MlsResult<Self::Engine>;
}
