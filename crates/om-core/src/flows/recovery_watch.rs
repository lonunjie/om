//! The live controller side of recovery (work group E, slice 3): observing a `RecoveryRequest` and its vetoes, the
//! verifier-local interval, `VetoRecovery`, the controller co-sign ("That was me") and applying a verified completion.
//!
//! The delay is measured by THIS verifier only (ADR-0131/0147/0154). The record keeps the digest of the request, the
//! first valid observation, and `credited_ms`: monotonic time the host reported inside one boot session since that
//! first observation. Downtime between boot sessions is never credited, a reading that runs backwards credits
//! nothing, and a lost or rolled-back record starts a new interval at the next observation (it can only lengthen).
//! Home timestamps, wall clocks and request fields are never read as time. Transport is injected: nothing here
//! fetches a request; the host hands observations in.
//!
//! A completed recovery is appended to `acs_chain` together with the evidence (`RecoveryLinkRec`: policy, request and
//! this verifier's credited interval) that `control::verify_chain_with` replays; the recovery policy rotates to the
//! child's and contacts get the new head through the ordinary account update. The evidence is local: a peer that
//! receives the chain has no such evidence and does not accept the link (see the slice 4 status report).

use super::*;
use crate::crypto::binding::Credential;
use crate::host::MonotonicSample;
use crate::recovery::{self, RecoveryPolicy, RecoveryRequest, RecoveryVeto, SuccessorBundle};

/// Requests tracked at once. Homes rate-limit; a verifier still bounds what it keeps.
pub const MAX_TRACKED: usize = 8;
const MAX_VETOES: usize = 16;
const MAX_CHILD_BYTES: usize = 16 * 1024;
const MAX_CRED_BYTES: usize = 8 * 1024;

/// Is `req` no longer applicable to `head`: another account, another epoch, another parent state, or its target
/// device was enrolled, quarantined or revoked meanwhile (V-002, ID-06)?
pub(crate) fn is_stale(head: &Acs, policy: &RecoveryPolicy, req: &RecoveryRequest) -> bool {
    let t = req.new_device_id;
    req.account_id != head.account_id
        || req.recovery_epoch != policy.epoch()
        || req.parent_state_hash != head.hash()
        || head.control.contains(&t)
        || head.messaging.contains(&t)
        || head.quarantined.contains(&t)
        || head.revoked.contains(&t)
        || head.credentials.iter().any(|(d, _)| *d == t)
}

/// Credit one host reading to a record (see the module doc).
pub(crate) fn credit(rec: &mut RecoveryObsRec, mono: &MonotonicSample) {
    let session = hex(&mono.boot_session);
    if session == rec.boot_session {
        if mono.elapsed_ms > rec.last_mono_ms {
            rec.credited_ms = rec
                .credited_ms
                .saturating_add(mono.elapsed_ms - rec.last_mono_ms);
            rec.last_mono_ms = mono.elapsed_ms;
        }
    } else {
        rec.boot_session = session;
        rec.last_mono_ms = mono.elapsed_ms;
    }
}

pub(super) fn mono_ok(m: &MonotonicSample) -> bool {
    (1..=32).contains(&m.boot_session.len())
}

/// A live controller of `head`: in `control`, not quarantined.
pub(crate) fn live(head: &Acs, id: &[u8; 16]) -> bool {
    head.control.contains(id) && !head.quarantined.contains(id)
}

/// The signing key of controller `id`, but only the credential `head` commits to for it.
pub(crate) fn committed_key(head: &Acs, creds: &[Vec<u8>], id: &[u8; 16]) -> Option<Vec<u8>> {
    creds
        .iter()
        .filter_map(|c| Credential::from_body(c).ok())
        .find(|c| {
            c.device_id == *id
                && c.account_id == head.account_id
                && head
                    .credentials
                    .iter()
                    .any(|(d, h)| d == id && *h == c.hash())
        })
        .map(|c| c.signing_pk)
}

