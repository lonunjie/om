// SPDX-License-Identifier: MPL-2.0
//! Room service and bridge control heads and installation records carried in the Room itself (ADR-0303 slice 3, wire
//! ADR-0307: `ConversationEvent` kinds 19 and 20). Engineering builds only (`scope-engines`, ADR-0268).
//!
//! The member who relays an event adds no trust to it. A control head is trusted only after every controller signature
//! resolves to an active control device of an account Core already holds (ours or a contact's) and the per-object
//! [`ServiceChain`] takes it (rollback refused, a competing authority change freezes the object). An installation record
//! is kept only if it names this Room, cites the object's current head, is signed by its creator's Room device, its
//! creator and approver hold `room.install_service` now, and a full-member service has its member admit in the Room's
//! `GroupControlState`. Everything accepted is logged per Room (`group_scope_log`) and the reducers are rebuilt from that
//! log, so a restart or a second device lands on the same state. Signatures are checked once, at acceptance; a replay
//! trusts the log, which only this device writes.

use super::*;
use crate::crypto::PROFILE_V1;
use crate::crypto::sig::{self, ROLE_CONTROLLER, ROLE_DEVICE, ds_sig};
use crate::room_control::{self, ControllerAccount, ObjectKind, OpenError};
use crate::service_control::{
    ControlError, ControlOutcome, InstallError, Installation, InstallationTable, ServiceChain,
    ServiceState,
};

pub(super) const K_CONTROL_HEAD: u64 = 19;
pub(super) const K_INSTALLATION: u64 = 20;
/// The `required_capabilities` entry both kinds carry (ADR-0307 rule 4).
pub(crate) const CAPABILITY: &str = "om.room.scope.v1";
/// Distinct services and bridges whose heads one Room keeps (ADR-0303 rule 7).
pub(super) const MAX_HEADS: usize = 64;
/// Accepted heads and records kept per Room; past it new ones are refused.
pub(super) const MAX_SCOPE_RECORDS: usize = 512;
/// Scope events taken from one sending device per second (ADR-0303 rule 7).
pub(super) const RATE_PER_SECOND: u32 = 8;
const OBJECT_SERVICE: u64 = 1;
const OBJECT_BRIDGE: u64 = 2;
const MODE_FULL_MEMBER: u64 = 3;
const SCOPE_ROOM: u64 = 2;
const LBL_INSTALLATION_SIG: &str = "OM-SERVICE-INSTALLATION-SIG-v1";
const LBL_MAPPING_SIG: &str = "OM-BRIDGE-MAPPING-SIG-v1";
const LBL_MAPPING_HASH: &str = "OM-BRIDGE-MAPPING-HASH-v1";
const PRINCIPAL_SERVICE: u64 = 2;
const PRINCIPAL_BRIDGE: u64 = 3;

pub(super) fn is_carriage_kind(kind: u64) -> bool {
    kind == K_CONTROL_HEAD || kind == K_INSTALLATION
}

/// A plaintext of kind 19 or 20: checked against the W4 registry (the only one that knows these kinds) and parsed with
/// exactly the `om.room.scope.v1` capability. Anything else is `None`.
pub(super) fn parse_carriage(plain: &[u8]) -> Option<events::Event> {
    om_codec::Registry::w4()
        .check("ConversationEvent", plain, false)
        .ok()?;
    let ev = events::parse_with(plain, Some(CAPABILITY))?;
    is_carriage_kind(ev.kind).then_some(ev)
}

pub(super) fn required_capabilities() -> V {
    V::A(vec![V::T(CAPABILITY.into())])
}

fn object_kind(object: u64) -> Option<ObjectKind> {
    match object {
        OBJECT_SERVICE => Some(ObjectKind::Service),
        OBJECT_BRIDGE => Some(ObjectKind::Bridge),
        _ => None,
    }
}

fn state_of(object: u64, body: &[u8]) -> Option<ServiceState> {
    match object {
        OBJECT_SERVICE => ServiceState::from_body(body).ok(),
        OBJECT_BRIDGE => crate::bridge_control::state_from_body(body).ok(),
        _ => None,
    }
}

/// The signed body and the signature entries of a `SignedEnvelope`.
fn envelope(signed: &[u8]) -> Option<(Vec<u8>, Vec<V>)> {
    let v = cbor::decode(signed).ok()?;
    let body = v.get(1).ok()?.b().ok()?.to_vec();
    let entries = v.get(2).ok()?.a().ok()?.to_vec();
    (!entries.is_empty() && entries.len() <= 16).then_some((body, entries))
}

