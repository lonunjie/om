// SPDX-License-Identifier: MPL-2.0
//! TEST-ONLY deterministic in-memory MLS stand-in. It is NOT MLS and provides NO confidentiality, authentication or
//! forward secrecy: "keys" are SHA-256 chains over public bytes and every message is readable JSON. It exists so the
//! parts of Core that surround an MLS engine (the commit journal, the storage adapter, binding, ordering, crash
//! replay) can be built and tested before the production engine's dependency decision is made (groups plan,
//! "Slice 2 dependency gate"). It shares the [`GroupCrypto`] contract and nothing else with a real engine; a test
//! passing against it is evidence about Core's logic, never about cryptography.
//!
//! Compiled only for tests and the `test-loopback` feature, which a `production` build refuses (R-072).

use super::migration::{EXT_GROUP_PROFILE, GroupProfileExt, group_profile_of};
use super::mls::*;
use crate::crypto::{hex, sha256, unhex};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const FAKE_TAG: &str = "fake-test-only-v1";
const FORMAT: u32 = 1;
const KP_LIFETIME_MS: u64 = 3 * 24 * 3600 * 1000;

const E: fn(&'static str) -> MlsError = MlsError;
/// The Room context extension type (the real engine's `OM_CONTEXT_EXT`).
const CONTEXT_EXT: u16 = 0xF04D;

/// A settings Commit's extensions as `(type, hex)`, sorted by type: compared as a set.
fn ext_set(x: &[(u16, Vec<u8>)]) -> Vec<(u16, String)> {
    let mut v: Vec<(u16, String)> = x.iter().map(|(t, c)| (*t, hex(c))).collect();
    v.sort();
    v
}

fn classical() -> u64 {
    super::migration::CLASSICAL_GROUP_PROFILE
}

/// Whether a KeyPackage made for profile `a` joins a group on profile `b`: a real KeyPackage is bound to its suite, not
/// to the profile, so profiles 3 and 4 (one suite, ADR-0324) share KeyPackages.
fn same_suite(a: u64, b: u64) -> bool {
    let pins = super::migration::registry_pins;
    a == b || matches!((pins(a), pins(b)), (Some(x), Some(y)) if x.ciphersuite == y.ciphersuite)
}

/// A group profile the registry pins a suite for: what the real engine runs.
fn supported(profile: u64) -> MlsResult<u64> {
    super::migration::registry_pins(profile)
        .map(|_| profile)
        .ok_or(E("profile_unsupported"))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct FKeyPackage {
    device: String,
    nonce: String,
    not_after: u64,
    /// The leaf as `hex(signature key)|hex(attestation)`.
    #[serde(default)]
    sig: String,
    /// The group profile the KeyPackage was made for (a real KeyPackage is bound to that profile's suite).
    #[serde(default = "classical")]
    profile: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct FCommit {
    group_id: String,
    from_epoch: u64,
    committer: String,
    adds: Vec<FKeyPackage>,
    removes: Vec<String>,
    nonce: String,
    /// A settings Commit (ADR-0328): its one proposal sets the GroupContext extensions to exactly these
    /// `(type, hex content)`. Absent for every other Commit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    settings: Option<Vec<(u16, String)>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct FWelcome {
    group_id: String,
    epoch: u64,
    members: Vec<String>,
    secret: String,
    ctx_ext: String,
    /// `SHA-256(kp bytes)` of each added KeyPackage.
    recipients: Vec<String>,
    /// device (hex) -> leaf signature key (hex), every member.
    #[serde(default)]
    keys: BTreeMap<String, String>,
    #[serde(default = "classical")]
    profile: u64,
    /// `om.group_profile` content (hex) a settings Commit wrote; absent until the group was moved in place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    profile_ext: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct FPending {
    commit: String,
    welcome: Option<String>,
    resulting_epoch: u64,
    members: Vec<String>,
    secret: String,
    #[serde(default)]
    keys: BTreeMap<String, String>,
    /// The profile and `om.group_profile` content (hex) a pending settings Commit sets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    settings: Option<(u64, String)>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct FGroup {
    epoch: u64,
    #[serde(default)]
    keys: BTreeMap<String, String>,
    members: Vec<String>,
    secret: String,
    ctx_ext: String,
    pending: Option<FPending>,
    #[serde(default = "classical")]
    profile: u64,
    /// `om.group_profile` content (hex) a settings Commit wrote (ADR-0328); absent until the group was moved in place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    profile_ext: Option<String>,
    /// Epochs left behind whose application messages can still be opened, oldest first, at most `keep` of them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    past: Vec<FPast>,
    #[serde(default = "keep_at_join")]
    keep: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct FPast {
    epoch: u64,
    secret: String,
    members: Vec<String>,
}

fn keep_at_join() -> usize {
    PAST_EPOCHS_AT_JOIN
}

impl FGroup {
    /// Called before the group moves to its next epoch.
    fn leave_epoch(&mut self) {
        self.past.push(FPast {
            epoch: self.epoch,
            secret: self.secret.clone(),
            members: self.members.clone(),
        });
        self.trim_past();
    }

    fn trim_past(&mut self) {
        let over = self.past.len().saturating_sub(self.keep);
        self.past.drain(..over);
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Snapshot {
    format: u32,
    device: String,
    #[serde(default)]
    sig: String,
    #[serde(default)]
    att: String,
    /// kp reference (hex) -> the KeyPackage bytes (hex), single use.
    key_packages: BTreeMap<String, String>,
    groups: BTreeMap<String, FGroup>,
}

/// The test-only engine. See the module documentation.
#[derive(Clone, Debug)]
pub struct FakeGroupCrypto {
    device: Vec<u8>,
    sig: Vec<u8>,
    att: Vec<u8>,
    key_packages: BTreeMap<String, String>,
    groups: BTreeMap<String, FGroup>,
}

fn next_secret(old: &str, commit: &[u8]) -> String {
    hex(&sha256(&[b"FAKE-EPOCH", old.as_bytes(), commit]))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct FApp {
    group_id: String,
    epoch: u64,
    sender: String,
    nonce: String,
    body: String,
    mac: String,
}

/// Test-only keystream; NOT a cipher.
fn app_xor(secret: &str, epoch: u64, sender: &str, nonce: &str, data: &[u8]) -> Vec<u8> {
    let mut ks = Vec::new();
    let mut i = 0u32;
    while ks.len() < data.len() {
        ks.extend(sha256(&[
            b"FAKE-APP-KS",
            secret.as_bytes(),
            &epoch.to_be_bytes(),
            sender.as_bytes(),
            nonce.as_bytes(),
            &i.to_be_bytes(),
        ]));
        i += 1;
    }
    data.iter().zip(ks).map(|(a, b)| a ^ b).collect()
}

fn app_mac(secret: &str, epoch: u64, sender: &str, nonce: &str, body: &[u8]) -> String {
    hex(&sha256(&[
        b"FAKE-APP-MAC",
        secret.as_bytes(),
        &epoch.to_be_bytes(),
        sender.as_bytes(),
        nonce.as_bytes(),
        body,
    ]))
}

fn frame(kind: &str, body: &impl Serialize) -> Vec<u8> {
    let mut v = format!("FAKE-MLS-{kind}\0").into_bytes();
    v.extend(serde_json::to_vec(body).expect("fake message serializes"));
    v
}

fn unframe<T: for<'de> Deserialize<'de>>(kind: &str, bytes: &[u8]) -> MlsResult<T> {
    let p = format!("FAKE-MLS-{kind}\0").into_bytes();
    let body = bytes.strip_prefix(p.as_slice()).ok_or(E("malformed"))?;
    serde_json::from_slice(body).map_err(|_| E("malformed"))
}

impl FakeGroupCrypto {
    /// A client with a dedicated leaf key derived from its DeviceID (never the device's own key).
    pub fn new(device_id: &[u8]) -> Self {
        FakeGroupCrypto {
            device: device_id.to_vec(),
            sig: sha256(&[b"FAKE-LEAF-SIG", device_id]).to_vec(),
            att: vec![],
            key_packages: BTreeMap::new(),
            groups: BTreeMap::new(),
        }
    }

    /// This client's leaf as stored in a KeyPackage or a group: `hex(key)|hex(attestation)`.
    fn leaf(&self) -> String {
        format!("{}|{}", hex(&self.sig), hex(&self.att))
    }

    fn g(&self, id: &[u8]) -> MlsResult<&FGroup> {
        self.groups.get(&hex(id)).ok_or(E("unknown_group"))
    }

    fn g_mut(&mut self, id: &[u8]) -> MlsResult<&mut FGroup> {
        self.groups.get_mut(&hex(id)).ok_or(E("unknown_group"))
    }

    fn me(&self) -> String {
        hex(&self.device)
    }

    fn prepare(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        adds: Vec<FKeyPackage>,
        add_bytes: &[Vec<u8>],
        removes: Vec<String>,
        settings: Option<(u64, Vec<(u16, String)>)>,
    ) -> MlsResult<PreparedCommit> {
        let me = self.me();
        let g = self.g(group_id)?.clone();
        if g.pending.is_some() {
            return Err(E("commit_pending"));
        }
        if !g.members.contains(&me) {
            return Err(E("not_a_member"));
        }
        for a in &adds {
            if g.members.contains(&a.device) && !removes.contains(&a.device) {
                return Err(E("already_member"));
            }
        }
        for r in &removes {
            if !g.members.contains(r) {
                return Err(E("not_a_member"));
            }
            if *r == self.me() {
                // RFC 9420 section 12.4.3.2: a committer cannot remove itself.
                return Err(E("cannot_remove_self"));
            }
        }
        let c = FCommit {
            group_id: hex(group_id),
            from_epoch: g.epoch,
            committer: me,
            adds,
            removes: removes.clone(),
            nonce: hex(&crate::crypto::rng::fill(env.rng, 16)),
            settings: settings.as_ref().map(|(_, x)| x.clone()),
        };
        let commit = frame("COMMIT", &c);
        let mut members = g.members.clone();
        members.retain(|m| !removes.contains(m));
        members.extend(c.adds.iter().map(|a| a.device.clone()));
        members.sort();
        let mut keys = g.keys.clone();
        keys.retain(|d, _| !removes.contains(d));
        keys.extend(c.adds.iter().map(|a| (a.device.clone(), a.sig.clone())));
        let secret = next_secret(&g.secret, &commit);
        let welcome = if c.adds.is_empty() {
            None
        } else {
            Some(frame(
                "WELCOME",
                &FWelcome {
                    group_id: hex(group_id),
                    epoch: g.epoch + 1,
                    members: members.clone(),
                    secret: secret.clone(),
                    ctx_ext: g.ctx_ext.clone(),
                    recipients: add_bytes.iter().map(|b| hex(&sha256(&[b]))).collect(),
                    keys: keys.clone(),
                    profile: g.profile,
                    profile_ext: g.profile_ext.clone(),
                },
            ))
        };
        let p = FPending {
            commit: hex(&commit),
            welcome: welcome.as_ref().map(|w| hex(w)),
            resulting_epoch: g.epoch + 1,
            members,
            secret,
            keys,
            settings: settings.and_then(|(p, x)| {
                let ext = x.into_iter().find(|(t, _)| *t == EXT_GROUP_PROFILE)?.1;
                Some((p, ext))
            }),
        };
        self.g_mut(group_id)?.pending = Some(p);
        Ok(PreparedCommit {
            commit,
            welcome,
            resulting_epoch: g.epoch + 1,
        })
    }
}

fn to_prepared(p: &FPending) -> PreparedCommit {
    PreparedCommit {
        commit: unhex(&p.commit).expect("own hex"),
        welcome: p.welcome.as_ref().map(|w| unhex(w).expect("own hex")),
        resulting_epoch: p.resulting_epoch,
    }
}

/// Parse `hex(key)|hex(attestation)` (a value without `|` has no attestation).
fn parse_leaf(device: &str, leaf: &str) -> MlsResult<Endpoint> {
    let (k, a) = leaf.split_once('|').unwrap_or((leaf, ""));
    Ok(Endpoint {
        device: unhex(device).map_err(|_| E("malformed"))?,
        signature_key: unhex(k).map_err(|_| E("malformed"))?,
        attestation: unhex(a).map_err(|_| E("malformed"))?,
    })
}

impl GroupCrypto for FakeGroupCrypto {
    fn engine_tag(&self) -> &'static str {
        FAKE_TAG
    }

    fn device_id(&self) -> &[u8] {
        &self.device
    }

    fn signature_key(&self) -> Vec<u8> {
        self.sig.clone()
    }

    fn set_attestation(&mut self, attestation: Vec<u8>) -> MlsResult<()> {
        self.att = attestation;
        Ok(())
    }

    fn attestation(&self) -> Vec<u8> {
        self.att.clone()
    }

    fn key_package_endpoint(&self, key_package: &[u8]) -> MlsResult<Endpoint> {
        let kp: FKeyPackage = unframe("KP", key_package).map_err(|_| E("key_package_invalid"))?;
        parse_leaf(&kp.device, &kp.sig).map_err(|_| E("key_package_invalid"))
    }

    fn welcome_endpoints(&self, welcome: &[u8]) -> MlsResult<Vec<Endpoint>> {
        let w: FWelcome = unframe("WELCOME", welcome).map_err(|_| E("welcome_invalid"))?;
        if !w
            .recipients
            .iter()
            .any(|r| self.key_packages.contains_key(r))
        {
            return Err(E("no_matching_key_package"));
        }
        // OpenMLS does not even read a Welcome for a group it still holds; reading must say so before the KeyPackage is
        // used up by trying to join
        if self.groups.contains_key(&w.group_id) {
            return Err(E("welcome_rejected"));
        }
        w.members
            .iter()
            .map(|m| {
                parse_leaf(m, w.keys.get(m).ok_or(E("welcome_invalid"))?)
                    .map_err(|_| E("welcome_invalid"))
            })
            .collect()
    }

    fn key_package_for(&mut self, env: &mut CryptoEnv<'_>, profile: u64) -> MlsResult<KeyPackage> {
        let kp = FKeyPackage {
            device: self.me(),
            nonce: hex(&crate::crypto::rng::fill(env.rng, 16)),
            not_after: env.now_ms + KP_LIFETIME_MS,
            sig: self.leaf(),
            profile: supported(profile)?,
        };
        let bytes = frame("KP", &kp);
        let reference = sha256(&[&bytes]);
        self.key_packages.insert(hex(&reference), hex(&bytes));
        Ok(KeyPackage { bytes, reference })
    }

    fn create_group_for(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        context_ext: &[u8],
        profile: u64,
    ) -> MlsResult<()> {
        supported(profile)?;
        if self.groups.contains_key(&hex(group_id)) {
            return Err(E("group_exists"));
        }
        self.groups.insert(
            hex(group_id),
            FGroup {
                epoch: 0,
                members: vec![self.me()],
                keys: BTreeMap::from([(self.me(), self.leaf())]),
                secret: hex(&sha256(&[b"FAKE-GENESIS", group_id, context_ext])),
                ctx_ext: hex(context_ext),
                pending: None,
                profile,
                profile_ext: None,
                past: vec![],
                keep: PAST_EPOCHS_AT_JOIN,
            },
        );
        Ok(())
    }

    fn group_profile(&self, group_id: &[u8]) -> MlsResult<u64> {
        Ok(self.g(group_id)?.profile)
    }

    fn group_extensions(&self, group_id: &[u8]) -> MlsResult<Vec<(u16, Vec<u8>)>> {
        let g = self.g(group_id)?;
        let mut out = vec![(CONTEXT_EXT, unhex(&g.ctx_ext).map_err(|_| E("malformed"))?)];
        // As the real engine: a classical group states no `om.group_profile`.
        match &g.profile_ext {
            Some(x) => out.push((EXT_GROUP_PROFILE, unhex(x).map_err(|_| E("malformed"))?)),
            None if g.profile != super::migration::CLASSICAL_GROUP_PROFILE => out.push((
                EXT_GROUP_PROFILE,
                GroupProfileExt {
                    profile_id: g.profile,
                    migration_id: None,
                }
                .encode(),
            )),
            None => {}
        }
        Ok(out)
    }

    fn settings_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        extensions: &[(u16, Vec<u8>)],
    ) -> MlsResult<PreparedCommit> {
        let profile = group_profile_of(
            extensions
                .iter()
                .find(|(t, _)| *t == EXT_GROUP_PROFILE)
                .map(|(_, c)| c.as_slice()),
        )
        .map_err(|_| E("settings_change_refused"))?;
        supported(profile)?;
        if !same_suite(self.g(group_id)?.profile, profile) {
            return Err(E("settings_change_refused"));
        }
        self.prepare(
            env,
            group_id,
            Vec::new(),
            &[],
            Vec::new(),
            Some((profile, ext_set(extensions))),
        )
    }

    fn process_settings_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        commit: &[u8],
        committer: &[u8],
        expected: &[(u16, Vec<u8>)],
    ) -> MlsResult<EpochInfo> {
        let info = self.inspect_commit(group_id, commit)?;
        let c: FCommit = unframe("COMMIT", commit)?;
        let g = self.g(group_id)?;
        if g.pending.is_some() {
            return Err(E("commit_pending"));
        }
        if info.from_epoch != g.epoch {
            return Err(E("wrong_epoch"));
        }
        if c.settings.as_ref() != Some(&ext_set(expected))
            || !c.adds.is_empty()
            || !c.removes.is_empty()
        {
            return Err(E("settings_change_refused"));
        }
        if c.committer != hex(committer) || c.committer == self.me() {
            return Err(E("committer_mismatch"));
        }
        if !g.members.contains(&c.committer) {
            return Err(E("not_a_member"));
        }
        let ext = expected
            .iter()
            .find(|(t, _)| *t == EXT_GROUP_PROFILE)
            .ok_or(E("settings_change_refused"))?;
        let profile = group_profile_of(Some(&ext.1)).map_err(|_| E("settings_change_refused"))?;
        let secret = next_secret(&g.secret, commit);
        let g = self.g_mut(group_id)?;
        g.leave_epoch();
        g.epoch += 1;
        g.secret = secret;
        g.profile = profile;
        g.profile_ext = Some(hex(&ext.1));
        Ok(EpochInfo {
            epoch: g.epoch,
            still_member: true,
        })
    }

    fn add_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        key_packages: &[Vec<u8>],
    ) -> MlsResult<PreparedCommit> {
        if key_packages.is_empty() {
            return Err(E("empty_add"));
        }
        let mut adds = Vec::new();
        for b in key_packages {
            let kp: FKeyPackage = unframe("KP", b)?;
            if env.now_ms > kp.not_after {
                return Err(E("key_package_expired"));
            }
            if !same_suite(kp.profile, self.g(group_id)?.profile) {
                return Err(E("add_failed"));
            }
            adds.push(kp);
        }
        self.prepare(env, group_id, adds, key_packages, Vec::new(), None)
    }

    fn remove_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        devices: &[Vec<u8>],
    ) -> MlsResult<PreparedCommit> {
        if devices.is_empty() {
            return Err(E("empty_remove"));
        }
        let removes = devices.iter().map(|d| hex(d)).collect();
        self.prepare(env, group_id, Vec::new(), &[], removes, None)
    }

    fn update_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
    ) -> MlsResult<PreparedCommit> {
        self.prepare(env, group_id, Vec::new(), &[], Vec::new(), None)
    }

    fn readd_commit(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        device: &[u8],
        key_package: &[u8],
    ) -> MlsResult<PreparedCommit> {
        let kp: FKeyPackage = unframe("KP", key_package)?;
        if kp.device != hex(device) {
            return Err(E("key_package_for_another_device"));
        }
        if env.now_ms > kp.not_after {
            return Err(E("key_package_expired"));
        }
        if !same_suite(kp.profile, self.g(group_id)?.profile) {
            return Err(E("readd_failed"));
        }
        self.prepare(
            env,
            group_id,
            vec![kp],
            &[key_package.to_vec()],
            vec![hex(device)],
            None,
        )
    }

    fn forget_group(&mut self, group_id: &[u8]) -> MlsResult<()> {
        self.groups.remove(&hex(group_id));
        Ok(())
    }

    fn pending(&self, group_id: &[u8]) -> MlsResult<Option<PreparedCommit>> {
        Ok(self.g(group_id)?.pending.as_ref().map(to_prepared))
    }

    fn merge_pending(&mut self, group_id: &[u8]) -> MlsResult<EpochInfo> {
        let g = self.g_mut(group_id)?;
        let p = g.pending.take().ok_or(E("no_pending_commit"))?;
        g.leave_epoch();
        g.epoch = p.resulting_epoch;
        g.members = p.members;
        g.keys = p.keys;
        g.secret = p.secret;
        if let Some((profile, ext)) = p.settings {
            g.profile = profile;
            g.profile_ext = Some(ext);
        }
        Ok(EpochInfo {
            epoch: g.epoch,
            still_member: true,
        })
    }

    fn discard_pending(&mut self, group_id: &[u8]) -> MlsResult<()> {
        self.g_mut(group_id)?.pending = None;
        Ok(())
    }

    fn inspect_commit(&self, group_id: &[u8], commit: &[u8]) -> MlsResult<CommitInfo> {
        self.g(group_id)?;
        let c: FCommit = unframe("COMMIT", commit).map_err(|_| E("not_a_commit"))?;
        if c.group_id != hex(group_id) {
            return Err(E("wrong_group"));
        }
        Ok(CommitInfo {
            from_epoch: c.from_epoch,
            resulting_epoch: c.from_epoch + 1,
            committer: unhex(&c.committer).map_err(|_| E("malformed"))?,
            added: c
                .adds
                .iter()
                .map(|a| parse_leaf(&a.device, &a.sig))
                .collect::<MlsResult<_>>()?,
            removed: c
                .removes
                .iter()
                .map(|d| unhex(d).map_err(|_| E("malformed")))
                .collect::<MlsResult<_>>()?,
            committer_leaf: None,
        })
    }

    fn process_commit(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        commit: &[u8],
    ) -> MlsResult<EpochInfo> {
        let info = self.inspect_commit(group_id, commit)?;
        let c: FCommit = unframe("COMMIT", commit)?;
        if c.settings.is_some() {
            // ADR-0306: an ordinary Commit never changes a group's settings; only process_settings_commit does.
            return Err(E("settings_change_refused"));
        }
        let me = self.me();
        let g = self.g(group_id)?;
        if g.pending.is_some() {
            return Err(E("commit_pending"));
        }
        if info.from_epoch != g.epoch {
            return Err(E("wrong_epoch"));
        }
        if c.committer == me {
            return Err(E("own_commit"));
        }
        if !g.members.contains(&c.committer) {
            return Err(E("not_a_member"));
        }
        let mut members = g.members.clone();
        members.retain(|m| !c.removes.contains(m));
        members.extend(c.adds.iter().map(|a| a.device.clone()));
        members.sort();
        let mut keys = g.keys.clone();
        keys.retain(|d, _| !c.removes.contains(d));
        keys.extend(c.adds.iter().map(|a| (a.device.clone(), a.sig.clone())));
        let secret = next_secret(&g.secret, commit);
        let epoch = g.epoch + 1;
        // also when the same Commit adds this device again: that leaf is joined with its Welcome
        if c.removes.contains(&me) {
            self.groups.remove(&hex(group_id));
            return Ok(EpochInfo {
                epoch,
                still_member: false,
            });
        }
        let g = self.g_mut(group_id)?;
        g.leave_epoch();
        g.epoch = epoch;
        g.members = members;
        g.keys = keys;
        g.secret = secret;
        Ok(EpochInfo {
            epoch,
            still_member: true,
        })
    }

    fn process_welcome(
        &mut self,
        _env: &mut CryptoEnv<'_>,
        welcome: &[u8],
    ) -> MlsResult<(Vec<u8>, EpochInfo)> {
        let w: FWelcome = unframe("WELCOME", welcome)?;
        let used = w
            .recipients
            .iter()
            .find(|r| self.key_packages.contains_key(*r))
            .cloned()
            .ok_or(E("no_matching_key_package"))?;
        if self.groups.contains_key(&w.group_id) {
            return Err(E("group_exists"));
        }
        // a real KeyPackage only joins a group of its own suite
        let kp: FKeyPackage = unhex(&self.key_packages[&used])
            .ok()
            .and_then(|b| unframe("KP", &b).ok())
            .ok_or(E("welcome_rejected"))?;
        if !same_suite(kp.profile, w.profile) {
            return Err(E("no_matching_key_package"));
        }
        self.key_packages.remove(&used);
        let id = unhex(&w.group_id).map_err(|_| E("malformed"))?;
        self.groups.insert(
            w.group_id,
            FGroup {
                epoch: w.epoch,
                members: w.members,
                keys: w.keys,
                secret: w.secret,
                ctx_ext: w.ctx_ext,
                pending: None,
                profile: w.profile,
                profile_ext: w.profile_ext,
                past: vec![],
                keep: PAST_EPOCHS_AT_JOIN,
            },
        );
        Ok((
            id,
            EpochInfo {
                epoch: w.epoch,
                still_member: true,
            },
        ))
    }

    fn encrypt_application(
        &mut self,
        env: &mut CryptoEnv<'_>,
        group_id: &[u8],
        plaintext: &[u8],
    ) -> MlsResult<Vec<u8>> {
        let me = self.me();
        let g = self.g(group_id)?;
        if g.pending.is_some() {
            return Err(E("commit_pending"));
        }
        let nonce = hex(&crate::crypto::rng::fill(env.rng, 8));
        let (epoch, secret) = (g.epoch, g.secret.clone());
        let body = app_xor(&secret, epoch, &me, &nonce, plaintext);
        let mac = app_mac(&secret, epoch, &me, &nonce, &body);
        Ok(frame(
            "APP",
            &FApp {
                group_id: hex(group_id),
                epoch,
                sender: me,
                nonce,
                body: hex(&body),
                mac,
            },
        ))
    }

    fn keep_past_epochs(&mut self, group_id: &[u8], window: u64) -> MlsResult<()> {
        if let Ok(g) = self.g_mut(group_id) {
            g.keep = window.min(PAST_EPOCHS_MAX) as usize;
            g.trim_past();
        }
        Ok(())
    }

    fn decrypt_application(&mut self, group_id: &[u8], ciphertext: &[u8]) -> MlsResult<Decrypted> {
        let m: FApp = unframe("APP", ciphertext)?;
        let g = self.g(group_id)?;
        if m.group_id != hex(group_id) {
            return Err(E("malformed"));
        }
        let past = m.epoch != g.epoch;
        let (secret, members) = if past {
            let p = g.past.iter().rev().find(|p| p.epoch == m.epoch);
            p.map(|p| (&p.secret, &p.members)).ok_or(E("wrong_epoch"))?
        } else {
            (&g.secret, &g.members)
        };
        if !members.contains(&m.sender) {
            return Err(E(if past { "wrong_epoch" } else { "not_a_member" }));
        }
        let body = unhex(&m.body).map_err(|_| E("malformed"))?;
        if m.mac != app_mac(secret, m.epoch, &m.sender, &m.nonce, &body) {
            return Err(E(if past { "wrong_epoch" } else { "bad_mac" }));
        }
        Ok(Decrypted {
            plaintext: app_xor(secret, m.epoch, &m.sender, &m.nonce, &body),
            sender: unhex(&m.sender).map_err(|_| E("malformed"))?,
            epoch: m.epoch,
        })
    }

    fn epoch(&self, group_id: &[u8]) -> MlsResult<u64> {
        Ok(self.g(group_id)?.epoch)
    }

    fn export_secret(
        &self,
        group_id: &[u8],
        label: &str,
        context: &[u8],
        len: usize,
    ) -> MlsResult<Vec<u8>> {
        let s = &self.g(group_id)?.secret;
        let mut out = Vec::new();
        let mut i = 0u32;
        while out.len() < len {
            out.extend(sha256(&[
                b"FAKE-EXPORT",
                s.as_bytes(),
                label.as_bytes(),
                context,
                &i.to_be_bytes(),
            ]));
            i += 1;
        }
        out.truncate(len);
        Ok(out)
    }

    fn members(&self, group_id: &[u8]) -> MlsResult<Vec<Vec<u8>>> {
        self.g(group_id)?
            .members
            .iter()
            .map(|m| unhex(m).map_err(|_| E("malformed")))
            .collect()
    }

    fn snapshot(&self) -> Vec<u8> {
        serde_json::to_vec(&Snapshot {
            format: FORMAT,
            device: self.me(),
            sig: hex(&self.sig),
            att: hex(&self.att),
            key_packages: self.key_packages.clone(),
            groups: self.groups.clone(),
        })
        .expect("snapshot serializes")
    }

    fn restore_snapshot(&mut self, snapshot: &[u8]) -> MlsResult<()> {
        *self = FakeLoader::restore(snapshot)?;
        Ok(())
    }
}

/// Loader for [`FakeGroupCrypto`] snapshots.
pub struct FakeLoader;

impl GroupCryptoLoader for FakeLoader {
    type Engine = FakeGroupCrypto;

    fn engine_tag() -> &'static str {
        FAKE_TAG
    }

    fn restore(snapshot: &[u8]) -> MlsResult<FakeGroupCrypto> {
        let s: Snapshot = serde_json::from_slice(snapshot).map_err(|_| E("snapshot_corrupt"))?;
        if s.format != FORMAT {
            return Err(E("snapshot_unsupported_format"));
        }
        Ok(FakeGroupCrypto {
            device: unhex(&s.device).map_err(|_| E("snapshot_corrupt"))?,
            sig: unhex(&s.sig).map_err(|_| E("snapshot_corrupt"))?,
            att: unhex(&s.att).map_err(|_| E("snapshot_corrupt"))?,
            key_packages: s.key_packages,
            groups: s.groups,
        })
    }
}
