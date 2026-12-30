// SPDX-License-Identifier: MPL-2.0
//! Operation 3 of the controller exchange: another main device votes for a new safety code (ADR-0227 section 2,
//! ADR-0231, ADR-0236, ADR-0240, ADR-0244). GATED by `recovery-replace-quorum`, which a `production` build refuses until
//! the sign-off those ADRs ask for (ADR-0459).
//!
//! Order: the origin stages the code and the person confirms it is stored; the private link carries the candidate hash;
//! the origin's signed preflight carries the candidate; the people compare the digits; the other device votes; the origin
//! adds its own vote and adopts. Only the anchored-parent mode of ADR-0244 is built: the other device votes on top of the
//! parent it already verified itself, and never claims to have checked that parent's own signatures again.

use super::ceremony::{CEREMONY_TTL_MS, MAX_MSG, chain_head, open_msg_ad};
use super::controller_change::{PREFIX, binding, reply_binding, transcript};
use super::recovery_rotate::replacement_candidate;
use super::recovery_watch::{committed_key, live};
use super::*;
use crate::api::ReplaceCodeView;
use crate::crypto::binding::Credential;
use crate::crypto::link_ceremony::CeremonyKeys;
use crate::crypto::recovery_approval as ra;
use crate::crypto::sig::{self, ROLE_CONTROLLER, ROLE_DEVICE, ds_sig};
use crate::recovery::{RecoveryPolicy, STATE_ON};
use crate::state::{PendingRecovery, ReplaceVote};
use std::collections::{BTreeMap, BTreeSet};

/// Reserved by ADR-0236 section 4; registered when the gate opens.
const LBL_PREFLIGHT: &str = "OM-CONTROLLER-OP3-PREFLIGHT-SIG-v1";
const LBL_REQUEST: &str = "OM-CONTROLLER-OP3-REQUEST-PROOF-SIG-v1";
const OPERATION: u64 = 3;
const KIND_PREFLIGHT: u64 = 3;
const PROPOSAL_VERSION: u64 = 2;
const MAX_CREDENTIALS: usize = 18;
/// Array head, kind, the two byte string heads and the signature around a proposal.
const PREFLIGHT_OVERHEAD: usize = sig::SIG_LEN + 16;

type CredentialKey = ([u8; 16], [u8; 32]);

/// The two parties and the parent they both hold.
struct Parties<'a> {
    head: &'a Acs,
    /// The exact signed bytes of `head`.
    signed: &'a [u8],
    creds: &'a [Vec<u8>],
    origin: [u8; 16],
    target: [u8; 16],
}

pub(super) struct ReplaceLink {
    origin: [u8; 16],
    offer: ra::Offer,
    child_hash: [u8; 32],
}

/// Both are main devices of this parent, and one other vote is what it asks for.
fn eligible(head: &Acs, origin: &[u8; 16], target: &[u8; 16]) -> bool {
    origin != target
        && live(head, origin)
        && live(head, target)
        && control::majority(head.control.len()) == 2
        && !control::safety_frozen(head)
}

pub(super) fn keys(c: &ControllerChange, head: &Acs) -> Option<(CeremonyKeys, Vec<u8>)> {
    let replace = c.replace.as_ref()?;
    let (origin, target) = (h16(&c.origin).ok()?, h16(&c.target).ok()?);
    if c.parent != hex(&head.hash()) || !eligible(head, &origin, &target) {
        return None;
    }
    let child_hash = h32(&replace.child_hash).ok()?;
    transcript(c, binding(head, OPERATION, &origin, &target, &child_hash)?)
}

pub(super) fn link(origin: &str, token: &str, child_hash: &str) -> String {
    format!("{PREFIX}{OPERATION}/{origin}/{token}/{child_hash}")
}

/// `om:controller-change/3/<origin>/<offer token>/<candidate hash>` and nothing else (ADR-0236 section 1).
pub(super) fn parse_link(text: &str) -> Option<ReplaceLink> {
    let text = text.trim();
    if text.len() > PREFIX.len() + 35 + ra::MAX_OFFER_TOKEN + 65 {
        return None;
    }
    let parts: Vec<&str> = text.strip_prefix(PREFIX)?.split('/').collect();
    let ["3", origin, token, child_hash] = parts.as_slice() else {
        return None;
    };
    let carrier = format!("{}{token}", ra::OFFER_PREFIX);
    let offer = ra::decode_offer(&carrier).ok()?;
    let (id, hash) = (h16(origin).ok()?, h32(child_hash).ok()?);
    // One spelling only: lower case, no other form of the token.
    if hex(&id) != *origin || hex(&hash) != *child_hash || ra::encode_offer(&offer)? != carrier {
        return None;
    }
    Some(ReplaceLink {
        origin: id,
        offer,
        child_hash: hash,
    })
}

/// The devices whose controller signature `signed` carries.
fn signers_of(signed: &[u8]) -> Option<BTreeSet<[u8; 16]>> {
    let v = cbor::decode(signed).ok()?;
    let mut out = BTreeSet::new();
    for entry in v.get(2).ok()?.a().ok()? {
        // A recovery signature is the account's, not a device's (ADR-0245).
        if entry.get(2).ok()?.u().ok()? == ROLE_CONTROLLER {
            out.insert(entry.get(0).ok()?.b().ok()?.try_into().ok()?);
        }
    }
    Some(out)
}