/// The view of every tracked request for `GetRecoveryStatus`. `ctx` is the verified head and the committed policy when
/// there are any: without them a waiting request cannot be re-checked and shows as stored.
pub(crate) fn request_views(
    app: &AppState,
    now_ms: u64,
    ctx: Option<(&Acs, &RecoveryPolicy)>,
    me: Option<[u8; 16]>,
) -> Vec<RecoveryRequestView> {
    let delay_ms = ctx.map_or(recovery::DEFAULT_DELAY_SECONDS, |(_, p)| p.delay_seconds) * 1000;
    let mut recs: Vec<&RecoveryObsRec> = app.recovery_requests.values().collect();
    recs.sort_by(|a, b| (a.first_seen_ms, &a.digest).cmp(&(b.first_seen_ms, &b.digest)));
    recs.into_iter()
        .map(|r| {
            let mut state = match r.state {
                RecoveryObsState::Waiting => RecoveryRequestStateCode::Waiting,
                RecoveryObsState::Vetoed => RecoveryRequestStateCode::Vetoed,
                RecoveryObsState::Stale => RecoveryRequestStateCode::Stale,
                RecoveryObsState::Completed => RecoveryRequestStateCode::Completed,
            };
            if let (RecoveryRequestStateCode::Waiting, Some((head, policy))) = (state, ctx) {
                let stale = unhex(&r.request)
                    .ok()
                    .and_then(|b| recovery::open_request(&b, policy.recovery_key()?).ok())
                    .is_none_or(|req| is_stale(head, policy, &req));
                if stale {
                    state = RecoveryRequestStateCode::Stale;
                }
            }
            let waiting = state == RecoveryRequestStateCode::Waiting;
            let remaining = delay_ms.saturating_sub(r.credited_ms);
            RecoveryRequestView {
                request_id: r.digest.clone(),
                operation_id: None,
                direction: RecoveryRequestDirection::Incoming,
                scope: RecoveryScope::Identity,
                custodian: RecoveryCustodianCode::RecoveryKey,
                started_at: r.first_seen_ms,
                activates_at: waiting.then(|| now_ms.saturating_add(remaining)),
                state,
                can_stop: waiting
                    && ctx.is_some_and(|(head, _)| me.is_some_and(|m| live(head, &m))),
                ready: waiting && remaining == 0,
            }
        })
        .collect()
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// The verified head, its credentials and the policy it commits to (on, with a recovery key); `None` for a profile
    /// without one (it ignores every observation).
    pub(super) fn recovery_ctx(&self) -> Option<(Acs, Vec<Vec<u8>>, RecoveryPolicy)> {
        let (head, _, creds) = self.acs_head()?;
        let policy = recovery::RecoveryPolicy::from_body(
            &unhex(self.st.app.recovery_policy.as_deref()?).ok()?,
        )
        .ok()?;
        (head.recovery_commitment == Some(policy.hash())
            && policy.state == recovery::STATE_ON
            && policy.recovery_key().is_some())
        .then_some((head, creds, policy))
    }

    /// Observe a `signed-RecoveryRequest` the host fetched. A request that is invalid, signed by another key, for
    /// another account or epoch, bound to another parent state or aimed at a device that is no longer fresh is ignored
    /// with no state change; so is one already tracked (the interval is never reset).
    pub fn observe_recovery_request(
        &mut self,
        signed: &[u8],
        mono: &MonotonicSample,
    ) -> Result<(), CoreError> {
        if !mono_ok(mono) {
            return Err(CoreError::Invalid("monotonic sample"));
        }
        let Some((head, _, policy)) = self.recovery_ctx() else {
            return Ok(());
        };
        let Some(key) = policy.recovery_key() else {
            return Ok(());
        };
        let Ok(req) = recovery::open_request(signed, key) else {
            return Ok(());
        };
        if is_stale(&head, &policy, &req) {
            return Ok(());
        }
        let digest = hex(&req.digest());
        if self.st.app.recovery_requests.contains_key(&digest) {
            return Ok(());
        }
        if self.st.app.recovery_requests.len() >= MAX_TRACKED {
            // Room is made only by dropping a request that can no longer complete (oldest first), never a live one.
            let victim = self
                .st
                .app
                .recovery_requests
                .values()
                .filter(|r| r.state != RecoveryObsState::Waiting)
                .min_by_key(|r| r.first_seen_ms)
                .map(|r| r.digest.clone());
            match victim {
                Some(v) => {
                    self.st.app.recovery_requests.remove(&v);
                }
                None => return Ok(()),
            }
        }
        self.st.app.recovery_requests.insert(
            digest.clone(),
            RecoveryObsRec {
                digest,
                request: hex(signed),
                first_seen_ms: self.now_ms,
                boot_session: hex(&mono.boot_session),
                last_mono_ms: mono.elapsed_ms,
                credited_ms: 0,
                vetoes: vec![],
                own_veto: false,
                veto_homes: vec![],
                successor: None,
                state: RecoveryObsState::Waiting,
            },
        );
        Ok(())
    }

    /// Observe a `signed-RecoveryVeto`. Only a veto by a live (non-quarantined) controller of the head, valid under the
    /// credential the head commits to, naming a request this verifier tracks for this epoch, counts; anything else is
    /// ignored. A counted veto is final for that request here.
    pub fn observe_recovery_veto(
        &mut self,
        signed: &[u8],
        mono: &MonotonicSample,
    ) -> Result<(), CoreError> {
        if !mono_ok(mono) {
            return Err(CoreError::Invalid("monotonic sample"));
        }
        let Some((head, creds, policy)) = self.recovery_ctx() else {
            return Ok(());
        };
        let Ok(id) = recovery::veto_signer(signed) else {
            return Ok(());
        };
        let Some(key) = live(&head, &id)
            .then(|| committed_key(&head, &creds, &id))
            .flatten()
        else {
            return Ok(());
        };
        let Ok(veto) = recovery::open_veto(signed, &id, &key) else {
            return Ok(());
        };
        if veto.account_id != head.account_id || veto.recovery_epoch != policy.epoch() {
            return Ok(());
        }
        let Some(rec) = self
            .st
            .app
            .recovery_requests
            .get_mut(&hex(&veto.request_digest))
        else {
            return Ok(());
        };
        if rec.state != RecoveryObsState::Waiting || rec.vetoes.len() >= MAX_VETOES {
            return Ok(());
        }
        credit(rec, mono);
        let raw = hex(signed);
        if !rec.vetoes.contains(&raw) {
            rec.vetoes.push(raw);
        }
        rec.state = RecoveryObsState::Vetoed;
        Ok(())
    }

    /// The recovering device's recovery-signed successor for tracked request `digest` (hex). It is checked right away
    /// like a completion would be: a bad one is ignored; a good one that is already due is applied; otherwise it is
    /// kept so a controller can co-sign it or the interval can complete it.
    pub fn observe_recovery_successor(
        &mut self,
        digest: &str,
        bundle: &SuccessorBundle,
        mono: &MonotonicSample,
    ) -> Result<(), CoreError> {
        if !mono_ok(mono) {
            return Err(CoreError::Invalid("monotonic sample"));
        }
        if bundle.child.len() > MAX_CHILD_BYTES
            || bundle.credential.len() > MAX_CRED_BYTES
            || bundle.next_policy.len() > recovery::MAX_POLICY_BYTES
        {
            return Ok(());
        }
        let Some((head, creds, policy)) = self.recovery_ctx() else {
            return Ok(());
        };
        let Some(rec) = self.st.app.recovery_requests.get_mut(digest) else {
            return Ok(());
        };
        if rec.state != RecoveryObsState::Waiting || rec.successor.is_some() {
            return Ok(());
        }
        credit(rec, mono);
        let held = RecoverySuccessorRec {
            child: hex(&bundle.child),
            next_policy: hex(&bundle.next_policy),
            credential: hex(&bundle.credential),
        };
        if verify_held(&head, &creds, &policy, rec, &held).is_err() {
            return Ok(());
        }
        rec.successor = Some(held);
        self.try_complete(digest);
        Ok(())
    }

    /// Credit the host's monotonic reading to every waiting request, drop the ones the account has moved past, and
    /// apply any whose delay has run (with no veto) when the recovery-signed successor is held.
    pub fn recovery_tick(&mut self, mono: &MonotonicSample) -> Result<(), CoreError> {
        if !mono_ok(mono) {
            return Err(CoreError::Invalid("monotonic sample"));
        }
        self.owner_tick(mono);
        self.inbox_tick(mono);
        let ctx = self.recovery_ctx();
        let digests: Vec<Hex> = self.st.app.recovery_requests.keys().cloned().collect();
        for d in digests {
            let Some(rec) = self.st.app.recovery_requests.get_mut(&d) else {
                continue;
            };
            if rec.state != RecoveryObsState::Waiting {
                continue;
            }
            credit(rec, mono);
            if let Some((head, _, policy)) = &ctx {
                let stale = unhex(&rec.request)
                    .ok()
                    .and_then(|b| recovery::open_request(&b, policy.recovery_key()?).ok())
                    .is_none_or(|req| is_stale(head, policy, &req));
                if stale {
                    rec.state = RecoveryObsState::Stale;
                    continue;
                }
            }
            self.try_complete(&d);
        }
        self.peer_tick(mono);
        Ok(())
    }

    /// Apply the held successor of `digest` if it verifies as complete (delay run with no veto) without any further
    /// signature. A veto or a verification failure leaves the request waiting (a veto already made it `Vetoed`).
    fn try_complete(&mut self, digest: &str) {
        if !self.st.app.acs_forks.is_empty() {
            return;
        }
        let Some((head, creds, policy)) = self.recovery_ctx() else {
            return;
        };
        let Some(rec) = self.st.app.recovery_requests.get(digest) else {
            return;
        };
        let Some(held) = rec.successor.clone() else {
            return;
        };
        if rec.state != RecoveryObsState::Waiting {
            return;
        }
        if matches!(
            verify_held(&head, &creds, &policy, rec, &held),
            Ok(Held::Complete)
        ) {
            self.finish_recovery(digest, held);
        }
    }

    /// Record a verified completion: the signed successor joins `acs_chain` (with the evidence that lets this verifier
    /// replay it), the recovery policy rotates to the child's, the new device's credential is kept, the request is
    /// `Completed` and every other waiting request is dropped (the parent head it was bound to is superseded).
    /// Contacts are told the new head by the ordinary account-update path. If the extended chain does not verify,
    /// nothing changes.
    fn finish_recovery(&mut self, digest: &str, held: RecoverySuccessorRec) {
        let Some(policy_hex) = self.st.app.recovery_policy.clone() else {
            return;
        };
        let Some(rec) = self.st.app.recovery_requests.get(digest) else {
            return;
        };
        let Ok(child) = unhex(&held.child) else {
            return;
        };
        let Some(child_hash) = cbor::decode(&child)
            .ok()
            .and_then(|v| Acs::from_body(v.get(1).ok()?.b().ok()?).ok())
            .map(|a| a.hash())
        else {
            return;
        };
        let link = RecoveryLinkRec {
            child_hash: hex(&child_hash),
            policy: policy_hex,
            next_policy: held.next_policy.clone(),
            request: rec.request.clone(),
            elapsed_seconds: rec.credited_ms / 1000,
        };
        // Extend, re-verify the whole chain, and roll back if it does not hold.
        let before = (
            self.st.app.acs_chain.clone(),
            self.st.app.acs_credentials.clone(),
            self.st.app.recovery_links.clone(),
        );
        self.st.app.acs_chain.push(held.child.clone());
        if !self.st.app.acs_credentials.contains(&held.credential) {
            self.st.app.acs_credentials.push(held.credential.clone());
        }
        self.st.app.recovery_links.push(link);
        let Some((head, _, _)) = self.acs_head().filter(|(h, _, _)| h.hash() == child_hash) else {
            (
                self.st.app.acs_chain,
                self.st.app.acs_credentials,
                self.st.app.recovery_links,
            ) = before;
            return;
        };
        self.st.app.recovery_policy = Some(held.next_policy.clone());
        self.discard_recovery_puts();
        self.st.app.recovery_kit = None;
        self.st.app.relationship_code = false;
        self.st.app.locked_contacts = None;
        self.st.app.recovery_writer = RecoveryWriter::default();
        if let Some(dev) = self.st.device.as_mut() {
            dev.acs_generation = head.generation;
        }
        for (d, r) in self.st.app.recovery_requests.iter_mut() {
            if d == digest {
                r.state = RecoveryObsState::Completed;
                r.successor = Some(held.clone());
            } else if r.state == RecoveryObsState::Waiting {
                r.state = RecoveryObsState::Stale;
            }
        }
        self.broadcast_account_update();
    }

    /// `BeginRecovery`: on a profile with no device, account, ceremony or earlier attempt, keep the entered RecoveryRoot
    /// and the place as the restricted recovery state, then ask the Home for the record (`recovery_owner.rs`). `key` is
    /// the key sheet in any text form or QR payload (ADR-0200), or the older key-only text; a key-only entry says where
    /// the account is saved through `place` (a place-only string) or the older `home` address, which names no scope and
    /// so cannot look the record up. Nothing is echoed on a refusal and nothing is sent before the entry is accepted.
    pub(super) fn begin_recovery(
        &mut self,
        op: &OperationId,
        key: &str,
        home: &str,
        place: Option<&str>,
        relationship_code: Option<&str>,
    ) -> OutcomeClass {
        use crate::recovery_sheet::{self as sheet, Parsed};
        let rejected = |reason| OutcomeClass::Rejected { reason };
        if self.st.device.is_some()
            || !self.st.app.acs_chain.is_empty()
            || self.st.app.link_join.is_some()
            || self.st.app.recovery_join.is_some()
        {
            return rejected(RejectReason::Conflict);
        }
        let home = home.trim();
        let url_ok = |h: &str| {
            (h.starts_with("https://") || h.starts_with("http://"))
                && h.len() <= 256
                && !h.chars().any(|c| c.is_control() || c.is_whitespace())
        };
        // The root, and where the record is when the entry says so.
        let mut checkpoint: Option<CheckpointRec> = None;
        let mut sheet_place: Option<JoinPlace> = None;
        let (root, mut found): (zeroize::Zeroizing<[u8; 32]>, Option<JoinPlace>) =
            match sheet::parse(key) {
                Ok(Parsed::Sheet(s)) => match s.root() {
                    Some(r) => {
                        checkpoint = s.checkpoint.map(|c| CheckpointRec {
                            account_id: hex(&c.account_id),
                            generation: c.generation,
                            acs_hash: hex(&c.acs_hash),
                        });
                        sheet_place = Some(JoinPlace {
                            host: s.host.clone(),
                            port: s.port,
                            scope: hex(&s.scope),
                        });
                        (zeroize::Zeroizing::new(*r), sheet_place.clone())
                    }
                    None => return rejected(RejectReason::Invalid), // a place alone carries no key
                },
                Ok(Parsed::Legacy(k)) => (zeroize::Zeroizing::new(k.0), None),
                Err(_) => match super::parse_recovery_key(key) {
                    Some(r) => (zeroize::Zeroizing::new(r), None),
                    None => return rejected(RejectReason::Invalid),
                },
            };
        if let Some(p) = place.map(str::trim).filter(|p| !p.is_empty()) {
            match sheet::parse(p) {
                Ok(Parsed::Sheet(s)) if s.root().is_none() && s.relationship_key().is_none() => {
                    found = Some(JoinPlace {
                        host: s.host.clone(),
                        port: s.port,
                        scope: hex(&s.scope),
                    });
                }
                _ => return rejected(RejectReason::Invalid),
            }
        }
        if !home.is_empty() && !url_ok(home) {
            return rejected(RejectReason::Invalid);
        }
        if home.is_empty() && found.is_none() {
            // No address of any kind: a key alone cannot be looked up and nothing is kept.
            return rejected(RejectReason::Invalid);
        }
        let shown = match &found {
            Some(p) => match p.port {
                Some(port) => format!("https://{}:{port}", p.host),
                None => format!("https://{}", p.host),
            },
            None => home.to_string(),
        };
        // The second code is optional; one that does not belong to this sheet refuses the entry (ADR-0230 section 1).
        let mut relationship_key = None;
        if let Some(code) = relationship_code.map(str::trim).filter(|c| !c.is_empty()) {
            let binding = sheet_place
                .clone()
                .zip(checkpoint.clone())
                .map(|(place, checkpoint)| SheetBindingRec { place, checkpoint });
            let Some(key) = binding.and_then(|b| b.accepts(code)) else {
                return rejected(RejectReason::Invalid);
            };
            relationship_key = Some(SecretHex::from(hex(&*key)));
        }
        self.st.app.recovery_join = Some(RecoveryJoinRec {
            sheet_place,
            relationship_key,
            sealed_lists: vec![],
            operation_id: op.clone(),
            root: hex(&*root).into(),
            home: shown,
            started_ms: self.now_ms,
            place: found,
            visited: vec![],
            stage: JoinStage::NeedsPlace,
            record: None,
            checkpoint,
            evidence: EvidenceStage::Unpinned,
            attempt: None,
            terminal: None,
            cancelled_floors: None,
        });
        self.recovery_find_start();
        OutcomeClass::Committed
    }

    /// `VetoRecovery`: this device, a live controller, signs a `RecoveryVeto` for the request and queues it for
    /// delivery (stub transport). The request is final-vetoed here at once.
    pub(super) fn veto_recovery(&mut self, request_id: &str) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let Some((head, _, policy)) = self.recovery_ctx() else {
            return rejected(RejectReason::NotFound);
        };
        let Some(me) = self.st.device.as_ref().map(|d| d.device_id) else {
            return rejected(RejectReason::StaleState);
        };
        if !live(&head, &me) {
            return rejected(RejectReason::Unauthorized);
        }
        let Some(rec) = self.st.app.recovery_requests.get(request_id) else {
            return rejected(RejectReason::NotFound);
        };
        if rec.state != RecoveryObsState::Waiting {
            return rejected(RejectReason::Conflict);
        }
        let Some(req) = unhex(&rec.request)
            .ok()
            .and_then(|b| recovery::open_request(&b, policy.recovery_key()?).ok())
        else {
            return rejected(RejectReason::IntegrityFailure);
        };
        if is_stale(&head, &policy, &req) {
            if let Some(r) = self.st.app.recovery_requests.get_mut(request_id) {
                r.state = RecoveryObsState::Stale;
            }
            return rejected(RejectReason::StaleState);
        }
        let veto = RecoveryVeto {
            account_id: head.account_id,
            recovery_epoch: policy.epoch(),
            request_digest: req.digest(),
        };
        let Some(dev) = self.st.device.as_ref() else {
            return rejected(RejectReason::StaleState);
        };
        let signed = recovery::sign_veto(&veto, &dev.device_id, &dev.signer, self.rng);
        let kit = self
            .recovery_kit_value()
            .filter(|kit| kit.epoch == policy.epoch());
        let mut homes = rec.veto_homes.clone();
        if homes.is_empty()
            && let Some(kit) = &kit
        {
            homes.push((kit.host.clone(), kit.port));
        }
        if let Some(r) = self.st.app.recovery_requests.get_mut(request_id) {
            r.vetoes.push(hex(&signed));
            r.own_veto = true;
            r.state = RecoveryObsState::Vetoed;
        }
        self.push_veto_to_contacts(&signed);
        // Queue the signed veto on the boards associated with this request.
        if homes.is_empty() {
            self.enqueue(
                NetCall::RecoveryVetoFanout { bytes: signed },
                Purpose::RecoveryFanout,
            );
        } else {
            for (host, port) in homes {
                let cap = kit
                    .as_ref()
                    .filter(|kit| kit.host == host && kit.port == port)
                    .map(|kit| SecretHex::from(hex(&kit.inbox_cap)));
                self.enqueue(
                    NetCall::RecoveryVetoPost {
                        host,
                        port,
                        cap,
                        bytes: signed.clone(),
                    },
                    Purpose::RecoveryFanout,
                );
            }
        }
        OutcomeClass::Committed
    }

    /// `ConfirmRecovery` ("That was me"): this live controller adds its signature to the held recovery-signed
    /// successor, which must then verify as an IMMEDIATE completion (a controller co-sign needs no delay).
    pub(super) fn confirm_recovery(&mut self, request_id: &str) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let Some((head, creds, policy)) = self.recovery_ctx() else {
            return rejected(RejectReason::NotFound);
        };
        let Some((me, signer)) = self
            .st
            .device
            .as_ref()
            .map(|d| (d.device_id, d.signer.clone()))
        else {
            return rejected(RejectReason::StaleState);
        };
        if !live(&head, &me) {
            return rejected(RejectReason::Unauthorized);
        }
        let Some(rec) = self.st.app.recovery_requests.get(request_id) else {
            return rejected(RejectReason::NotFound);
        };
        if rec.state != RecoveryObsState::Waiting {
            return rejected(RejectReason::Conflict);
        }
        // The recovering device's successor has not reached this device yet: an exact retry later may succeed.
        let Some(held) = rec.successor.clone() else {
            return rejected(RejectReason::Unavailable);
        };
        let Some(child) = unhex(&held.child)
            .ok()
            .and_then(|c| control::cosign_acs(&c, &me, &signer, self.rng).ok())
        else {
            return rejected(RejectReason::Conflict);
        };
        let cosigned = RecoverySuccessorRec {
            child: hex(&child),
            ..held
        };
        match verify_held(&head, &creds, &policy, rec, &cosigned) {
            Ok(Held::Complete) => {
                // When this request came through an approval ceremony, the evidence is the chain as it stands now,
                // taken before the successor is applied, and the bound reply follows once the recovery completed here.
                let pre = self.approval_before_confirm(request_id);
                self.finish_recovery(request_id, cosigned.clone());
                let done = self
                    .st
                    .app
                    .recovery_requests
                    .get(request_id)
                    .is_some_and(|r| r.state == RecoveryObsState::Completed);
                if let (Some(pre), true) = (pre, done) {
                    self.approval_after_confirm(pre, &cosigned);
                }
                OutcomeClass::Committed
            }
            // A veto, or a successor the policy and parent majority do not accept with this one co-signer.
            _ => rejected(RejectReason::Conflict),
        }
    }
}