fn open_reason(e: OpenError) -> &'static str {
    match e {
        OpenError::Malformed => "head_malformed",
        OpenError::UnverifiableController => "head_controller_unverifiable",
        OpenError::UnknownSigner => "head_unknown_controller",
        OpenError::BadSignature => "head_bad_signature",
        OpenError::DuplicateSigner => "head_duplicate_signer",
    }
}

fn control_reason(e: ControlError) -> &'static str {
    match e {
        ControlError::WrongService => "head_malformed",
        ControlError::MissingPrev => "head_missing_prev",
        ControlError::UnknownPrev => "head_unknown_prev",
        ControlError::BadVersion => "head_bad_version",
        ControlError::Threshold => "head_below_threshold",
        ControlError::SelfBootstrap => "head_self_bootstrap",
        ControlError::Rollback => "head_rolled_back",
        ControlError::Frozen => "head_forked_frozen",
        ControlError::EndpointResurrected => "head_endpoint_resurrected",
        ControlError::EndpointDeleted => "head_endpoint_deleted",
        ControlError::UnknownEndpoint => "head_unknown_endpoint",
    }
}

fn install_reason(e: InstallError) -> &'static str {
    match e {
        InstallError::MissingPrev => "installation_missing_prev",
        InstallError::UnknownPrev => "installation_unknown_prev",
        InstallError::BadVersion => "installation_bad_version",
        InstallError::Changed => "installation_changed",
        InstallError::Resurrected => "installation_resurrected",
        InstallError::Rollback => "installation_rolled_back",
    }
}

/// Accounts that signed a record: (through a Room device, as a controller).
type Signers = (BTreeSet<Vec<u8>>, BTreeSet<Vec<u8>>);

/// One accepted bridge mapping version.
struct Mapping {
    version: u64,
    hash: [u8; 32],
    revoked: bool,
    bridge: [u8; 32],
}

/// A Room's service and bridge state, rebuilt from its log.
#[derive(Default)]
struct RoomScope {
    /// (object, id) -> (chain, runtime time of the last accepted head)
    chains: BTreeMap<(u64, [u8; 32]), (ServiceChain, u64)>,
    installs: InstallationTable,
    mappings: BTreeMap<Vec<u8>, Vec<Mapping>>,
}

impl RoomScope {
    fn take(&mut self, r: &GroupScopeRec) -> Option<()> {
        let signed = unhex(&r.signed).ok()?;
        let (body, _) = envelope(&signed)?;
        match r.kind {
            K_CONTROL_HEAD => {
                let st = state_of(r.object, &body)?;
                let approvers: Vec<(u64, Vec<u8>)> = r
                    .approvers
                    .iter()
                    .filter_map(|a| Some((room_control::KIND_ACCOUNT, unhex(a).ok()?)))
                    .collect();
                let entry = self
                    .chains
                    .entry((r.object, st.service_id))
                    .or_insert_with(|| (ServiceChain::new(st.service_id), r.at_ms));
                entry.0.accept(st, &approvers).ok()?;
                entry.1 = r.at_ms;
            }
            _ if r.object == OBJECT_SERVICE => {
                self.installs
                    .accept(Installation::from_body(&body).ok()?)
                    .ok()?;
            }
            _ => {
                let m = mapping_of(&body)?;
                self.mappings.entry(m.0).or_default().push(m.1);
            }
        }
        Some(())
    }
}

fn rebuild(log: &[GroupScopeRec]) -> RoomScope {
    let mut s = RoomScope::default();
    for r in log {
        let _ = s.take(r);
    }
    s
}

fn uint(v: Option<&V>) -> Option<u64> {
    v?.u().ok()
}

fn digest(v: Option<&V>) -> Option<[u8; 32]> {
    v?.get(1).ok()?.b().ok()?.try_into().ok()
}

/// A `ServiceStateHead` or `BridgeStateHead`: (version, hash).
fn cited_head(v: Option<&V>) -> Option<(u64, [u8; 32])> {
    let v = v?;
    Some((uint(v.opt(0))?, digest(v.opt(1))?))
}

/// A `PrincipalRef` of kind account: its id.
fn account_ref(v: Option<&V>) -> Option<Vec<u8>> {
    let v = v?;
    (uint(v.opt(0))? == room_control::KIND_ACCOUNT)
        .then(|| v.get(1).ok()?.b().ok().map(<[u8]>::to_vec))?
}