fn committed_digest(state: &Acs, id: &[u8; 16]) -> Option<[u8; 32]> {
    state
        .credentials
        .iter()
        .find(|(d, _)| d == id)
        .map(|(_, hash)| *hash)
}

/// Key 10: the parent's signers by the credentials its predecessor committed to, and both parties by the parent's own
/// (ADR-0240). `predecessor` is `None` only for a first state. `None` when any of them is not held here.
fn evidence(p: &Parties, predecessor: Option<&Acs>) -> Option<Vec<Vec<u8>>> {
    let authority = match (p.head.previous, predecessor) {
        (None, None) => p.head,
        (Some(hash), Some(q)) if q.hash() == hash => q,
        _ => return None,
    };
    let mut wanted: BTreeSet<CredentialKey> = BTreeSet::new();
    for id in signers_of(p.signed)? {
        wanted.insert((id, committed_digest(authority, &id)?));
    }
    for id in [p.origin, p.target] {
        wanted.insert((id, committed_digest(p.head, &id)?));
    }
    let held: BTreeMap<CredentialKey, &Vec<u8>> = p
        .creds
        .iter()
        .filter_map(|c| {
            Credential::from_body(c)
                .ok()
                .map(|parsed| ((parsed.device_id, parsed.hash()), c))
        })
        .collect();
    wanted
        .iter()
        .map(|key| held.get(key).map(|c| (*c).clone()))
        .collect()
}

/// The main devices of the parent with their credential digests, sorted by device.
fn controller_refs(head: &Acs) -> Option<V> {
    let refs: Option<Vec<V>> = head
        .control
        .iter()
        .filter(|id| live(head, id))
        .map(|id| {
            Some(V::A(vec![
                V::B(id.to_vec()),
                V::B(committed_digest(head, id)?.to_vec()),
            ]))
        })
        .collect();
    refs.map(V::A)
}

fn proposal(
    p: &Parties,
    child: &Acs,
    policy: &RecoveryPolicy,
    parent_policy: &RecoveryPolicy,
    credentials: Vec<Vec<u8>>,
) -> Option<Vec<u8>> {
    if !(2..=MAX_CREDENTIALS).contains(&credentials.len()) {
        return None;
    }
    Some(cbor::encode(&V::M(vec![
        (0, V::U(PROPOSAL_VERSION)),
        (1, V::B(p.signed.to_vec())),
        (2, V::B(child.body())),
        (3, V::B(policy.body())),
        (4, V::B(p.head.hash().to_vec())),
        (5, V::B(child.hash().to_vec())),
        (6, V::U(parent_policy.epoch())),
        (7, V::U(policy.epoch())),
        (8, controller_refs(p.head)?),
        (9, V::B(parent_policy.body())),
        (10, V::A(credentials.into_iter().map(V::B).collect())),
    ])))
}

fn preflight_input(id: &[u8; 32], proposal: &[u8], origin: &[u8; 16]) -> Vec<u8> {
    let body = cbor::encode(&V::A(vec![
        V::B(id.to_vec()),
        V::B(crypto::sha256(&[proposal]).to_vec()),
    ]));
    ds_sig(LBL_PREFLIGHT, PROFILE_V1, ROLE_CONTROLLER, origin, &body)
}

fn request_input(id: &[u8; 32], preflight: &[u8], vote: &[u8], target: &[u8; 16]) -> Vec<u8> {
    let body = cbor::encode(&V::A(vec![
        V::B(id.to_vec()),
        V::B(crypto::sha256(&[preflight]).to_vec()),
        V::B(crypto::sha256(&[vote]).to_vec()),
    ]));
    ds_sig(LBL_REQUEST, PROFILE_V1, ROLE_DEVICE, target, &body)
}

/// Decode, refusing any second spelling of the same value.
fn canonical(bytes: &[u8]) -> Option<V> {
    let v = cbor::decode(bytes).ok()?;
    (cbor::encode(&v) == bytes).then_some(v)
}

/// The proposal inside a preflight, not checked.
fn proposal_of(preflight: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    if preflight.len() > MAX_MSG {
        return None;
    }
    let V::A(fields) = canonical(preflight)? else {
        return None;
    };
    let [V::U(KIND_PREFLIGHT), V::B(proposal), V::B(signature)] = fields.as_slice() else {
        return None;
    };
    Some((proposal.clone(), signature.clone()))
}