pub(crate) enum Held {
    Complete,
    Pending,
}

/// Run `verify_recovery_successor` over a held successor with this verifier's own observation.
pub(crate) fn verify_held(
    head: &Acs,
    creds: &[Vec<u8>],
    policy: &RecoveryPolicy,
    rec: &RecoveryObsRec,
    held: &RecoverySuccessorRec,
) -> Result<Held, ()> {
    match verify_successor_for(head, creds, policy, rec, held)? {
        control::RecoveryVerdict::Complete { .. } => Ok(Held::Complete),
        control::RecoveryVerdict::Pending { .. } => Ok(Held::Pending),
    }
}

/// The verdict of `verify_recovery_successor` for a held successor, with this verifier's own interval and vetoes.
pub(super) fn verify_successor_for(
    head: &Acs,
    creds: &[Vec<u8>],
    policy: &RecoveryPolicy,
    rec: &RecoveryObsRec,
    held: &RecoverySuccessorRec,
) -> Result<control::RecoveryVerdict, ()> {
    let (Ok(child), Ok(next), Ok(cred), Ok(request)) = (
        unhex(&held.child),
        unhex(&held.next_policy),
        unhex(&held.credential),
        unhex(&rec.request),
    ) else {
        return Err(());
    };
    let next = RecoveryPolicy::from_body(&next).map_err(|_| ())?;
    let vetoes: Vec<Vec<u8>> = rec.vetoes.iter().filter_map(|v| unhex(v).ok()).collect();
    let mut all = creds.to_vec();
    if !all.contains(&cred) {
        all.push(cred);
    }
    control::verify_recovery_successor(
        head,
        &child,
        &all,
        policy,
        &next,
        &request,
        &control::RecoveryObservation {
            elapsed_seconds: rec.credited_ms / 1000,
            vetoes: &vetoes,
        },
    )
    .map_err(|_| ())
}