/// A decoded `BridgeMapping` body: (mapping id, version record).
fn mapping_of(body: &[u8]) -> Option<(Vec<u8>, Mapping)> {
    om_codec::Registry::w4()
        .check_body("BridgeMapping", body)
        .ok()?;
    let v = cbor::decode(body).ok()?;
    Some((
        v.get(2).ok()?.b().ok()?.to_vec(),
        Mapping {
            version: uint(v.opt(10))?,
            hash: sig::ds_hash(LBL_MAPPING_HASH, body),
            revoked: uint(v.opt(13))? == 2,
            bridge: v.get(3).ok()?.b().ok()?.try_into().ok()?,
        },
    ))
}

/// One endpoint of a Room's service or bridge, as the accepted head lists it (ADR-0309 rule 4).
pub(super) struct HeadEndpoint {
    pub key: Vec<u8>,
    pub profile: u64,
    pub mode: u64,
    /// Active in every tip and revoked in none.
    pub usable: bool,
}

/// The two object kinds as principal kinds (object 1 service = principal 2, object 2 bridge = principal 3).
pub(super) fn principal_of(object: u64) -> Option<u64> {
    match object {
        OBJECT_SERVICE => Some(PRINCIPAL_SERVICE),
        OBJECT_BRIDGE => Some(PRINCIPAL_BRIDGE),
        _ => None,
    }
}

impl AppState {
    /// The endpoints of service or bridge `id` (principal kind 2 or 3) under the one accepted head this Room holds. No
    /// head, a forked or frozen object: refused, so no endpoint of it binds.
    pub(super) fn scope_head_endpoints(
        &self,
        conv: &[u8],
        kind: u64,
        id: &[u8],
    ) -> Result<BTreeMap<Vec<u8>, HeadEndpoint>, &'static str> {
        let object = match kind {
            PRINCIPAL_SERVICE => OBJECT_SERVICE,
            PRINCIPAL_BRIDGE => OBJECT_BRIDGE,
            _ => return Err("principal_kind_unsupported"),
        };
        let id: [u8; 32] = id.try_into().map_err(|_| "scope_head_missing")?;
        let log = self
            .group_scope_log
            .get(&h(conv))
            .map(Vec::as_slice)
            .unwrap_or_default();
        let rs = rebuild(log);
        let (chain, _) = rs.chains.get(&(object, id)).ok_or("scope_head_missing")?;
        if chain.is_frozen() {
            return Err("head_forked");
        }
        let head = chain.head().ok_or("head_forked")?;
        Ok(head
            .endpoints
            .iter()
            .map(|(k, e)| {
                (
                    k.clone(),
                    HeadEndpoint {
                        key: e.key.clone(),
                        profile: e.profile,
                        mode: e.mode,
                        usable: chain.endpoint_usable(k),
                    },
                )
            })
            .collect())
    }
}

