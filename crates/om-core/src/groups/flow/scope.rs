// SPDX-License-Identifier: MPL-2.0
//! Room service and bridge control heads and installation records carried in the Room itself (ADR-0303 slice 3, wire
//! ADR-0307: `ConversationEvent` kinds 19 and 20). Feature `services` (both release modules, ADR-0448).
//!
//! The member who relays an event adds no trust to it. A control head is trusted only after every controller signature
//! resolves to an active control device of an account Core already holds (ours or a contact's) and the per-object
//! [`ServiceChain`] takes it (rollback refused, a competing authority change freezes the object). An installation record
//! is kept only if it names this Room, cites the object's current head, is signed by its creator's Room device, its
//! creator and approver held `room.install_service` when they sent it (for one that came with a Welcome, on the word of
//! whoever let this device in, ADR-0463), and a full-member service has its member admit in the Room's
//! `GroupControlState`. Everything accepted is logged per Room (`group_scope_log`) and the reducers are rebuilt from that
//! log, so a restart or a second device lands on the same state. Signatures are checked once, at acceptance; a replay
//! trusts the log, which only this device writes.
//!
//! A ServiceID or BridgeID is random, not derived from its first control state, so two different first states can
//! claim one id. The first one seen does not simply win (AI crypto review note N9-1, 2026-12-12). A head carried by a
//! member who holds the object's protected capability (`room.install_service`, `room.add_bridge`), which ADR-0309
//! rule 3 already has the admitter publish before the admit, binds the id to that head's chain, even when another
//! member carried a different first state before it; so does the first installation or mapping the Room accepts.
//! Before the id is bound, a member without that capability can carry a first state only while the id has none.
//! Once bound, only the bound chain takes heads and records.

use super::*;
use crate::crypto::PROFILE_V1;
use crate::crypto::sig::{self, ROLE_CONTROLLER, ROLE_DEVICE, ds_sig};
use crate::groups::bot_card;
use crate::room_control::{self, ControllerAccount, ObjectKind, OpenError};
use crate::service_control::{
    ControlError, ControlOutcome, InstallError, Installation, InstallationTable, LBL_CONTROL_HASH,
    REVOKED, ServiceChain, ServiceState,
};

pub(super) const K_CONTROL_HEAD: u64 = 19;
pub(super) const K_INSTALLATION: u64 = 20;
/// The `required_capabilities` entry both kinds carry (ADR-0307 rule 4).
pub(crate) const CAPABILITY: &str = "om.room.scope.v1";
/// Distinct services and bridges whose heads one Room keeps (ADR-0303 rule 7).
pub(super) const MAX_HEADS: usize = 64;
/// Accepted heads and records kept per Room; past it new ones are refused.
pub(super) const MAX_SCOPE_RECORDS: usize = 512;
/// Chains with different first states kept for one id: an unbound one and the chain a binding head starts.
pub(super) const MAX_ORIGINS: usize = 2;
/// Scope events taken from one sending device per second (ADR-0303 rule 7).
pub(super) const RATE_PER_SECOND: u32 = 8;
pub(super) const OBJECT_SERVICE: u64 = 1;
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

/// One chain of control states for an id, with the runtime time of its last accepted head.
type Origin = (ServiceChain, u64);

/// Why no chain fits a record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pick {
    /// No chain for the id.
    Unknown,
    /// The record cites a head that is not any chain's current head.
    Stale,
    /// Chains with different first states exist and the record cites none.
    NeedsHead,
}

/// A Room's service and bridge state, rebuilt from its log.
#[derive(Default)]
struct RoomScope {
    /// (object, id) -> the chains grown from each distinct first state, in the order they were first seen
    chains: BTreeMap<(u64, [u8; 32]), Vec<Origin>>,
    /// (object, id) -> the first state the Room's first accepted record bound the id to
    bound: BTreeMap<(u64, [u8; 32]), [u8; 32]>,
    installs: InstallationTable,
    /// Installation hash -> who made it, and the memberships they and the service held then (hex): it stands on both
    /// (ADR-0463)
    creators: BTreeMap<[u8; 32], (String, String, String)>,
    mappings: BTreeMap<Vec<u8>, Vec<Mapping>>,
}