/// Check the origin's preflight against the parent THIS device verified. Every rule fails closed.
fn verify_preflight(
    p: &Parties,
    id: &[u8; 32],
    child_hash: &[u8; 32],
    preflight: &[u8],
) -> Option<Acs> {
    let (raw, signature) = proposal_of(preflight)?;
    let pk = committed_key(p.head, p.creds, &p.origin)?;
    sig::verify(&pk, &preflight_input(id, &raw, &p.origin), &signature).ok()?;
    let v = canonical(&raw)?;
    if !v.m().ok()?.iter().map(|(k, _)| *k).eq(0..=10)
        || v.get(0).ok()?.u().ok()? != PROPOSAL_VERSION
    {
        return None;
    }
    let bytes = |k: u64| v.get(k).ok().and_then(|x| x.b().ok());
    // The parent is the one held here, byte for byte; what was sent never chooses it.
    if bytes(1)? != p.signed || bytes(4)? != p.head.hash() {
        return None;
    }
    let policy_of = |k: u64| {
        let raw = bytes(k)?;
        RecoveryPolicy::from_body(raw)
            .ok()
            .filter(|policy| policy.body() == raw)
    };
    let (policy, parent_policy) = (policy_of(3)?, policy_of(9)?);
    if p.head.recovery_commitment != Some(parent_policy.hash())
        || policy.state != STATE_ON
        || parent_policy.epoch().checked_add(1) != Some(policy.epoch())
        || v.get(6).ok()?.u().ok()? != parent_policy.epoch()
        || v.get(7).ok()?.u().ok()? != policy.epoch()
    {
        return None;
    }
    // The child is the parent with this policy and nothing else.
    let child = replacement_candidate(p.head, &policy)?;
    if bytes(2)? != child.body() || bytes(5)? != child.hash() || child.hash() != *child_hash {
        return None;
    }
    if *v.get(8).ok()? != controller_refs(p.head)? {
        return None;
    }
    // Key 10. Earlier credentials of the parent's signers are carried but prove nothing here (ADR-0244 mode 1).
    let list = v.get(10).ok()?.a().ok()?;
    if !(2..=MAX_CREDENTIALS).contains(&list.len()) {
        return None;
    }
    let signers = signers_of(p.signed)?;
    let mut parties = BTreeSet::from([
        (p.origin, committed_digest(p.head, &p.origin)?),
        (p.target, committed_digest(p.head, &p.target)?),
    ]);
    let mut last: Option<CredentialKey> = None;
    for item in list {
        let raw = item.b().ok()?;
        let c = Credential::from_body(raw).ok()?;
        let key = (c.device_id, c.hash());
        let party = parties.remove(&key);
        if c.body() != raw
            || c.account_id != p.head.account_id
            || last.is_some_and(|l| l >= key)
            || !(party || signers.contains(&c.device_id))
        {
            return None;
        }
        last = Some(key);
    }
    parties.is_empty().then_some(child)
}

/// Check the other device's vote: one signature, by that device, on exactly the staged child. Returns the signed child.
fn verify_vote(
    p: &Parties,
    id: &[u8; 32],
    child: &[u8],
    preflight: &[u8],
    request: &[u8],
) -> Option<Vec<u8>> {
    let V::A(fields) = canonical(request)? else {
        return None;
    };
    let [V::U(1), V::B(signature), V::B(vote), V::Null, V::B(digest)] = fields.as_slice() else {
        return None;
    };
    if *digest != crypto::sha256(&[preflight]) {
        return None;
    }
    let pk = committed_key(p.head, p.creds, &p.target)?;
    sig::verify(
        &pk,
        &request_input(id, preflight, vote, &p.target),
        signature,
    )
    .ok()?;
    canonical(vote)?;
    let (_, body, signers) = control::open_signed(vote, p.creds, Some(p.head)).ok()?;
    (body == child && signers == BTreeSet::from([p.target])).then(|| vote.clone())
}

/// The same signed state with its signatures in signer order, the one form both devices keep (ADR-0231 section 5).
fn sorted_signatures(signed: &[u8]) -> Option<Vec<u8>> {
    let v = cbor::decode(signed).ok()?;
    let mut entries = BTreeMap::new();
    for entry in v.get(2).ok()?.a().ok()? {
        entries.insert(entry.get(0).ok()?.b().ok()?.to_vec(), entry.clone());
    }
    Some(sig::envelope(
        v.get(1).ok()?.b().ok()?.to_vec(),
        entries.into_values().collect(),
    ))
}