impl AppState {
    /// A control head, checked without changing anything: `Ok(None)` for one already held.
    fn scope_check_head(
        &self,
        conv: &[u8],
        object: u64,
        signed: &[u8],
        accounts: &[ControllerAccount],
        at_ms: u64,
        device: &str,
    ) -> Result<Option<(GroupScopeRec, ControlOutcome)>, &'static str> {
        let kind = object_kind(object).ok_or("head_malformed")?;
        let opened =
            room_control::open_signed_state(kind, signed, accounts).map_err(open_reason)?;
        let log = self
            .group_scope_log
            .get(&h(conv))
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut rs = rebuild(log);
        let key = (object, opened.state.service_id);
        if !rs.chains.contains_key(&key) && rs.chains.len() >= MAX_HEADS {
            return Err("room_head_limit");
        }
        let chain = &mut rs
            .chains
            .entry(key)
            .or_insert_with(|| (ServiceChain::new(key.1), at_ms))
            .0;
        let outcome = chain
            .accept(opened.state, &opened.approvers)
            .map_err(control_reason)?;
        if outcome == ControlOutcome::Duplicate {
            return Ok(None);
        }
        if log.len() >= MAX_SCOPE_RECORDS {
            return Err("room_scope_full");
        }
        let rec = GroupScopeRec {
            kind: K_CONTROL_HEAD,
            object,
            signed: hex(signed),
            approvers: opened.approvers.iter().map(|a| hex(&a.1)).collect(),
            device: device.to_string(),
            at_ms,
        };
        Ok(Some((rec, outcome)))
    }

    /// Who signed `entries` over `body` under `label`: account ids from Room device signatures, and controller accounts
    /// (each must be a controller of `head`). Any signature that does not verify refuses the whole record.
    #[allow(clippy::too_many_arguments)]
    fn scope_signers(
        &self,
        conv: &[u8],
        label: &str,
        body: &[u8],
        entries: &[V],
        accounts: &[ControllerAccount],
        head: &ServiceState,
        device_role: bool,
    ) -> Result<Signers, &'static str> {
        let dir = self.group_dir(conv);
        let mut seen = BTreeSet::new();
        let (mut devices, mut controllers) = (BTreeSet::new(), BTreeSet::new());
        for e in entries {
            let signer: [u8; 16] = e
                .get(0)
                .and_then(|s| s.b())
                .ok()
                .and_then(|s| s.try_into().ok())
                .ok_or("record_malformed")?;
            let role = e
                .get(2)
                .and_then(|r| r.u())
                .map_err(|_| "record_malformed")?;
            let signature = e
                .get(3)
                .and_then(|s| s.b())
                .map_err(|_| "record_malformed")?;
            if e.get(1).and_then(|p| p.u()).ok() != Some(PROFILE_V1) || !seen.insert(signer) {
                return Err("record_malformed");
            }
            let (pk, account) = match role {
                ROLE_DEVICE if device_role => {
                    let rec = dir.get(&hex(&signer)).ok_or("record_unknown_signer")?;
                    (
                        unhex(&rec.pk).map_err(|_| "record_unknown_signer")?,
                        unhex(&rec.account).map_err(|_| "record_unknown_signer")?,
                    )
                }
                ROLE_CONTROLLER => {
                    let (a, cred) = room_control::controller_device(accounts, &signer)
                        .ok_or("record_unknown_signer")?;
                    let id = a.head.account_id.to_vec();
                    if !head
                        .controllers
                        .contains(&(room_control::KIND_ACCOUNT, id.clone()))
                    {
                        return Err("record_unknown_signer");
                    }
                    (cred.signing_pk.to_vec(), id)
                }
                _ => return Err("record_malformed"),
            };
            sig::verify(
                &pk,
                &ds_sig(label, PROFILE_V1, role, &signer, body),
                signature,
            )
            .map_err(|_| "record_bad_signature")?;
            if role == ROLE_DEVICE {
                devices.insert(account);
            } else {
                controllers.insert(account);
            }
        }
        Ok((devices, controllers))
    }

    /// An installation record (with the head it cites), checked without changing anything.
    #[allow(clippy::too_many_arguments)]
    fn scope_check_record(
        &self,
        conv: &[u8],
        object: u64,
        record: &[u8],
        head: Option<&[u8]>,
        accounts: &[ControllerAccount],
        at_ms: u64,
        device: &str,
    ) -> Result<Vec<GroupScopeRec>, &'static str> {
        let mut out = Vec::new();
        if let Some(signed) = head {
            match self.scope_check_head(conv, object, signed, accounts, at_ms, device)? {
                Some((_, ControlOutcome::Forked)) => return Err("head_forked"),
                Some((rec, _)) => out.push(rec),
                None => {}
            }
        }
        let mut log = self
            .group_scope_log
            .get(&h(conv))
            .cloned()
            .unwrap_or_default();
        log.extend(out.iter().cloned());
        if log
            .iter()
            .any(|r| r.kind == K_INSTALLATION && r.signed == hex(record))
        {
            return Ok(out);
        }
        if log.len() >= MAX_SCOPE_RECORDS {
            return Err("room_scope_full");
        }
        let mut rs = rebuild(&log);
        let (body, entries) = envelope(record).ok_or("record_malformed")?;
        let v = cbor::decode(&body).map_err(|_| "record_malformed")?;
        let g = self.group_state(conv).map_err(|_| "unknown_group")?;
        let holds_install = |account: &[u8]| {
            g.capabilities_of(&Principal::account(account.to_vec()))
                .contains(crate::service_room_member::INSTALL)
        };
        let admitted = |kind: u64, id: &[u8]| {
            g.membership
                .iter()
                .any(|m| m.principal.kind == kind && m.principal.id == id)
        };
        if object == OBJECT_SERVICE {
            let ins = Installation::from_body(&body).map_err(|_| "installation_malformed")?;
            if ins.scope != (SCOPE_ROOM, conv.to_vec()) {
                return Err("installation_wrong_room");
            }
            let (chain, _) = rs
                .chains
                .get(&(OBJECT_SERVICE, ins.service_id))
                .ok_or("installation_unknown_service")?;
            let current = chain.head().ok_or("head_forked")?;
            match cited_head(v.opt(13)) {
                None if ins.mode == MODE_FULL_MEMBER => return Err("installation_needs_head"),
                Some(c) if c != (current.version, current.hash) => {
                    return Err("installation_stale_head");
                }
                _ => {}
            }
            let (devices, _) = self.scope_signers(
                conv,
                LBL_INSTALLATION_SIG,
                &body,
                &entries,
                accounts,
                current,
                true,
            )?;
            let creator = account_ref(v.opt(10)).ok_or("installation_not_authorized")?;
            if !devices.contains(&creator) {
                return Err("installation_not_signed_by_creator");
            }
            let approver = account_ref(v.opt(9).and_then(|e| e.opt(0)))
                .ok_or("installation_not_authorized")?;
            if !holds_install(&creator) || !holds_install(&approver) {
                return Err("installation_not_authorized");
            }
            if ins.mode == MODE_FULL_MEMBER && !admitted(PRINCIPAL_SERVICE, &ins.service_id) {
                return Err("installation_without_member_admit");
            }
            rs.installs.accept(ins).map_err(install_reason)?;
        } else if object == OBJECT_BRIDGE {
            let (id, m) = mapping_of(&body).ok_or("mapping_malformed")?;
            let scope = v.opt(4).ok_or("mapping_malformed")?;
            if uint(scope.opt(0)) != Some(SCOPE_ROOM)
                || scope.get(1).and_then(|b| b.b()).ok() != Some(conv)
            {
                return Err("mapping_wrong_room");
            }
            let (chain, _) = rs
                .chains
                .get(&(OBJECT_BRIDGE, m.bridge))
                .ok_or("mapping_unknown_bridge")?;
            let current = chain.head().ok_or("head_forked")?;
            if cited_head(v.opt(14)) != Some((current.version, current.hash)) {
                return Err("mapping_stale_head");
            }
            let (_, controllers) = self.scope_signers(
                conv,
                LBL_MAPPING_SIG,
                &body,
                &entries,
                accounts,
                current,
                false,
            )?;
            if (controllers.len() as u64) < current.threshold {
                return Err("mapping_below_threshold");
            }
            // a bridge is always a full Room member (BridgeScopeRef): no mapping without its gateway's member admit
            if !admitted(PRINCIPAL_BRIDGE, &m.bridge) {
                return Err("mapping_without_member_admit");
            }
            let prev = rs.mappings.get(&id).and_then(|c| c.last());
            let prev_hash = digest(v.opt(11));
            match prev {
                None if m.version != 1 || prev_hash.is_some() => {
                    return Err("mapping_missing_prev");
                }
                Some(p) if prev_hash != Some(p.hash) || m.version != p.version + 1 => {
                    return Err("mapping_rolled_back");
                }
                Some(p) if p.revoked && !m.revoked => return Err("mapping_resurrected"),
                _ => {}
            }
        } else {
            return Err("record_malformed");
        }
        out.push(GroupScopeRec {
            kind: K_INSTALLATION,
            object,
            signed: hex(record),
            approvers: vec![],
            device: device.to_string(),
            at_ms,
        });
        Ok(out)
    }

    /// What an event of kind 19 or 20 would add to the Room's log: every check, no change.
    fn scope_check(
        &self,
        conv: &[u8],
        kind: u64,
        body: &V,
        at_ms: u64,
        device: &str,
    ) -> Result<(Vec<GroupScopeRec>, bool), &'static str> {
        let accounts = room_control::known_accounts(self);
        let object = uint(body.opt(0)).ok_or("unsupported_event")?;
        let bytes = |k| body.opt(k).and_then(|b| b.b().ok());
        let signed = bytes(1).ok_or("unsupported_event")?;
        if kind == K_CONTROL_HEAD {
            return match self.scope_check_head(conv, object, signed, &accounts, at_ms, device)? {
                None => Ok((vec![], false)),
                Some((rec, outcome)) => Ok((vec![rec], outcome == ControlOutcome::Forked)),
            };
        }
        let recs =
            self.scope_check_record(conv, object, signed, bytes(2), &accounts, at_ms, device)?;
        Ok((recs, false))
    }

    /// Apply an authenticated event of kind 19 or 20. The relaying member's identity adds no trust.
    pub(super) fn group_apply_carriage(
        &mut self,
        conv: &[u8],
        author: &Author,
        ev: &events::Event,
    ) -> Applied {
        let window = author.at_ms / 1000;
        let slot = self
            .group_scope_rate
            .entry((h(conv), author.device.clone()))
            .or_insert((window, 0));
        if slot.0 != window {
            *slot = (window, 0);
        }
        slot.1 += 1;
        if slot.1 > RATE_PER_SECOND {
            return Applied::Refused("scope_rate_limited");
        }
        match self.scope_check(conv, ev.kind, &ev.body, author.at_ms, &author.device) {
            Err(why) => Applied::Refused(why),
            Ok((recs, forked)) => {
                if recs.is_empty() {
                    return Applied::Nothing;
                }
                self.group_scope_log
                    .entry(h(conv))
                    .or_default()
                    .extend(recs);
                // a competing authority change is kept as evidence and freezes the object: no head is trusted
                if forked {
                    Applied::Refused("head_forked")
                } else {
                    Applied::Scope
                }
            }
        }
    }

    /// Send a control head (kind 19) into the Room after checking it here first.
    pub(super) fn group_publish_head(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        object: u8,
        signed: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let body = V::M(vec![
            (0, V::U(u64::from(object))),
            (1, V::B(signed.to_vec())),
        ]);
        self.group_emit_carriage(ctx, conv, K_CONTROL_HEAD, body, rep)
    }

    /// Announce an installation record (kind 20), with the head it cites, after checking it here first.
    pub(super) fn group_announce_record(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        object: u8,
        record: &[u8],
        head: Option<&[u8]>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let mut fields = vec![(0, V::U(u64::from(object))), (1, V::B(record.to_vec()))];
        if let Some(head) = head {
            fields.push((2, V::B(head.to_vec())));
        }
        self.group_emit_carriage(ctx, conv, K_INSTALLATION, V::M(fields), rep)
    }

    fn group_emit_carriage(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        kind: u64,
        body: V,
        rep: &mut GroupReply,
    ) -> R<()> {
        // refused here, before anything leaves: the other members would refuse it the same way
        let me = h(ctx.engine.device_id());
        match self.scope_check(conv, kind, &body, ctx.now_ms, &me) {
            Err(why) => return err(why),
            Ok((recs, _)) if recs.is_empty() => return err("already_known"),
            Ok(_) => {}
        }
        let g = self.group_post_check(conv, &ctx.my_account, &[])?;
        self.group_emit_with_extensions(ctx, conv, kind, body, None, &g, rep)
    }

    /// The Room's services and bridges as its log shows them.
    pub(super) fn group_scope(&self, conv: &[u8]) -> Vec<GroupScopeView> {
        let Some(log) = self.group_scope_log.get(&h(conv)) else {
            return Vec::new();
        };
        let rs = rebuild(log);
        rs.chains
            .iter()
            .map(|((object, id), (chain, at))| {
                let usable = chain
                    .head()
                    .map(|hd| {
                        hd.endpoints
                            .keys()
                            .filter(|e| chain.endpoint_usable(e))
                            .count()
                    })
                    .unwrap_or(0);
                let records = if *object == OBJECT_SERVICE {
                    rs.installs
                        .active(id, &(SCOPE_ROOM, conv.to_vec()))
                        .into_iter()
                        .map(|i| (hex(&i.incarnation), i.version))
                        .collect()
                } else {
                    rs.mappings
                        .iter()
                        .filter_map(|(mid, c)| c.last().map(|m| (mid, m)))
                        .filter(|(_, m)| m.bridge == *id && !m.revoked)
                        .map(|(mid, m)| (hex(mid), m.version))
                        .collect()
                };
                GroupScopeView {
                    object: if *object == OBJECT_SERVICE {
                        "service"
                    } else {
                        "bridge"
                    },
                    id: hex(id),
                    head_version: chain.head().map(|hd| hd.version),
                    frozen: chain.is_frozen(),
                    usable_endpoints: usable,
                    observed_at_ms: *at,
                    records,
                }
            })
            .collect()
    }
}