impl RoomScope {
    /// Accept a control head into the chain it belongs to: a first state starts its own chain, a later state joins
    /// the chain that holds its predecessor. `binder`: the carrier holds the object's protected capability. Before the
    /// id is bound, only a binder may start a second chain; once bound, only the bound chain takes heads. A binder's
    /// head binds an unbound id, even when it is already held (`Ok(true)` then: worth recording).
    fn accept_head(
        &mut self,
        object: u64,
        st: ServiceState,
        approvers: &[(u64, Vec<u8>)],
        at_ms: u64,
        binder: bool,
    ) -> Result<(ControlOutcome, bool), &'static str> {
        let key = (object, st.service_id);
        let bound = self.bound.get(&key).copied();
        let hash = st.hash;
        let origins = self.chains.entry(key).or_default();
        let found = match st.prev {
            None => origins.iter().position(|o| o.0.holds(&st.hash)),
            Some(p) => origins.iter().position(|o| o.0.holds(&p)),
        };
        let at = match (found, st.prev) {
            (Some(i), _) => i,
            (None, Some(_)) => {
                if origins.is_empty() {
                    self.chains.remove(&key);
                }
                return Err(control_reason(ControlError::UnknownPrev));
            }
            (None, None) if bound.is_some() => return Err("head_other_origin"),
            (None, None) if !origins.is_empty() && !binder => return Err("head_other_origin"),
            (None, None) if origins.len() >= MAX_ORIGINS => return Err("head_too_many_origins"),
            (None, None) => {
                origins.push((ServiceChain::new(st.service_id), at_ms));
                origins.len() - 1
            }
        };
        if bound.is_some_and(|g| origins[at].0.genesis().is_some_and(|og| og != g)) {
            return Err("head_other_origin");
        }
        let o = &mut origins[at];
        let out = match o.0.accept(st, approvers) {
            Ok(out) => out,
            Err(e) => {
                if o.0.genesis().is_none() {
                    origins.remove(at);
                    if origins.is_empty() {
                        self.chains.remove(&key);
                    }
                }
                return Err(control_reason(e));
            }
        };
        o.1 = at_ms;
        let binds = binder && bound.is_none();
        if binds {
            let g = o.0.genesis();
            debug_assert!(o.0.holds(&hash));
            if let Some(g) = g {
                self.bound.insert(key, g);
            }
        }
        Ok((out, binds))
    }

    /// The chain a record for `(object, id)` must use: the bound one once a record has bound the id; before that, the
    /// one whose current head the record cites, or the only one when it cites none.
    fn select(
        &self,
        object: u64,
        id: &[u8; 32],
        cited: Option<(u64, [u8; 32])>,
    ) -> Result<&Origin, Pick> {
        let origins = self
            .chains
            .get(&(object, *id))
            .filter(|o| !o.is_empty())
            .ok_or(Pick::Unknown)?;
        if let Some(g) = self.bound.get(&(object, *id)) {
            return origins
                .iter()
                .find(|o| o.0.genesis() == Some(*g))
                .ok_or(Pick::Unknown);
        }
        match cited {
            Some(c) => origins
                .iter()
                .find(|o| o.0.head().is_some_and(|h| (h.version, h.hash) == c))
                .ok_or(Pick::Stale),
            None if origins.len() == 1 => Ok(&origins[0]),
            None => Err(Pick::NeedsHead),
        }
    }

    /// Bind `(object, id)` to the chain a just-accepted record used, if it is not bound yet.
    fn bind(&mut self, object: u64, id: [u8; 32], cited: Option<(u64, [u8; 32])>) {
        if self.bound.contains_key(&(object, id)) {
            return;
        }
        if let Some(g) = self
            .select(object, &id, cited)
            .ok()
            .and_then(|o| o.0.genesis())
        {
            self.bound.insert((object, id), g);
        }
    }

    /// The chain shown for `(object, id)`: the bound one, else the first seen. `contested` when the id has chains
    /// with different first states and no record has chosen one yet.
    fn shown(&self, object: u64, id: &[u8; 32]) -> Option<(&Origin, bool)> {
        let origins = self.chains.get(&(object, *id))?;
        match self.bound.get(&(object, *id)) {
            Some(g) => origins
                .iter()
                .find(|o| o.0.genesis() == Some(*g))
                .map(|o| (o, false)),
            None => origins.first().map(|o| (o, origins.len() > 1)),
        }
    }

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
                self.accept_head(r.object, st, &approvers, r.at_ms, r.binds)
                    .ok()?;
            }
            _ if r.object == OBJECT_SERVICE => {
                let ins = Installation::from_body(&body).ok()?;
                let id = ins.service_id;
                let hash = ins.hash;
                self.installs.accept(ins).ok()?;
                self.creators.insert(
                    hash,
                    (
                        r.creator.clone(),
                        r.creator_incarnation.clone(),
                        r.service_incarnation.clone(),
                    ),
                );
                let v = cbor::decode(&body).ok()?;
                self.bind(OBJECT_SERVICE, id, cited_head(v.opt(13)));
            }
            _ => {
                let m = mapping_of(&body)?;
                let bridge = m.1.bridge;
                self.mappings.entry(m.0).or_default().push(m.1);
                let v = cbor::decode(&body).ok()?;
                self.bind(OBJECT_BRIDGE, bridge, cited_head(v.opt(14)));
            }
        }
        Some(())
    }

    /// The full-member installations of `service` that stand: live, and made by somebody who has been a member of `g`
    /// ever since, as the service has (ADR-0463). Whoever left and came back holds a new membership, so theirs do not
    /// stand again; nor does what was approved before a bot was removed and added again.
    fn standing(&self, g: &GroupState, service: &[u8; 32]) -> Vec<&Installation> {
        let holds = |kind: u64, id: &str, incarnation: &str| {
            g.membership.iter().any(|m| {
                m.principal.kind == kind
                    && h(&m.principal.id) == id
                    && h(&m.incarnation) == incarnation
            })
        };
        (self.installs)
            .active(service, &(SCOPE_ROOM, g.conversation_id.clone()))
            .into_iter()
            .filter(|i| i.mode == MODE_FULL_MEMBER)
            .filter(|i| {
                self.creators
                    .get(&i.hash)
                    .is_some_and(|(account, at, bot)| {
                        holds(crate::groups::PRINCIPAL_ACCOUNT, account, at)
                            && holds(PRINCIPAL_SERVICE, &h(service), bot)
                    })
            })
            .collect()
    }
}