/// What both people decide on, once this device has it.
pub(super) fn view(c: &ControllerChange) -> Option<ReplaceCodeView> {
    let preflight = unhex(c.replace.as_ref()?.preflight.as_deref()?).ok()?;
    let v = cbor::decode(&proposal_of(&preflight)?.0).ok()?;
    let policy = |k: u64| RecoveryPolicy::from_body(v.get(k).ok()?.b().ok()?).ok();
    let (new, old) = (policy(3)?, policy(9)?);
    let parent = chain_head(v.get(1).ok()?.b().ok()?)?;
    Some(ReplaceCodeView {
        parent_generation: parent.generation,
        parent_fingerprint: hex(&parent.hash()[..8]),
        parent_epoch: old.epoch(),
        epoch: new.epoch(),
        parent_delay_seconds: old.delay_seconds,
        delay_seconds: new.delay_seconds,
    })
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// Another main device could give the one vote that is missing.
    pub(super) fn can_ask_for_vote(&self, head: &Acs) -> bool {
        self.st.device.as_ref().is_some_and(|d| {
            head.control
                .iter()
                .any(|other| eligible(head, &d.device_id, other))
        }) && self.committed_recovery_epoch(head).flatten().is_some()
    }

    fn drop_staged_code(&mut self) {
        self.st.app.pending_recovery = None;
        self.st.app.recovery_key = None;
    }

    /// The person stored the new code. Alone it changes nothing when a second vote is needed; `None` when it is not.
    pub(super) fn confirm_custody_before_vote(&mut self, op: &str) -> Option<OutcomeClass> {
        let pending = self
            .st
            .app
            .pending_recovery
            .clone()
            .filter(|p| p.key_operation_id == op && p.required_votes == 2)?;
        Some(match self.staged_now(&pending) {
            Err(reason) => {
                self.drop_staged_code();
                OutcomeClass::Rejected { reason }
            }
            Ok(_) => {
                self.st.app.recovery_key = None;
                if let Some(p) = self.st.app.pending_recovery.as_mut() {
                    p.custody_confirmed = true;
                }
                OutcomeClass::NeedsUserAction {
                    action: UserActionCode::AuthorizeWithDevice,
                }
            }
        })
    }

    /// The current head and the staged child on it.
    fn staged_now(&self, pending: &PendingRecovery) -> Result<(Acs, Acs), RejectReason> {
        let (head, ..) = self.acs_head().ok_or(RejectReason::StaleState)?;
        let me = self.st.device.as_ref().ok_or(RejectReason::StaleState)?;
        let child = self.staged_child(pending, &head, &me.device_id)?;
        Ok((head, child))
    }

    pub(super) fn offer_recovery_replacement(
        &mut self,
        op: &OperationId,
        target: &str,
    ) -> OutcomeClass {
        let rej = |reason| OutcomeClass::Rejected { reason };
        let Some(pending) = self
            .st
            .app
            .pending_recovery
            .clone()
            .filter(|p| p.custody_confirmed)
        else {
            return rej(RejectReason::NotFound);
        };
        let (head, child) = match self.staged_now(&pending) {
            Ok(found) => found,
            Err(reason) => {
                // Kept while it can still be used: only a changed parent ends it (ADR-0227 section 2).
                if reason == RejectReason::StaleState {
                    self.drop_staged_code();
                }
                return rej(reason);
            }
        };
        let (Some(me), Ok(target)) = (self.st.device.as_ref().map(|d| d.device_id), h16(target))
        else {
            return rej(RejectReason::Invalid);
        };
        if !eligible(&head, &me, &target) {
            return rej(RejectReason::Unauthorized);
        }
        // Said before anyone is asked to vote: evidence that is missing here or does not fit (ADR-0236 section 2).
        match self.replacement_proposal(&pending, &me, &target) {
            None => return rej(RejectReason::Unsupported),
            Some(p) if p.len() + PREFLIGHT_OVERHEAD > MAX_MSG => {
                return rej(RejectReason::TooLarge);
            }
            Some(_) => {}
        }
        self.open_controller_offer(
            op,
            ControllerChange {
                target: hex(&target),
                parent: hex(&head.hash()),
                child: hex(&child.body()),
                replace: Some(ReplaceVote {
                    child_hash: hex(&child.hash()),
                    preflight: None,
                }),
                ..ControllerChange::default()
            },
        )
    }

    fn replacement_proposal(
        &self,
        pending: &PendingRecovery,
        origin: &[u8; 16],
        target: &[u8; 16],
    ) -> Option<Vec<u8>> {
        let (head, chain, creds) = self.acs_head()?;
        let policy = RecoveryPolicy::from_body(&unhex(&pending.policy).ok()?).ok()?;
        let held = unhex(self.st.app.recovery_policy.as_deref()?).ok()?;
        let parent_policy = RecoveryPolicy::from_body(&held)
            .ok()
            .filter(|p| head.recovery_commitment == Some(p.hash()))?;
        let p = Parties {
            head: &head,
            signed: chain.last()?,
            creds: &creds,
            origin: *origin,
            target: *target,
        };
        let predecessor = chain.iter().rev().nth(1).and_then(|s| chain_head(s));
        let credentials = evidence(&p, predecessor.as_ref())?;
        let child = replacement_candidate(&head, &policy)?;
        proposal(&p, &child, &policy, &parent_policy, credentials)
    }

    /// The response queue is open: sign the preflight and queue it. The exact sealed bytes are committed with this
    /// state, so a retry sends the same ones.
    pub(super) fn send_replace_preflight(&mut self) -> Option<()> {
        let c = self.st.app.controller_change.clone()?;
        let pending = self.st.app.pending_recovery.clone().filter(|p| {
            p.custody_confirmed && p.child_hash == c.replace.as_ref().map_or("", |r| &r.child_hash)
        })?;
        if c.expires_at <= self.now_ms || c.b_recv.is_empty() {
            return None;
        }
        let (head, _) = self.staged_now(&pending).ok()?;
        let (keys, _) = keys(&c, &head)?;
        let (origin, target) = (h16(&c.origin).ok()?, h16(&c.target).ok()?);
        let proposal = self.replacement_proposal(&pending, &origin, &target)?;
        let signature = self.st.device.as_ref()?.signer.sign_with(
            &preflight_input(&keys.id, &proposal, &origin),
            arr32(self.rng),
        );
        let pt = cbor::encode(&V::A(vec![
            V::U(KIND_PREFLIGHT),
            V::B(proposal),
            V::B(signature),
        ]));
        if pt.len() > MAX_MSG {
            return None;
        }
        let sealed =
            self.seal_msg_ad(&keys, ra::ROLE_RESP, &pt, c.expires_at / 1000, ra::aead_ad)?;
        let cap = unhex(c.response_cap.as_deref()?).ok()?;
        self.st
            .app
            .controller_change
            .as_mut()?
            .replace
            .as_mut()?
            .preflight = Some(hex(&pt));
        self.deposit_ceremony(&c.operation_id, &cap, &c.relay_uri, sealed, false);
        Some(())
    }

    pub(super) fn join_recovery_replacement(
        &mut self,
        op: &OperationId,
        link: ReplaceLink,
    ) -> OutcomeClass {
        let rej = |reason| OutcomeClass::Rejected { reason };
        let ReplaceLink {
            origin,
            offer,
            child_hash,
        } = link;
        let expiry = u64::from(offer.expiry_s) * 1000;
        if expiry <= self.now_ms || expiry > self.now_ms + CEREMONY_TTL_MS + 60_000 {
            return rej(RejectReason::Expired);
        }
        let (Some((head, ..)), Some(me)) = (
            self.acs_head(),
            self.st.device.as_ref().map(|d| d.device_id),
        ) else {
            return rej(RejectReason::StaleState);
        };
        if !eligible(&head, &origin, &me) {
            return rej(RejectReason::Unauthorized);
        }
        if self.replacement_blocked(&head) {
            return rej(RejectReason::Conflict);
        }
        self.st.app.controller_change = Some(ControllerChange {
            operation_id: op.clone(),
            expires_at: expiry,
            secret: hex(&offer.secret).into(),
            a_cap: hex(&offer.a_cap).into(),
            b_recv: hex(&offer.b_recv).into(),
            mailbox: hex(&ra::mailbox(&offer.b_recv)),
            relay_uri: offer.uri,
            origin: hex(&origin),
            target: hex(&me),
            parent: hex(&head.hash()),
            replace: Some(ReplaceVote {
                child_hash: hex(&child_hash),
                preflight: None,
            }),
            ..ControllerChange::default()
        });
        OutcomeClass::Committed
    }

    /// Mail for operation 3. False only for a possible final reply, which the shared path checks.
    pub(super) fn recovery_replacement_mail(
        &mut self,
        c: &ControllerChange,
        parent: &Acs,
        creds: &[Vec<u8>],
        keys: &CeremonyKeys,
        bytes: &[u8],
    ) -> bool {
        if c.response_cap.is_none() && c.confirmed {
            return false;
        }
        let Some(replace) = c.replace.as_ref() else {
            return false;
        };
        // Before a vote or a countersignature, anything that would end the exchange ends it here too.
        if self.replacement_blocked(parent) {
            return true;
        }
        let Some((origin, target)) = h16(&c.origin).ok().zip(h16(&c.target).ok()) else {
            return true;
        };
        let Some(signed) = self.st.app.acs_chain.last().and_then(|s| unhex(s).ok()) else {
            return true;
        };
        let p = Parties {
            head: parent,
            signed: &signed,
            creds,
            origin,
            target,
        };
        if c.response_cap.is_some() {
            if c.request.is_none()
                && let Some(preflight) = replace.preflight.as_deref().and_then(|x| unhex(x).ok())
                && let Ok(child) = unhex(&c.child)
                && let Some(pt) = open_msg_ad(keys, ra::ROLE_REQ, bytes, ra::aead_ad)
                && verify_vote(&p, &keys.id, &child, &preflight, &pt).is_some()
                && let Some(live) = self.st.app.controller_change.as_mut()
            {
                live.request = Some(hex(&pt));
            }
        } else if replace.preflight.is_none()
            && let Ok(child_hash) = h32(&replace.child_hash)
            && let Some(pt) = open_msg_ad(keys, ra::ROLE_RESP, bytes, ra::aead_ad)
            && let Some(proposed) = verify_preflight(&p, &keys.id, &child_hash, &pt)
            && let Some(live) = self.st.app.controller_change.as_mut()
        {
            live.child = hex(&proposed.body());
            if let Some(r) = live.replace.as_mut() {
                r.preflight = Some(hex(&pt));
            }
        }
        true
    }

    /// The person compared the digits. The other device votes; the origin then adds its vote and adopts.
    pub(super) fn confirm_recovery_replacement(
        &mut self,
        c: &ControllerChange,
        head: &Acs,
        creds: &[Vec<u8>],
        keys: &CeremonyKeys,
    ) -> Result<(), RejectReason> {
        use RejectReason::*;
        if self.replacement_blocked(head) {
            return Err(Conflict);
        }
        let replace = c.replace.as_ref().ok_or(StaleState)?;
        let preflight =
            unhex(replace.preflight.as_deref().ok_or(StaleState)?).map_err(|_| IntegrityFailure)?;
        let signed = self
            .st
            .app
            .acs_chain
            .last()
            .and_then(|s| unhex(s).ok())
            .ok_or(StaleState)?;
        let p = Parties {
            head,
            signed: &signed,
            creds,
            origin: h16(&c.origin).map_err(|_| Invalid)?,
            target: h16(&c.target).map_err(|_| Invalid)?,
        };
        let me = self.st.device.as_ref().ok_or(StaleState)?.device_id;
        if c.response_cap.is_none() {
            let child_hash = h32(&replace.child_hash).map_err(|_| Invalid)?;
            let proposed = verify_preflight(&p, &keys.id, &child_hash, &preflight)
                .filter(|_| me == p.target)
                .ok_or(IntegrityFailure)?;
            let body = proposed.body();
            let dev = self.st.device.as_ref().ok_or(StaleState)?;
            let vote = control::sign_acs(&body, &[(&me, &dev.signer)], self.rng);
            let signature = dev.signer.sign_with(
                &request_input(&keys.id, &preflight, &vote, &me),
                arr32(self.rng),
            );
            let pt = cbor::encode(&V::A(vec![
                V::U(1),
                V::B(signature),
                V::B(vote),
                V::Null,
                V::B(crypto::sha256(&[&preflight]).to_vec()),
            ]));
            let sealed = self
                .seal_msg_ad(keys, ra::ROLE_REQ, &pt, c.expires_at / 1000, ra::aead_ad)
                .ok_or(TooLarge)?;
            let cap = unhex(&c.a_cap).map_err(|_| IntegrityFailure)?;
            if let Some(live) = self.st.app.controller_change.as_mut() {
                live.confirmed = true;
                live.request = Some(hex(&pt));
            }
            self.deposit_ceremony(&c.operation_id, &cap, &c.relay_uri, sealed, false);
            return Ok(());
        }
        let raw = unhex(c.request.as_deref().ok_or(StaleState)?).map_err(|_| IntegrityFailure)?;
        let pending = self
            .st
            .app
            .pending_recovery
            .clone()
            .filter(|p| p.custody_confirmed && p.child_hash == replace.child_hash)
            .ok_or(StaleState)?;
        let staged = self.staged_child(&pending, head, &me)?;
        let vote = verify_vote(&p, &keys.id, &staged.body(), &preflight, &raw)
            .filter(|_| me == p.origin)
            .ok_or(IntegrityFailure)?;
        let dev = self.st.device.as_ref().ok_or(StaleState)?;
        let signed = control::cosign_acs(&vote, &me, &dev.signer, self.rng)
            .ok()
            .and_then(|signed| sorted_signatures(&signed))
            .ok_or(IntegrityFailure)?;
        let child = control::verify_successor(head, &signed, creds).map_err(|_| Unauthorized)?;
        let reply = cbor::encode(&V::A(vec![V::U(2), V::B(signed.clone()), V::Null]));
        let proof = reply_binding("reply", &keys.id, &raw, &crypto::sha256(&[&reply]));
        let signature = dev.signer.sign_with(&proof, arr32(self.rng));
        let pt = cbor::encode(&V::A(vec![V::B(reply), V::B(signature)]));
        let sealed = self
            .seal_msg_ad(keys, ra::ROLE_RESP, &pt, c.expires_at / 1000, ra::aead_ad)
            .ok_or(TooLarge)?;
        let cap =
            unhex(c.response_cap.as_deref().ok_or(StaleState)?).map_err(|_| IntegrityFailure)?;
        self.deposit_ceremony(&c.operation_id, &cap, &c.relay_uri, sealed, true);
        self.st.app.controller_change = None;
        self.drop_staged_code();
        self.adopt_recovery_replacement(head, &child, &signed, pending);
        Ok(())
    }

    /// The other device adopted the child: keep the policy body it verified. The kit follows over the session (ADR-0451).
    pub(super) fn keep_replaced_policy(&mut self, c: &ControllerChange) {
        let policy = c
            .replace
            .as_ref()
            .and_then(|r| unhex(r.preflight.as_deref()?).ok())
            .and_then(|pt| cbor::decode(&proposal_of(&pt)?.0).ok())
            .and_then(|v| v.get(3).ok()?.b().ok().map(hex));
        if policy.is_some() {
            self.st.app.recovery_policy = policy;
        }
    }
}

#[cfg(test)]
mod tests {
    //! The goldens of ADR-0236 and ADR-0240, made by the Python encoder and checked by the prototype codec
    //! (verification/prototypes/recovery-extension-wire). Core is a separate implementation of the same bytes.
    use super::*;

    struct Golden {
        head: Acs,
        predecessor: Option<Acs>,
        signed: Vec<u8>,
        creds: Vec<Vec<u8>>,
        link: String,
        id: [u8; 32],
        v: serde_json::Value,
    }

    fn golden(version: u8, name: &str) -> Golden {
        let path = format!(
            "{}/../../verification/vectors/recovery-extension-v{version}.json",
            env!("CARGO_MANIFEST_DIR")
        );
        let all: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let v = all[name].clone();
        let field = |k: &str| unhex(v[k].as_str().unwrap()).unwrap();
        let proposal = cbor::decode(&field("proposal")).unwrap();
        let signed = proposal.get(1).unwrap().b().unwrap().to_vec();
        Golden {
            head: chain_head(&signed).unwrap(),
            predecessor: v["predecessor"]
                .as_str()
                .map(|q| chain_head(&unhex(q).unwrap()).unwrap()),
            signed,
            creds: proposal
                .get(10)
                .unwrap()
                .a()
                .unwrap()
                .iter()
                .map(|c| c.b().unwrap().to_vec())
                .collect(),
            link: v["link"].as_str().unwrap().into(),
            id: field("ceremony_id").try_into().unwrap(),
            v,
        }
    }