fn rebuild(log: &[GroupScopeRec]) -> RoomScope {
    let mut s = RoomScope::default();
    for r in log {
        let _ = s.take(r);
    }
    s
}

/// The service a head or an installation is about.
pub(super) fn record_service(kind: u64, object: u64, signed: &[u8]) -> Option<Vec<u8>> {
    if object != OBJECT_SERVICE {
        return None;
    }
    let (body, _) = envelope(signed)?;
    let v = cbor::decode(&body).ok()?;
    let key = if kind == K_CONTROL_HEAD { 2 } else { 3 };
    Some(v.get(key).ok()?.b().ok()?.to_vec())
}

/// The name the head of `hash` gives its service or bridge (profile key 8.0), when it shows as written.
fn head_name(log: &[GroupScopeRec], hash: &[u8; 32]) -> Option<String> {
    log.iter()
        .filter(|r| r.kind == K_CONTROL_HEAD && r.object == OBJECT_SERVICE)
        .find_map(|r| {
            let (body, _) = envelope(&unhex(&r.signed).ok()?)?;
            if &sig::ds_hash(LBL_CONTROL_HASH, &body) != hash {
                return None;
            }
            let v = cbor::decode(&body).ok()?;
            bot_card::shown_name(v.get(8).ok()?.get(0).ok()?.t().ok()?)
        })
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
    /// Whether a standing full-member installation of `service` in this Room grants `capability`.
    pub(super) fn scope_installation_allows(
        &self,
        conv: &[u8],
        service: &[u8; 32],
        capability: &str,
    ) -> bool {
        let (Some(log), Ok(g)) = (self.group_scope_log.get(&h(conv)), self.group_state(conv))
        else {
            return false;
        };
        rebuild(log)
            .standing(&g, service)
            .iter()
            .any(|i| i.capabilities.iter().any(|c| c == capability))
    }

    /// The bots of `g` that are paused: members without a standing installation (ADR-0463). They keep their place in the
    /// encryption and are sent its Commits, but nobody's messages.
    fn group_paused_bots(&self, g: &GroupState) -> BTreeSet<Vec<u8>> {
        let mut bots = (g.membership.iter())
            .filter(|m| m.principal.kind == PRINCIPAL_SERVICE)
            .map(|m| m.principal.id.clone())
            .peekable();
        if bots.peek().is_none() {
            return BTreeSet::new();
        }
        let log = (self.group_scope_log.get(&h(&g.conversation_id)))
            .map(Vec::as_slice)
            .unwrap_or_default();
        let rs = rebuild(log);
        bots.filter(|id| {
            <[u8; 32]>::try_from(id.as_slice()).map_or(true, |id| rs.standing(g, &id).is_empty())
        })
        .collect()
    }

    /// The endpoints (hex) of a Room's paused bots, which no message goes to (ADR-0463). Without the group's state none
    /// can be told apart, so every service endpoint counts.
    pub(in crate::groups) fn group_paused_endpoints(&self, conv_hex: &str) -> BTreeSet<String> {
        let Some(dir) = self.group_scope_members.get(conv_hex) else {
            return BTreeSet::new();
        };
        let paused = (unhex(conv_hex).ok())
            .and_then(|conv| self.group_state(&conv).ok())
            .map(|g| self.group_paused_bots(&g));
        dir.iter()
            .filter(|(_, e)| e.kind == PRINCIPAL_SERVICE)
            .filter(|(_, e)| {
                (paused.as_ref())
                    .is_none_or(|p| unhex(&e.principal).is_ok_and(|id| p.contains(&id)))
            })
            .map(|(device, _)| device.clone())
            .collect()
    }

    /// The installations (exact signed bytes, hex) of a Room that stand, for whoever joins it next (ADR-0463).
    pub(super) fn scope_standing_records(&self, g: &GroupState) -> BTreeSet<String> {
        let Some(log) = self.group_scope_log.get(&h(&g.conversation_id)) else {
            return BTreeSet::new();
        };
        let rs = rebuild(log);
        log.iter()
            .filter(|r| r.kind == K_INSTALLATION && r.object == OBJECT_SERVICE)
            .filter(|r| {
                (unhex(&r.signed).ok())
                    .and_then(|signed| envelope(&signed))
                    .and_then(|(body, _)| Installation::from_body(&body).ok())
                    .is_some_and(|i| {
                        rs.standing(g, &i.service_id)
                            .iter()
                            .any(|s| s.incarnation == i.incarnation)
                    })
            })
            .map(|r| r.signed.clone())
            .collect()
    }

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
        let ((chain, _), contested) = rs.shown(object, &id).ok_or("scope_head_missing")?;
        if contested {
            return Err("head_contested");
        }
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
    /// `binder`: the carrying member holds the object's protected capability, so the head can bind the id.
    #[allow(clippy::too_many_arguments)]
    fn scope_check_head(
        &self,
        conv: &[u8],
        object: u64,
        signed: &[u8],
        accounts: &[ControllerAccount],
        at_ms: u64,
        device: &str,
        binder: bool,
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
        let (outcome, binds) =
            rs.accept_head(object, opened.state, &opened.approvers, at_ms, binder)?;
        if outcome == ControlOutcome::Duplicate && !binds {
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
            binds,
            ..Default::default()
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

    /// An installation record (with the head it cites), checked without changing anything. `sender`: the account that
    /// sent it into the group, `None` for one that came with a Welcome.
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
        binder: bool,
        sender: Option<&[u8]>,
    ) -> Result<Vec<GroupScopeRec>, &'static str> {
        let mut out = Vec::new();
        if let Some(signed) = head {
            match self.scope_check_head(conv, object, signed, accounts, at_ms, device, binder)? {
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
        // Judged as it was when it was sent (ADR-0121 rule 1): a lost role does not undo it (ADR-0463). A newcomer cannot
        // know who held the role then, and takes that from whoever let them in, like the group's state.
        let holds_install = |account: &[u8]| {
            sender.is_none_or(|s| binder && s == account)
                || g.capabilities_of(&Principal::account(account.to_vec()))
                    .contains(crate::service_room_member::INSTALL)
        };
        let admitted = |kind: u64, id: &[u8]| {
            g.membership
                .iter()
                .any(|m| m.principal.kind == kind && m.principal.id == id)
        };
        let (mut creator_hex, mut creator_incarnation) = (String::new(), String::new());
        let mut service_incarnation = String::new();
        if object == OBJECT_SERVICE {
            let ins = Installation::from_body(&body).map_err(|_| "installation_malformed")?;
            if ins.scope != (SCOPE_ROOM, conv.to_vec()) {
                return Err("installation_wrong_room");
            }
            let cited = cited_head(v.opt(13));
            if cited.is_none() && ins.mode == MODE_FULL_MEMBER {
                return Err("installation_needs_head");
            }
            let (chain, _) =
                rs.select(OBJECT_SERVICE, &ins.service_id, cited)
                    .map_err(|e| match e {
                        Pick::Unknown => "installation_unknown_service",
                        Pick::Stale => "installation_stale_head",
                        Pick::NeedsHead => "installation_needs_head",
                    })?;
            let current = chain.head().ok_or("head_forked")?;
            match cited {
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
            service_incarnation = (g.membership.iter())
                .find(|m| m.principal.kind == PRINCIPAL_SERVICE && m.principal.id == ins.service_id)
                .map(|m| h(&m.incarnation))
                .unwrap_or_default();
            rs.installs.accept(ins).map_err(install_reason)?;
            // It stands for as long as this membership of its creator, and this one of the bot, does (ADR-0463).
            creator_incarnation = g
                .member(&Principal::account(creator.clone()))
                .map(|m| h(&m.incarnation))
                .ok_or("installation_not_authorized")?;
            creator_hex = h(&creator);
        } else if object == OBJECT_BRIDGE {
            let (id, m) = mapping_of(&body).ok_or("mapping_malformed")?;
            let scope = v.opt(4).ok_or("mapping_malformed")?;
            if uint(scope.opt(0)) != Some(SCOPE_ROOM)
                || scope.get(1).and_then(|b| b.b()).ok() != Some(conv)
            {
                return Err("mapping_wrong_room");
            }
            let cited = cited_head(v.opt(14)).ok_or("mapping_stale_head")?;
            let (chain, _) =
                rs.select(OBJECT_BRIDGE, &m.bridge, Some(cited))
                    .map_err(|e| match e {
                        Pick::Stale | Pick::NeedsHead => "mapping_stale_head",
                        Pick::Unknown => "mapping_unknown_bridge",
                    })?;
            let current = chain.head().ok_or("head_forked")?;
            if cited != (current.version, current.hash) {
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
            binds: false,
            creator: creator_hex,
            creator_incarnation,
            service_incarnation,
        });
        Ok(out)
    }

    /// What an event of kind 19 or 20 would add to the Room's log: every check, no change.
    #[allow(clippy::too_many_arguments)]
    fn scope_check(
        &self,
        conv: &[u8],
        kind: u64,
        body: &V,
        at_ms: u64,
        device: &str,
        sender: &[u8],
        caps: &BTreeSet<String>,
    ) -> Result<(Vec<GroupScopeRec>, bool), &'static str> {
        let mut accounts = room_control::known_accounts(self);
        // A member whose account this device knows only from the Room (ADR-0189 1.4(c)) controls a service too
        // (ADR-0445): a group member need not be the bot owner's contact to check the bot.
        accounts.extend(room_control::pinned_accounts(self, &h(conv)));
        let object = uint(body.opt(0)).ok_or("unsupported_event")?;
        let bytes = |k| body.opt(k).and_then(|b| b.b().ok());
        let signed = bytes(1).ok_or("unsupported_event")?;
        let binder = caps.contains(match object {
            OBJECT_SERVICE => crate::service_room_member::INSTALL,
            _ => crate::bridge_room::ADD_BRIDGE,
        });
        if kind == K_CONTROL_HEAD {
            return match self
                .scope_check_head(conv, object, signed, &accounts, at_ms, device, binder)?
            {
                None => Ok((vec![], false)),
                Some((rec, outcome)) => Ok((vec![rec], outcome == ControlOutcome::Forked)),
            };
        }
        let recs = self.scope_check_record(
            conv,
            object,
            signed,
            bytes(2),
            &accounts,
            at_ms,
            device,
            binder,
            Some(sender),
        )?;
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
        let Ok(sender) = unhex(&author.account) else {
            return Applied::Refused("record_malformed");
        };
        match self.scope_check(
            conv,
            ev.kind,
            &ev.body,
            author.at_ms,
            &author.device,
            &sender,
            &author.caps,
        ) {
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

    /// Take one head or installation that came with a Welcome: the checks of one sent into the group (ADR-0447). The
    /// member who let this person in vouches that the group bound the id.
    pub(super) fn group_scope_take(
        &mut self,
        conv: &[u8],
        kind: u64,
        object: u64,
        signed: &[u8],
        accounts: &[ControllerAccount],
        at_ms: u64,
    ) {
        let recs = if kind == K_CONTROL_HEAD {
            self.scope_check_head(conv, object, signed, accounts, at_ms, "", true)
                .map(|r| r.into_iter().map(|(rec, _)| rec).collect::<Vec<_>>())
        } else {
            self.scope_check_record(conv, object, signed, None, accounts, at_ms, "", true, None)
        };
        if let Ok(recs) = recs {
            self.group_scope_log
                .entry(h(conv))
                .or_default()
                .extend(recs);
        }
    }

    /// The head a service's endpoint is gone under: revoked in any accepted state, or no longer listed as active by the
    /// one head (ADR-0309 rule 9). `None` while it may stay, and while the chain is forked or contested.
    pub(in crate::groups) fn group_scope_gone(
        &self,
        conv: &[u8],
        service: &[u8],
        endpoint: &[u8],
    ) -> Option<(u64, [u8; 32])> {
        let id: [u8; 32] = service.try_into().ok()?;
        let rs = rebuild(self.group_scope_log.get(&h(conv))?);
        let ((chain, _), contested) = rs.shown(OBJECT_SERVICE, &id)?;
        if contested {
            return None;
        }
        let head = chain.head()?;
        let gone = chain.is_revoked(endpoint)
            || head
                .endpoints
                .get(endpoint)
                .is_none_or(|e| e.state != crate::service_control::ACTIVE);
        gone.then_some((head.version, head.hash))
    }

    /// Say the head `hash` again, ahead of a Commit that rests on it: a member who lacked it would refuse the Commit.
    /// Members who hold it change nothing.
    pub(super) fn group_scope_say_head(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        hash: &[u8; 32],
        rep: &mut GroupReply,
    ) -> R<()> {
        let signed = self
            .group_scope_log
            .get(&h(conv))
            .into_iter()
            .flatten()
            .filter(|r| r.kind == K_CONTROL_HEAD && r.object == OBJECT_SERVICE)
            .filter_map(|r| unhex(&r.signed).ok())
            .find(|signed| {
                envelope(signed)
                    .is_some_and(|(body, _)| &sig::ds_hash(LBL_CONTROL_HASH, &body) == hash)
            })
            .ok_or(GroupError("scope_head_missing"))?;
        let body = V::M(vec![(0, V::U(OBJECT_SERVICE)), (1, V::B(signed))]);
        // Not the check a message passes: it refuses while a withdrawn endpoint is in the group. This carries nothing of
        // anyone's, only the bot's own head, which the endpoint that reads it has no secret in.
        let g = self.group_state(conv)?;
        self.group_emit_with_extensions(ctx, conv, K_CONTROL_HEAD, body, None, &g, None, rep)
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
        let caps = self
            .group_state(conv)
            .map(|g| g.capabilities_of(&Principal::account(ctx.my_account.to_vec())))
            .unwrap_or_default();
        match self.scope_check(conv, kind, &body, ctx.now_ms, &me, &ctx.my_account, &caps) {
            Err(why) => return err(why),
            Ok((recs, _)) if recs.is_empty() => return err("already_known"),
            Ok(_) => {}
        }
        let g = self.group_post_check(conv, &ctx.my_account, &[])?;
        self.group_emit_with_extensions(ctx, conv, kind, body, None, &g, None, rep)
    }

    /// Adds the bot a link names (ADR-0446): signs its head with this account, which controls it from here on, and
    /// admits it. The installation follows once the admit is accepted.
    pub(super) fn group_add_bot(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        link: &str,
        blob: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let now_s = ctx.now_ms / 1000;
        let card = bot_card::BotLink::parse(link)?.open(blob, now_s)?;
        let me = ctx.engine.device_id().to_vec();
        let my_dev: [u8; 16] = me
            .as_slice()
            .try_into()
            .map_err(|_| GroupError("malformed"))?;
        // Only a control device can sign for the account (ADR-0446).
        let accounts = room_control::known_accounts(self);
        if room_control::controller_device(&accounts, &my_dev)
            .is_none_or(|(a, _)| a.head.account_id.as_slice() != ctx.my_account)
        {
            return err("bot_needs_main_device");
        }
        let who = Principal {
            kind: PRINCIPAL_SERVICE,
            id: card.service_id.to_vec(),
        };
        if self.group_state(conv)?.member(&who).is_some() {
            return err("already_member");
        }
        let body = bot_card::control_head(&card, &ctx.my_account);
        let head = sig::ds_hash(LBL_CONTROL_HASH, &body);
        match self.group_service_head(conv, &card.service_id) {
            Some(known) if known == head => {}
            // The same service with other keys or another owner: an added bot never takes over an earlier one.
            Some(_) => return err("bot_changed"),
            None => {
                let mut rnd = [0u8; 32];
                ctx.rng.fill_bytes(&mut rnd);
                let signature = ctx.signer.sign_with(
                    &sig::ds_sig(
                        room_control::LBL_SERVICE_SIG,
                        PROFILE_V1,
                        sig::ROLE_CONTROLLER,
                        &my_dev,
                        &body,
                    ),
                    rnd,
                );
                let signed = sig::envelope(
                    body,
                    vec![sig::signature_entry(
                        &my_dev,
                        PROFILE_V1,
                        sig::ROLE_CONTROLLER,
                        signature,
                    )],
                );
                self.group_publish_head(ctx, conv, OBJECT_SERVICE as u8, &signed, rep)?;
            }
        }
        let intent = self.group_admit_scope(
            ctx,
            conv,
            OBJECT_SERVICE as u8,
            &card.service_id,
            std::slice::from_ref(&card.key_package),
            std::slice::from_ref(&card.route),
            rep,
        )?;
        if let Some(p) = self.group_scope_pending.get_mut(&intent) {
            p.install = Some(GroupBotInstall {
                head: h(&head),
                card: h(&card.hash()),
            });
        }
        Ok(())
    }

    /// Withdraws the bot's keys (ADR-0447): signs, as its controller, the next head with every endpoint revoked. Each
    /// member's Core then takes the bot's leaf out; it stays on the roster until somebody who may removes it.
    pub(super) fn group_withdraw_bot_key(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        service: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let service: [u8; 32] = service.try_into().map_err(|_| GroupError("malformed"))?;
        let me = ctx.engine.device_id().to_vec();
        let my_dev: [u8; 16] = me
            .as_slice()
            .try_into()
            .map_err(|_| GroupError("malformed"))?;
        let log = (self.group_scope_log.get(&h(conv))).ok_or(GroupError("scope_head_missing"))?;
        let rs = rebuild(log);
        let head = (rs.shown(OBJECT_SERVICE, &service))
            .and_then(|((chain, _), _)| chain.head())
            .ok_or(GroupError("scope_head_missing"))?;
        let who = (crate::groups::PRINCIPAL_ACCOUNT, ctx.my_account.to_vec());
        // A head that needs more than one controller cannot be advanced from one device.
        if !head.controllers.contains(&who) || head.threshold > 1 {
            return err("not_authorized");
        }
        let accounts = room_control::known_accounts(self);
        if room_control::controller_device(&accounts, &my_dev)
            .is_none_or(|(a, _)| a.head.account_id.as_slice() != ctx.my_account)
        {
            return err("bot_needs_main_device");
        }
        if head.endpoints.values().all(|e| e.state == REVOKED) {
            return err("already_known");
        }
        let prev = log
            .iter()
            .filter(|r| r.kind == K_CONTROL_HEAD && r.object == OBJECT_SERVICE)
            .filter_map(|r| unhex(&r.signed).ok())
            .filter_map(|signed| envelope(&signed).map(|(body, _)| body))
            .find(|body| sig::ds_hash(LBL_CONTROL_HASH, body) == head.hash)
            .ok_or(GroupError("scope_head_missing"))?;
        let body = bot_card::withdrawal_head(&prev, &head.hash)?;
        let mut rnd = [0u8; 32];
        ctx.rng.fill_bytes(&mut rnd);
        let signature = ctx.signer.sign_with(
            &sig::ds_sig(
                room_control::LBL_SERVICE_SIG,
                PROFILE_V1,
                sig::ROLE_CONTROLLER,
                &my_dev,
                &body,
            ),
            rnd,
        );
        let signed = sig::envelope(
            body,
            vec![sig::signature_entry(
                &my_dev,
                PROFILE_V1,
                sig::ROLE_CONTROLLER,
                signature,
            )],
        );
        self.group_publish_head(ctx, conv, OBJECT_SERVICE as u8, &signed, rep)
    }

    /// The hash of the service's one current head in this group, if it holds one.
    fn group_service_head(&self, conv: &[u8], service: &[u8; 32]) -> Option<[u8; 32]> {
        let log = self.group_scope_log.get(&h(conv))?;
        let rs = rebuild(log);
        let ((chain, _), _) = rs.shown(OBJECT_SERVICE, service)?;
        chain.head().map(|s| s.hash)
    }

    /// Approves a paused bot again (ADR-0463): a new installation by this person, who answers for the bot from here on.
    /// Everybody's app takes it, so what is said after it reaches the bot; what was said while it was paused does not.
    pub(super) fn group_approve_bot(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        service: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let service: [u8; 32] = service.try_into().map_err(|_| GroupError("malformed"))?;
        let g = self.group_state(conv)?;
        if !g
            .capabilities_of(&Principal::account(ctx.my_account.to_vec()))
            .contains(crate::service_room_member::INSTALL)
        {
            return err("not_authorized");
        }
        let who = Principal {
            kind: PRINCIPAL_SERVICE,
            id: service.to_vec(),
        };
        if g.member(&who).is_none() {
            return err("not_a_member");
        }
        if !self.group_paused_bots(&g).contains(service.as_slice()) {
            return err("already_known");
        }
        let head = self
            .group_service_head(conv, &service)
            .ok_or(GroupError("scope_head_missing"))?;
        // What was approved when it was added (the card), where this device holds that record; else the head itself.
        let approved = (self.group_scope_log.get(&h(conv)).into_iter().flatten())
            .rev()
            .filter(|r| r.kind == K_INSTALLATION && r.object == OBJECT_SERVICE)
            .filter_map(|r| envelope(&unhex(&r.signed).ok()?))
            .filter_map(|(body, _)| cbor::decode(&body).ok())
            .find(|v| v.opt(3).and_then(|s| s.b().ok()) == Some(service.as_slice()))
            .and_then(|v| digest(v.opt(9)?.opt(1)))
            .unwrap_or(head);
        self.group_sign_installation(ctx, conv, &service, &head, &approved, rep)
    }

    /// Lets an added bot read and post (ADR-0446). A refusal here leaves it paused, which the group shows.
    pub(super) fn group_bot_install(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        who: &Principal,
        bot: &GroupBotInstall,
        rep: &mut GroupReply,
    ) {
        let (Some(service), Ok(head), Ok(card)) = (
            <[u8; 32]>::try_from(who.id.as_slice()).ok(),
            un(&bot.head),
            un(&bot.card),
        ) else {
            return;
        };
        let (Ok(head), Ok(card)) = (<[u8; 32]>::try_from(head), <[u8; 32]>::try_from(card)) else {
            return;
        };
        let _ = self.group_sign_installation(ctx, conv, &service, &head, &card, rep);
    }

    /// Signs a new installation of `service` as this device and announces it to the group.
    fn group_sign_installation(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        service: &[u8; 32],
        head: &[u8; 32],
        approved: &[u8; 32],
        rep: &mut GroupReply,
    ) -> R<()> {
        let mut incarnation = [0u8; 16];
        ctx.rng.fill_bytes(&mut incarnation);
        let device =
            <[u8; 16]>::try_from(ctx.engine.device_id()).map_err(|_| GroupError("malformed"))?;
        let body =
            bot_card::installation(conv, service, &ctx.my_account, &incarnation, head, approved);
        let mut rnd = [0u8; 32];
        ctx.rng.fill_bytes(&mut rnd);
        let signature = ctx.signer.sign_with(
            &sig::ds_sig(
                LBL_INSTALLATION_SIG,
                PROFILE_V1,
                sig::ROLE_DEVICE,
                &device,
                &body,
            ),
            rnd,
        );
        let record = sig::envelope(
            body,
            vec![sig::signature_entry(
                &device,
                PROFILE_V1,
                sig::ROLE_DEVICE,
                signature,
            )],
        );
        self.group_announce_record(ctx, conv, OBJECT_SERVICE as u8, &record, None, rep)
    }

    /// The Room's services and bridges as its log shows them.
    pub(super) fn group_scope(&self, conv: &[u8], account: &str) -> Vec<GroupScopeView> {
        let Some(log) = self.group_scope_log.get(&h(conv)) else {
            return Vec::new();
        };
        let rs = rebuild(log);
        let g = self.group_state(conv).ok();
        let paused = (g.as_ref())
            .map(|g| self.group_paused_bots(g))
            .unwrap_or_default();
        let may_approve = g.as_ref().is_some_and(|g| {
            unhex(account).is_ok_and(|a| {
                g.capabilities_of(&Principal::account(a))
                    .contains(crate::service_room_member::INSTALL)
            })
        });
        rs.chains
            .keys()
            .filter_map(|(object, id)| {
                let ((chain, at), contested) = rs.shown(*object, id)?;
                Some((object, id, chain, at, contested))
            })
            .map(|(object, id, chain, at, contested)| {
                let usable = chain
                    .head()
                    .map(|hd| {
                        hd.endpoints
                            .keys()
                            .filter(|e| chain.endpoint_usable(e))
                            .count()
                    })
                    .unwrap_or(0);
                let posts = *object == OBJECT_SERVICE
                    && (g.iter().flat_map(|g| rs.standing(g, id)))
                        .any(|i| i.capabilities.iter().any(|c| c == "message.send"));
                let name = chain.head().and_then(|hd| head_name(log, &hd.hash));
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
                    // two different first states and no record chose one: show it as unusable until one does
                    frozen: chain.is_frozen() || contested,
                    usable_endpoints: if contested { 0 } else { usable },
                    observed_at_ms: *at,
                    records,
                    name,
                    posts,
                    paused: *object == OBJECT_SERVICE && paused.contains(id.as_slice()),
                    can_approve: may_approve
                        && *object == OBJECT_SERVICE
                        && paused.contains(id.as_slice()),
                    mine: *object == OBJECT_SERVICE
                        && chain.head().is_some_and(|hd| {
                            hd.controllers.iter().any(|(kind, id)| {
                                *kind == crate::groups::PRINCIPAL_ACCOUNT && hex(id) == account
                            })
                        }),
                }
            })
            .collect()
    }
}