    impl Golden {
        fn bytes(&self, k: &str) -> Vec<u8> {
            unhex(self.v[k].as_str().unwrap()).unwrap()
        }
        fn parties(&self) -> Parties<'_> {
            Parties {
                head: &self.head,
                signed: &self.signed,
                creds: &self.creds,
                origin: [0x22; 16],
                target: [0x33; 16],
            }
        }
        fn change(&self) -> ControllerChange {
            let l = parse_link(&self.link).unwrap();
            ControllerChange {
                expires_at: u64::from(l.offer.expiry_s) * 1000,
                secret: hex(&l.offer.secret).into(),
                a_cap: hex(&l.offer.a_cap).into(),
                b_recv: hex(&l.offer.b_recv).into(),
                relay_uri: l.offer.uri,
                origin: hex(&l.origin),
                target: hex(&[0x33; 16]),
                parent: hex(&self.head.hash()),
                replace: Some(ReplaceVote {
                    child_hash: hex(&l.child_hash),
                    preflight: None,
                }),
                ..ControllerChange::default()
            }
        }
        fn child_hash(&self) -> [u8; 32] {
            parse_link(&self.link).unwrap().child_hash
        }
    }

    #[test]
    fn core_reads_and_writes_the_golden_transcripts() {
        for g in [golden(2, "CC3A-02"), golden(3, "CC3B-01")] {
            let p = g.parties();
            let (keys, _) = keys(&g.change(), &g.head).unwrap();
            assert_eq!(keys.id, g.id);
            let (preflight, request, reply) =
                (g.bytes("preflight"), g.bytes("request"), g.bytes("reply"));
            let proposed = verify_preflight(&p, &g.id, &g.child_hash(), &preflight).unwrap();
            assert_eq!(proposed.hash(), g.child_hash());

            let v = cbor::decode(&g.bytes("proposal")).unwrap();
            let old = RecoveryPolicy::from_body(v.get(9).unwrap().b().unwrap()).unwrap();
            let new = RecoveryPolicy::from_body(v.get(3).unwrap().b().unwrap()).unwrap();
            let credentials = evidence(&p, g.predecessor.as_ref()).unwrap();
            assert_eq!(
                proposal(&p, &proposed, &new, &old, credentials).unwrap(),
                g.bytes("proposal")
            );
            assert_eq!(
                preflight_input(&g.id, &g.bytes("proposal"), &p.origin),
                g.bytes("preflight_input")
            );

            let child = proposed.body();
            let vote = verify_vote(&p, &g.id, &child, &preflight, &request).unwrap();
            assert_eq!(
                request_input(&g.id, &preflight, &vote, &p.target),
                g.bytes("request_input")
            );
            // One vote is not enough; the golden's two are.
            assert!(control::verify_successor(&g.head, &vote, &g.creds).is_err());
            let reply = cbor::decode(&reply).unwrap();
            let body = reply.get_index(0);
            assert_eq!(
                reply_binding("reply", &g.id, &request, &crypto::sha256(&[&body])),
                g.bytes("reply_input")
            );
            let signed = cbor::decode(&body).unwrap().get_index(1);
            assert_eq!(sorted_signatures(&signed).unwrap(), signed);
            assert_eq!(
                control::verify_successor(&g.head, &signed, &g.creds).unwrap(),
                proposed
            );
        }
    }

    trait Index {
        fn get_index(&self, at: usize) -> Vec<u8>;
    }
    impl Index for V {
        fn get_index(&self, at: usize) -> Vec<u8> {
            self.a().unwrap()[at].b().unwrap().to_vec()
        }
    }

    #[test]
    fn the_fixed_link_keeps_its_transcript_and_has_one_spelling() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../verification/vectors/recovery-extension-v2.json"
        );
        let all: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let text = all["CC3A-01"]["link"].as_str().unwrap();
        let l = parse_link(text).unwrap();
        let c = ControllerChange {
            expires_at: u64::from(l.offer.expiry_s) * 1000,
            secret: hex(&l.offer.secret).into(),
            a_cap: hex(&l.offer.a_cap).into(),
            b_recv: hex(&l.offer.b_recv).into(),
            relay_uri: l.offer.uri.clone(),
            ..ControllerChange::default()
        };
        let binding = unhex(all["CC3A-01"]["binding"].as_str().unwrap()).unwrap();
        let (keys, proof) = transcript(&c, binding).unwrap();
        assert_eq!(ra::code_digits(&keys.code, &proof), "411048");
        let (short, hash) = text.rsplit_once('/').unwrap();
        for bad in [
            short.to_string(),
            format!("{short}/{}", hash.replace('6', "A")),
            format!("{short}/{}", "AF".repeat(32)),
            format!("{text}/x"),
            format!("{text}?x"),
            format!("{text}#x"),
            text.replacen("/3/", "/1/", 1),
            text.replacen("/3/", "/2/", 1),
        ] {
            assert!(parse_link(&bad).is_none(), "{bad}");
        }
    }

    /// Any changed byte of the proposal, even one the origin signed again, is refused before a vote.
    #[test]
    fn a_changed_preflight_or_vote_is_refused() {
        let g = golden(3, "CC3B-01");
        let p = g.parties();
        let (preflight, request) = (g.bytes("preflight"), g.bytes("request"));
        let ok = |p: &Parties, id: &[u8; 32], pt: &[u8]| {
            verify_preflight(p, id, &g.child_hash(), pt).is_some()
        };
        assert!(ok(&p, &g.id, &preflight));
        assert!(!ok(&p, &[1; 32], &preflight), "another ceremony");
        assert!(verify_preflight(&p, &g.id, &[2; 32], &preflight).is_none());
        assert!(!ok(
            &Parties {
                origin: p.target,
                target: p.origin,
                ..g.parties()
            },
            &g.id,
            &preflight
        ));
        for at in (0..preflight.len()).step_by(211) {
            let mut bad = preflight.clone();
            bad[at] ^= 1;
            assert!(!ok(&p, &g.id, &bad), "byte {at}");
        }
        let child = verify_preflight(&p, &g.id, &g.child_hash(), &preflight)
            .unwrap()
            .body();
        for at in (0..request.len()).step_by(211) {
            let mut bad = request.clone();
            bad[at] ^= 1;
            assert!(verify_vote(&p, &g.id, &child, &preflight, &bad).is_none());
        }
        assert!(verify_vote(&p, &g.id, &child, &request, &request).is_none());
        // Another parent than the one held here.
        let mut other = g.head.clone();
        other.generation += 1;
        assert!(!ok(
            &Parties {
                head: &other,
                ..g.parties()
            },
            &g.id,
            &preflight
        ));
    }

    /// The origin's own signature does not make a wrong proposal right.
    #[test]
    fn a_proposal_the_origin_signed_still_has_to_be_exact() {
        use crate::crypto::rng::insecure_test_rng::InsecureTestRng;
        let mut rng = InsecureTestRng::from_label(b"op3");
        let g = golden(2, "CC3A-02");
        let signer = crate::crypto::sig::DeviceSigner {
            ed_seed: arr32(&mut rng),
            mldsa_seed: arr32(&mut rng),
        };
        // The same account with an origin whose key this test holds.
        let mut creds = g.creds.clone();
        let mut origin = Credential::from_body(&creds[0]).unwrap();
        origin.signing_pk = signer.public();
        creds[0] = origin.body();
        let mut head = g.head.clone();
        for (id, hash) in head.credentials.iter_mut() {
            if *id == [0x22; 16] {
                *hash = origin.hash();
            }
        }
        let signed = control::sign_acs(&head.body(), &[(&[0x22; 16], &signer)], &mut rng);
        let p = Parties {
            head: &head,
            signed: &signed,
            creds: &creds,
            ..g.parties()
        };
        let v = cbor::decode(&g.bytes("proposal")).unwrap();
        let policy = |k| RecoveryPolicy::from_body(v.get(k).unwrap().b().unwrap()).unwrap();
        let (new, old) = (policy(3), policy(9));
        let child = replacement_candidate(&head, &new).unwrap();
        let good = proposal(&p, &child, &new, &old, creds.clone()).unwrap();
        let mut seal = |raw: &[u8]| {
            let signature =
                signer.sign_with(&preflight_input(&g.id, raw, &p.origin), arr32(&mut rng));
            cbor::encode(&V::A(vec![V::U(3), V::B(raw.to_vec()), V::B(signature)]))
        };
        let fields = cbor::decode(&good).unwrap().m().unwrap().to_vec();
        let with = |k: u64, value: V| {
            let mut f = fields.clone();
            f.retain(|(key, _)| *key != k);
            f.push((k, value));
            f.sort_by_key(|(key, _)| *key);
            cbor::encode(&V::M(f))
        };
        let check = |pt: &[u8], child: &Acs| verify_preflight(&p, &g.id, &child.hash(), pt);
        assert!(check(&seal(&good), &child).is_some());

        // A child that also changes who is a main device, or a later generation, with its hash in the link.
        let mut wider = child.clone();
        wider.revoked.insert([9; 16]);
        let mut later = child.clone();
        later.generation += 1;
        for bad in [wider, later] {
            let raw = proposal(&p, &bad, &new, &old, creds.clone()).unwrap();
            assert!(check(&seal(&raw), &bad).is_none());
        }
        // Epochs that skip, a policy that is off, and the old policy again.
        let mut skipped = new.clone();
        skipped.rotation_epoch = Some(new.epoch() + 1);
        let mut off = new.clone();
        off.state = STATE_ON + 1;
        for bad in [skipped, off, old.clone()] {
            let child = replacement_candidate(&head, &bad).unwrap();
            let raw = proposal(&p, &child, &bad, &old, creds.clone()).unwrap();
            assert!(check(&seal(&raw), &child).is_none());
        }
        let swapped: Vec<V> = creds.iter().rev().map(|c| V::B(c.clone())).collect();
        let twice = vec![V::B(creds[0].clone()); 2];
        let mut stranger = Credential::from_body(&creds[1]).unwrap();
        stranger.device_id = [0x44; 16];
        let mut extra: Vec<V> = creds.iter().map(|c| V::B(c.clone())).collect();
        extra.push(V::B(stranger.body()));
        for raw in [
            with(0, V::U(1)),
            with(6, V::U(old.epoch() + 1)),
            with(7, V::U(new.epoch() + 1)),
            with(8, V::A(vec![])),
            with(10, V::A(swapped)),
            with(10, V::A(twice)),
            with(10, V::A(extra)),
            with(10, V::A(vec![V::B(creds[0].clone())])),
            with(11, V::Null),
        ] {
            assert!(check(&seal(&raw), &child).is_none());
        }
    }
}
