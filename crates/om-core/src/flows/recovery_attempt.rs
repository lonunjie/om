//! The owner's recovery attempt (ADR-0202 sections 1 and 2, ADR-0190 sections 3.1 to 3.3): a fresh device that holds the
//! key sheet and has read the account's record asks for the account back. Everything here is persisted before use.
//!
//! * `RequestRecovery` stages a tentative device OUTSIDE `st.device`, builds the exact signed request and the
//!   recovery-signed successor, and delivers the request to every Home the record names (one outbox call per Home) and a
//!   `RecoveryNotice` to the contacts the record's snapshot can reach, resent at 1/3 and 2/3 of the interval.
//! * The interval is this device's OWN: monotonic time the host reports inside one boot session (`recovery_watch::credit`).
//!   Home timestamps, wall clocks and request fields are never time. Losing the record restarts it.
//! * Vetoes are read from every Home's board and verified against the pinned parent head; an observed valid veto is
//!   terminal and survives a Home that prunes it.
//! * Adoption re-reads every Home (the record and the board), re-verifies the evidence from genesis, refuses on any
//!   known newer, divergent or vetoed state, and installs the device, the extended chain, the evidence and the rotated
//!   policy in one transaction. Without an independently held pin (`EvidenceStage::Pinned`) nothing is ever adopted.

use super::*;
use crate::crypto::binding::Credential;
use crate::crypto::delivery::{self as dlv, KeyMaterial};
use crate::flows::recovery_owner::{checkpoint_index, verify_owner_chain};
use crate::flows::recovery_watch as watch;
use crate::host::MonotonicSample;
use crate::recovery::{self, RecoveryPolicy, RecoveryRequest, RecoveryRoot, SuccessorBundle};
use crate::recovery_record::{self as rr, Plain, RecordKeys};
use crate::route::RelayEntry;

/// What a read answers: its bytes, if any, and its list items.
pub(crate) type ReadAnswer = (Option<Vec<u8>>, Vec<Vec<u8>>);

/// Credit between two veto-board reads while waiting.
const POLL_CREDIT_MS: u64 = 10 * 60 * 1000;
const REQUEST_REFRESH_MS: u64 = 4 * 24 * 60 * 60 * 1000;
// The list framing does not identify entries by class. At eight items it can contain a full
// controller class, even if the Home has advertised a larger public capacity (ADR-0226 §3).
const UNCLASSIFIED_VETO_LIMIT: usize = 8;
const OWNER_PRIMARY_RECORD_READ: u8 = 2;

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    pub(super) fn attempt(&self) -> Option<&OwnerAttemptRec> {
        self.st
            .app
            .recovery_join
            .as_ref()
            .and_then(|j| j.attempt.as_ref())
    }

    fn attempt_mut(&mut self) -> Option<&mut OwnerAttemptRec> {
        self.st
            .app
            .recovery_join
            .as_mut()
            .and_then(|j| j.attempt.as_mut())
    }

    /// The parent head the attempt is bound to, re-verified from the stored evidence (from genesis, with no recovery
    /// link evidence: a chain that holds a recovery link this device cannot check does not verify here), its
    /// credentials and the policy the head commits to. `None` when any of it no longer verifies.
    fn attempt_ctx(&self) -> Option<(Acs, Vec<Vec<u8>>, RecoveryPolicy)> {
        let a = self.attempt()?;
        let (head, creds, policy) = self.verified_owner_head(a)?;
        (hex(&head.hash()) == a.parent).then_some((head, creds, policy))
    }

    fn verified_owner_head(
        &self,
        a: &OwnerAttemptRec,
    ) -> Option<(Acs, Vec<Vec<u8>>, RecoveryPolicy)> {
        let chain: Vec<Vec<u8>> = a
            .chain
            .iter()
            .map(|c| unhex(c).ok())
            .collect::<Option<_>>()?;
        let creds: Vec<Vec<u8>> = a
            .creds
            .iter()
            .map(|c| unhex(c).ok())
            .collect::<Option<_>>()?;
        let links: Vec<control::RecoveryLinkEvidence> = a
            .links
            .iter()
            .map(|l| {
                let request = unhex(&l.request).ok()?;
                Some(control::RecoveryLinkEvidence {
                    child_hash: unhex(&l.child_hash).ok()?.try_into().ok()?,
                    policy: unhex(&l.policy).ok()?,
                    next_policy: unhex(&l.next_policy).ok()?,
                    elapsed_seconds: self.owner_link_credit(&request)?,
                    request,
                })
            })
            .collect::<Option<_>>()?;
        let pin = self.st.app.recovery_join.as_ref()?.checkpoint.as_ref();
        let head = verify_owner_chain(&chain, &creds, &links, pin)?;
        let policy = RecoveryPolicy::from_body(&unhex(&a.policy).ok()?).ok()?;
        (head.recovery_commitment == Some(policy.hash())).then_some((head, creds, policy))
    }

    /// Credit for a carried dossier comes from an exact, verifier-local observation.
    pub(super) fn owner_link_credit(&self, request: &[u8]) -> Option<u64> {
        let (_, digest) = recovery::request_shape(request)?;
        let Some(obs) = self.st.app.recovery_requests.get(&hex(&digest)) else {
            return Some(0);
        };
        (obs.request == hex(request)
            && obs.vetoes.is_empty()
            && obs.state != RecoveryObsState::Vetoed)
            .then_some(obs.credited_ms / 1000)
    }

    pub(super) fn reconnect_contact(&mut self, op: &OperationId, account: &str) -> OutcomeClass {
        let reject = |reason| OutcomeClass::Rejected { reason };
        let Some(candidate) = self
            .st
            .app
            .relationship_restore
            .as_ref()
            .and_then(|r| r.candidates.get(account))
        else {
            return reject(RejectReason::NotFound);
        };
        let previous = candidate.invite_operation_id.clone();
        if self
            .st
            .app
            .relationships
            .values()
            .any(|r| r.peer_account_id == account && r.state == RelState::Active)
            || self
                .st
                .app
                .reconnect_invite(candidate, self.now_ms)
                .is_some_and(|invite| !invite.used)
        {
            return reject(RejectReason::Conflict);
        }
        let out = self.create_invite(op);
        if out == OutcomeClass::PendingNetwork
            && let Some(candidate) = self
                .st
                .app
                .relationship_restore
                .as_mut()
                .and_then(|r| r.candidates.get_mut(account))
        {
            candidate.invite_operation_id = Some(op.clone());
            if let Some(invite) = previous.and_then(|id| self.st.app.invites.get_mut(&id)) {
                invite.revoked = true;
                let digest = &invite.request_digest;
                let mut retired = Vec::new();
                self.st.app.relationships.retain(|id, rel| {
                    let old_attempt = rel.state != RelState::Active
                        && rel.reconnect_account.as_deref() == Some(account)
                        && rel
                            .pending_bind
                            .as_ref()
                            .is_some_and(|bind| &bind.request_digest == digest);
                    if old_attempt {
                        retired.push(id.clone());
                    }
                    !old_attempt
                });
                self.st.app.outbox.retain_mut(|entry| {
                    entry
                        .purpose
                        .conversation_mut()
                        .is_none_or(|id| !retired.contains(id))
                });
            }
        }
        out
    }

    // --------------------------------------------------------------------------------------------- intents

    /// `RequestRecovery`: the person's explicit action (ADR-0202 section 1). It needs the record read and checked. A
    /// device with no independently held pin still prepares and delivers the request (so controllers and contacts can
    /// see it), and stays restricted: adoption needs the pin.
    pub(super) fn request_recovery(&mut self) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let Some(j) = self.st.app.recovery_join.clone() else {
            return rejected(RejectReason::NotFound);
        };
        let retry = j
            .attempt
            .as_ref()
            .filter(|a| a.can_retry_from_verified_head());
        if self.st.device.is_some()
            || j.terminal.is_some()
            || (j.attempt.is_some() && retry.is_none())
        {
            return rejected(RejectReason::Conflict);
        }
        if j.stage != JoinStage::Found || j.evidence == EvidenceStage::Conflict {
            return rejected(RejectReason::StaleState);
        }
        let Some(plain) = j.record.as_deref().and_then(|r| unhex(r).ok()) else {
            return rejected(RejectReason::StaleState);
        };
        let Ok(Plain::Record(record)) = rr::read_plaintext(&plain) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        let Ok(v) = record.verify() else {
            return rejected(RejectReason::IntegrityFailure);
        };
        let Some(root) = unhex(&j.root)
            .ok()
            .and_then(|b| <[u8; 32]>::try_from(b).ok())
            .map(RecoveryRoot::from_bytes)
        else {
            return rejected(RejectReason::IntegrityFailure);
        };
        let (head, policy, chain, credentials, links) = if let Some(a) = retry {
            let Some((head, credentials, policy)) = self.verified_owner_head(a) else {
                return rejected(RejectReason::IntegrityFailure);
            };
            let extends_record = head.generation > v.head.generation
                && a.chain.iter().any(|s| {
                    unhex(s)
                        .ok()
                        .and_then(|s| super::ceremony::chain_head(&s))
                        .is_some_and(|s| s.hash() == v.head.hash())
                });
            if !extends_record || j.evidence != EvidenceStage::Pinned {
                return rejected(RejectReason::StaleState);
            }
            (head, policy, a.chain.clone(), credentials, a.links.clone())
        } else {
            let chain = record.evidence.carried().map(|s| hex(s)).collect();
            (
                v.head,
                v.policy,
                chain,
                record.evidence.credentials.clone(),
                vec![],
            )
        };
        let epoch = policy.epoch();
        if policy.recovery_key() != Some(root.auth_public_key(epoch).as_slice())
            || policy.state != recovery::STATE_ON
        {
            return rejected(RejectReason::Unauthorized);
        }
        // The tentative device: its credential is built with the account the record names.
        let mut dev = crate::crypto::store::Device::new(self.rng);
        dev.account_id = head.account_id;
        dev.acs_generation = head.generation + 1;
        let cred = dev.credential();
        let req = RecoveryRequest {
            account_id: head.account_id,
            recovery_epoch: epoch,
            new_device_id: dev.device_id,
            new_device_credential: cred.hash(),
            parent_state_hash: head.hash(),
            request_nonce: self.rand16(),
        };
        let signed = recovery::sign_request(&req, &root.auth_signer(epoch), self.rng);
        // The successor: this device the sole controller, every earlier device revoked, the recovery policy rotated.
        let mut next = RecoveryPolicy::default_for(root.auth_public_key(epoch + 1), epoch + 1);
        next.delay_seconds = policy.delay_seconds;
        let mut child = head.clone();
        child.generation = head.generation + 1;
        child.previous = Some(head.hash());
        let mut revoked = head.revoked.clone();
        revoked.extend(head.control.iter().chain(head.messaging.iter()));
        child.control = std::collections::BTreeSet::from([dev.device_id]);
        child.quarantined.clear();
        child.messaging.clear();
        child.revoked = revoked;
        child.credentials = vec![(dev.device_id, cred.hash())];
        child.key_epochs.clear();
        child.recovery_commitment = Some(next.hash());
        let signed_child = control::sign_acs_recovery(
            &child.body(),
            &child.account_id,
            &root.auth_signer(epoch),
            &[],
            self.rng,
        );
        let bundle = recovery::SuccessorBundle {
            child: signed_child,
            next_policy: next.body(),
            credential: cred.body(),
        };
        // Where the request goes: the Home the record was read from, and every provider Home the record names.
        let mut homes: Vec<JoinPlace> = vec![];
        let mut add = |h: JoinPlace| {
            if !homes.iter().any(|x| x.host == h.host && x.port == h.port) {
                homes.push(h);
            }
        };
        if let Some(p) = j.place.clone() {
            add(p);
        }
        for p in &record.providers {
            add(JoinPlace {
                host: p.host.clone(),
                port: p.port,
                scope: p.scope.map(|s| hex(&s)).unwrap_or_default(),
            });
        }
        let digest = hex(&req.digest());
        let notice = crate::flows::recovery_peer::build_notice(
            &policy.body(),
            &signed,
            &chain
                .iter()
                .filter_map(|c| unhex(c).ok())
                .collect::<Vec<_>>(),
            &credentials,
            Some(&bundle),
            &[],
        );
        let attempt = OwnerAttemptRec {
            device: hex(&dev.to_bytes()).into(),
            obs: RecoveryObsRec {
                digest,
                request: hex(&signed),
                first_seen_ms: self.now_ms,
                boot_session: String::new(),
                last_mono_ms: 0,
                credited_ms: 0,
                vetoes: vec![],
                own_veto: false,
                veto_homes: vec![],
                successor: Some(RecoverySuccessorRec {
                    child: hex(&bundle.child),
                    next_policy: hex(&bundle.next_policy),
                    credential: hex(&bundle.credential),
                }),
                state: RecoveryObsState::Waiting,
            },
            state: AttemptState::Waiting,
            retry_from_verified_head: false,
            parent: hex(&head.hash()),
            parent_generation: head.generation,
            epoch,
            target: hex(&cred.hash()),
            chain,
            creds: credentials.iter().map(|c| hex(c)).collect(),
            policy: hex(&policy.body()),
            homes,
            notice: notice.as_deref().map(hex),
            resends: 0,
            last_request_post_ms: None,
            polled_ms: 0,
            round: 0,
            pending_reads: 0,
            reconcile_round: None,
            round_conflict: false,
            competing_heads: vec![],
            competing_heads_full: false,
            veto_page_full: false,
            round_veto_unanswered: false,
            round_record_missing: false,
            controller_approved: false,
            snapshot_conflict_generation: None,
            links,
            approval: None,
        };
        if let Some(j) = self.st.app.recovery_join.as_mut() {
            j.attempt = Some(attempt);
        }
        self.owner_post_all();
        OutcomeClass::Committed
    }

    /// `CancelRecovery`: close the local lookup or request.
    pub(super) fn cancel_recovery(&mut self) -> OutcomeClass {
        let Some(join) = self
            .st
            .app
            .recovery_join
            .as_ref()
            .filter(|j| j.terminal.is_none())
        else {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        };
        let keys = unhex(&join.root)
            .ok()
            .and_then(|root| <[u8; 32]>::try_from(root).ok())
            .map(zeroize::Zeroizing::new)
            .map(|root| {
                join.place
                    .iter()
                    .map(|p| &p.scope)
                    .chain(join.visited.iter().map(|(_, scope)| scope))
                    .chain(
                        join.attempt
                            .iter()
                            .flat_map(|a| a.homes.iter().map(|p| &p.scope)),
                    )
                    .filter_map(|scope| {
                        let scope_bytes = <[u8; 32]>::try_from(unhex(scope).ok()?).ok()?;
                        let keys = RecordKeys::derive(&root, &scope_bytes);
                        let key = Self::floor_key(scope, &keys.locator);
                        self.st
                            .app
                            .recovery_floors
                            .contains_key(&key)
                            .then_some(key)
                    })
                    .collect::<std::collections::BTreeSet<_>>()
            })
            .unwrap_or_default();
        if !keys.is_empty()
            && let Some(join) = self.st.app.recovery_join.as_mut()
        {
            join.cancelled_floors = Some(crate::state::CancelledRecoveryFloors {
                keys,
                last_sample: None,
                credited_ms: 0,
            });
        }
        self.st.app.close_owner_attempt(AttemptState::Cancelled);
        OutcomeClass::Committed
    }

    pub(super) fn forget_recovery_attempt(&mut self, recovery_operation_id: &str) -> OutcomeClass {
        if self.st.app.recovery_join.as_ref().is_none_or(|join| {
            join.terminal != Some(AttemptState::Cancelled)
                || join.operation_id != recovery_operation_id
        }) {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        }
        if let Some(floors) = self
            .st
            .app
            .recovery_join
            .take()
            .and_then(|j| j.cancelled_floors)
        {
            self.st
                .app
                .recovery_floors
                .retain(|key, _| !floors.keys.contains(key));
        }
        OutcomeClass::Committed
    }

    fn expire_cancelled_floors(&mut self, mono: &MonotonicSample) {
        const RETENTION_MS: u64 = 400 * 86_400_000;
        let Some(join) = self
            .st
            .app
            .recovery_join
            .as_mut()
            .filter(|j| j.terminal == Some(AttemptState::Cancelled))
        else {
            return;
        };
        let Some(floors) = join.cancelled_floors.as_mut() else {
            return;
        };
        match floors.last_sample.as_mut() {
            Some(last) if last.boot_session == mono.boot_session => {
                let elapsed = mono.elapsed_ms.saturating_sub(last.elapsed_ms);
                floors.credited_ms = floors.credited_ms.saturating_add(elapsed);
                last.elapsed_ms = last.elapsed_ms.max(mono.elapsed_ms);
            }
            _ => floors.last_sample = Some(mono.clone()),
        }
        if floors.credited_ms >= RETENTION_MS
            && let Some(floors) = join.cancelled_floors.take()
        {
            self.st
                .app
                .recovery_floors
                .retain(|key, _| !floors.keys.contains(key));
        }
    }

    /// `CheckRecoveryAgain`: ask again now. Before an attempt it re-reads the record (the floor decides what a newer,
    /// the same or an older answer means); during one it checks the veto boards or joins the current round.
    pub(super) fn check_recovery_again(&mut self) -> OutcomeClass {
        if let Some(a) = self.attempt().filter(|a| a.state == AttemptState::Waiting) {
            if a.pending_reads == 0 {
                self.owner_round(false);
            }
            return OutcomeClass::Committed;
        }
        if self.attempt().is_some()
            || self
                .st
                .app
                .recovery_join
                .as_ref()
                .is_some_and(|j| j.terminal.is_some())
        {
            return OutcomeClass::Rejected {
                reason: RejectReason::Conflict,
            };
        }
        if self.st.app.recovery_join.is_none() {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        }
        self.recovery_find_start();
        OutcomeClass::Committed
    }

    // ------------------------------------------------------------------------------------------- delivery

    pub(super) fn resend_recovery_request(&mut self) -> OutcomeClass {
        if self
            .attempt()
            .is_none_or(|a| a.state != AttemptState::Waiting)
        {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        }
        self.owner_post_all();
        OutcomeClass::Committed
    }

    /// Deliver the exact signed request to every Home and the notice to the reachable contacts. A retry reuses the same
    /// bytes: nothing here resets the timer or makes a second attempt.
    fn owner_post_all(&mut self) {
        let Some(a) = self.attempt().cloned() else {
            return;
        };
        let Ok(req) = unhex(&a.obs.request) else {
            return;
        };
        let now = self.now_ms;
        if let Some(a) = self.attempt_mut() {
            a.last_request_post_ms = Some(now);
        }
        for h in &a.homes {
            if self.st.app.outbox.iter().any(|e| {
                matches!(&e.call,
                    NetCall::RecoveryRequestPost { host, port, bytes, .. }
                        if host == &h.host && port == &h.port && bytes == &req
                )
            }) {
                continue; // The existing operation remains an exact retry until its outcome is known.
            }
            let request_id = Some(hex(&self.rand16()));
            self.enqueue(
                NetCall::RecoveryRequestPost {
                    host: h.host.clone(),
                    port: h.port,
                    request_id,
                    bytes: req.clone(),
                },
                Purpose::OwnerRecoveryPost,
            );
        }
        self.owner_send_notices();
    }

    /// The notice to each contact of the record's snapshot, over a route and key revalidated now (ADR-0199 section 7):
    /// a key that expired or is not bound to its route is skipped, never sent in the clear.
    pub(super) fn owner_send_notices(&mut self) {
        let Some(notice) = self
            .attempt()
            .and_then(|a| a.notice.as_deref())
            .and_then(|n| unhex(n).ok())
        else {
            return;
        };
        let (Some(j), Some(record)) = (self.st.app.recovery_join.as_ref(), self.owner_record())
        else {
            return;
        };
        // With a second code only the sealed list counts; a clear one beside a two-code sheet is not this app's.
        let snapshot = if j.relationship_key.is_some() {
            j.open_with_code(&j.sealed_lists).map(|(_, s)| s)
        } else if let rr::Relationships::Plain(s) = record.relationships {
            Some(s)
        } else {
            None
        };
        if let Some(snapshot) = snapshot {
            self.owner_deposit_notices(&snapshot, &notice, Purpose::OwnerRecoveryPost);
        }
    }

    fn owner_record(&self) -> Option<Box<rr::RecoveryRecord>> {
        let plain = unhex(self.st.app.recovery_join.as_ref()?.record.as_deref()?).ok()?;
        match rr::read_plaintext(&plain).ok()? {
            Plain::Record(record) => Some(record),
            _ => None,
        }
    }

    pub(super) fn owner_deposit_notices(
        &mut self,
        snapshot: &rr::RelationshipSnapshot,
        notice: &[u8],
        purpose: Purpose,
    ) {
        let now_s = self.now_s();
        for e in &snapshot.entries {
            let routes: Vec<RelayEntry> = e.routes.iter().filter_map(RelayEntry::from_v).collect();
            let target = e.targets.iter().find_map(|(_, kv)| {
                let km = KeyMaterial::from_v(kv).ok()?;
                (km.expires_at > now_s).then_some(km)
            });
            let Some(km) = target else { continue };
            let Some(route) = routes.into_iter().find(|r| {
                (r.expires_at == 0 || r.expires_at > now_s) && r.binding() == km.route_binding
            }) else {
                continue;
            };
            let expires = (now_s + WRAPPER_TTL_S).min(km.expires_at);
            let Ok(wrapper) = dlv::seal(
                &km.public_key,
                &km.key_id,
                &route.relay_uri,
                &route.capability,
                expires,
                notice,
                self.rng,
            ) else {
                continue;
            };
            self.enqueue(deposit_call(&route, wrapper), purpose.clone());
        }
    }

    /// Start a round of reads: the veto board at every Home and, when `with_record`, the record again at every Home that
    /// has a scope (the reconcile before adoption). Only the round that is current counts.
    /// The reconcile round that precedes adoption, started now (a controller's approval made the successor complete).
    pub(super) fn owner_reconcile_now(&mut self) {
        self.owner_round(true);
    }

    fn owner_round(&mut self, with_record: bool) {
        let Some(j) = self.st.app.recovery_join.clone() else {
            return;
        };
        let Some(a) = j.attempt.clone() else { return };
        let Some(root) = unhex(&j.root)
            .ok()
            .and_then(|b| <[u8; 32]>::try_from(b).ok())
        else {
            return;
        };
        let Ok(digest) = unhex(&a.obs.digest) else {
            return;
        };
        self.st
            .app
            .outbox
            .retain(|e| !matches!(e.purpose, Purpose::OwnerRecoveryRead { .. }));
        let Some(round) = a.round.checked_add(1) else {
            return;
        };
        let mut pending = 0u32;
        let mut rereads_record = false;
        for h in &a.homes {
            self.enqueue(
                NetCall::RecoveryVetoRead {
                    host: h.host.clone(),
                    port: h.port,
                    request_digest: digest.clone(),
                },
                Purpose::OwnerRecoveryRead { kind: 1, round },
            );
            pending += 1;
            if with_record
                && let Some(scope) = unhex(&h.scope)
                    .ok()
                    .and_then(|b| <[u8; 32]>::try_from(b).ok())
            {
                let keys = RecordKeys::derive(&root, &scope);
                let kind = if j.place.as_ref() == Some(h) {
                    OWNER_PRIMARY_RECORD_READ
                } else {
                    0
                };
                self.enqueue(
                    NetCall::RecoveryGet {
                        host: h.host.clone(),
                        port: h.port,
                        scope: h.scope.clone(),
                        locator: rr::locator_of(&keys.read_cap).to_vec(),
                        read_cap: keys.read_cap.to_vec(),
                    },
                    Purpose::OwnerRecoveryRead { kind, round },
                );
                pending += 1;
                rereads_record = true;
            }
        }
        if let Some(a) = self.attempt_mut() {
            a.round = round;
            a.pending_reads = pending;
            a.reconcile_round = rereads_record.then_some(round);
            a.round_conflict = false;
            a.round_veto_unanswered = false;
            a.round_record_missing = false;
        }
    }

    // ----------------------------------------------------------------------------------------------- reads

    /// One read of the current round came back (`None`: refused or unreachable for good; it supplies no evidence).
    pub(crate) fn owner_read_done(&mut self, kind: u8, round: u32, got: Option<ReadAnswer>) {
        let Some(a) = self.attempt() else { return };
        if a.round != round || a.pending_reads == 0 {
            return; // an answer to an earlier round counts for nothing
        }
        if kind == 1 {
            if let Some(a) = self.attempt_mut() {
                a.round_veto_unanswered |= got.is_none();
                a.veto_page_full |= got
                    .as_ref()
                    .is_some_and(|(_, items)| items.len() >= UNCLASSIFIED_VETO_LIMIT);
            }
            if let Some((_, items)) = got {
                for v in items {
                    self.owner_observe_veto(&v);
                }
            }
        } else {
            match got {
                Some((_, items)) if matches!(items.as_slice(), [_, _]) => {
                    self.owner_observe_record(&items[1]);
                }
                _ if kind == OWNER_PRIMARY_RECORD_READ => {
                    if let Some(a) = self.attempt_mut() {
                        a.round_record_missing = true;
                    }
                }
                _ => {}
            }
        }
        if let Some(a) = self.attempt_mut() {
            a.pending_reads = a.pending_reads.saturating_sub(1);
        }
        self.owner_evaluate();
    }

    /// A veto from a board. Only a veto by a live controller of the pinned parent head, under the credential that head
    /// commits to, for THIS request and epoch counts; everything else is ignored.
    pub(super) fn owner_observe_veto(&mut self, signed: &[u8]) {
        let Some((head, creds, policy)) = self.attempt_ctx() else {
            return;
        };
        let Ok(id) = recovery::veto_signer(signed) else {
            return;
        };
        let Some(key) = watch::live(&head, &id)
            .then(|| watch::committed_key(&head, &creds, &id))
            .flatten()
        else {
            return;
        };
        let Ok(veto) = recovery::open_veto(signed, &id, &key) else {
            return;
        };
        let Some(a) = self.attempt_mut() else { return };
        if veto.account_id != head.account_id
            || veto.recovery_epoch != policy.epoch()
            || hex(&veto.request_digest) != a.obs.digest
            || a.obs.vetoes.len() >= 16
        {
            return;
        }
        self.st.app.close_owner_attempt(AttemptState::Vetoed);
    }

    /// The record read again before adoption. Same bytes: affirmative. An older generation: no evidence. A different
    /// lineage or other bytes at the same generation: a conflict. A newer head that verifies from the pinned parent
    /// supersedes the request (it ends); one that still needs evidence keeps the device restricted.
    fn owner_observe_record(&mut self, envelope: &[u8]) {
        let Some(j) = self.st.app.recovery_join.clone() else {
            return;
        };
        let (Some(root), Some(place)) = (
            unhex(&j.root)
                .ok()
                .and_then(|b| <[u8; 32]>::try_from(b).ok()),
            j.place.clone(),
        ) else {
            return;
        };
        // The record at a Home other than the first one is keyed by that Home's own scope; this device only re-reads
        // the places it knows a scope for, and opens each with that scope.
        let scopes: Vec<[u8; 32]> = std::iter::once(place.scope.clone())
            .chain(
                j.attempt
                    .iter()
                    .flat_map(|a| a.homes.iter().map(|h| h.scope.clone())),
            )
            .filter_map(|s| unhex(&s).ok().and_then(|b| <[u8; 32]>::try_from(b).ok()))
            .collect();
        for scope in scopes {
            let keys = RecordKeys::derive(&root, &scope);
            let Ok(plain) = rr::open_envelope(&keys, &scope, envelope) else {
                continue;
            };
            let Ok(Plain::Record(r)) = rr::read_plaintext(&plain) else {
                continue;
            };
            let Some(v) = self.accept_record(&root, &r, j.checkpoint.as_ref()) else {
                continue;
            };
            let lineage = hex(&v.head.account_id);
            let scope_id = hex(&scope);
            let Some(a) = self.attempt().cloned() else {
                return;
            };
            let observed_hash = hex(&v.head.hash());
            let observation = OwnerHeadObservation {
                head: CheckpointRec {
                    account_id: lineage.clone(),
                    generation: v.head.generation,
                    acs_hash: observed_hash.clone(),
                },
                scope: scope_id.clone(),
                record_generation: r.generation,
            };
            if j.checkpoint.as_ref().is_some_and(|cp| {
                cp.account_id != lineage
                    || v.states
                        .iter()
                        .any(|s| s.generation == cp.generation && hex(&s.hash()) != cp.acs_hash)
            }) {
                if let Some(a) = self.attempt_mut() {
                    a.round_conflict = true;
                    if j.checkpoint
                        .as_ref()
                        .is_some_and(|cp| cp.account_id == lineage)
                    {
                        Self::remember_owner_head(a, observation);
                    }
                }
                return;
            }
            match self.apply_floor(&scope_id, &keys.locator, &lineage, r.generation, &plain) {
                Ok(()) => {}
                Err(JoinStage::OutOfDate) => {
                    if observed_hash != a.parent
                        && v.head.generation >= a.parent_generation
                        && let Some(a) = self.attempt_mut()
                    {
                        Self::remember_owner_head(a, observation);
                    }
                    return;
                }
                Err(_) => {
                    let floor = self
                        .st
                        .app
                        .recovery_floors
                        .get(&Self::floor_key(&scope_id, &keys.locator))
                        .map(|f| f.generation);
                    if let Some(a) = self.attempt_mut() {
                        a.round_conflict = true;
                        a.snapshot_conflict_generation = a.snapshot_conflict_generation.max(floor);
                        if observed_hash != a.parent {
                            Self::remember_owner_head(a, observation);
                        }
                    }
                    return;
                }
            }
            if observed_hash == a.parent {
                if let Some(current) = self.st.app.recovery_join.as_mut() {
                    current.remember_sealed_list(&scope_id, &r);
                }
                // A higher refresh of the same parent supersedes the advisory snapshot.
                if let Some(current) = self.st.app.recovery_join.as_mut()
                    && current
                        .record
                        .as_ref()
                        .and_then(|p| unhex(p).ok())
                        .and_then(|p| rr::read_plaintext(&p).ok())
                        .is_none_or(
                            |p| matches!(p, Plain::Record(old) if r.generation > old.generation),
                        )
                {
                    current.record = Some(hex(&plain).into());
                }
                return;
            }
            if v.head.generation < a.parent_generation
                && a.chain.iter().any(|s| {
                    unhex(s)
                        .ok()
                        .and_then(|s| super::ceremony::chain_head(&s))
                        .is_some_and(|s| s.hash() == v.head.hash())
                })
            {
                return; // The older saved record is already an ancestor of this verified parent.
            }
            // A different head. It supersedes the request only when it verifies as an extension of the parent.
            let Some((parent, creds, _)) = self.attempt_ctx() else {
                if let Some(a) = self.attempt_mut() {
                    Self::remember_owner_head(a, observation);
                }
                return;
            };
            let later: Vec<Vec<u8>> = r
                .evidence
                .carried()
                .filter(|s| {
                    rr::signed_body(s)
                        .ok()
                        .and_then(|b| Acs::from_body(&b).ok())
                        .is_some_and(|x| x.generation > a.parent_generation)
                })
                .cloned()
                .collect();
            let mut all = creds.clone();
            all.extend(r.evidence.credentials.iter().cloned());
            let extends = !later.is_empty()
                && control::verify_extension_partial(parent, &later, 1, &all, &[])
                    .is_ok_and(|(head, pending)| pending.is_none() && head.hash() == v.head.hash());
            if extends {
                self.st.app.close_owner_attempt(AttemptState::Stale);
            } else if let Some(a) = self.attempt_mut() {
                Self::remember_owner_head(a, observation);
            }
            return;
        }
    }

    fn remember_owner_head(a: &mut OwnerAttemptRec, observation: OwnerHeadObservation) {
        if let Some(prior) = a
            .competing_heads
            .iter_mut()
            .find(|p| p.head == observation.head && p.scope == observation.scope)
        {
            prior.record_generation = prior.record_generation.max(observation.record_generation);
        } else if a.competing_heads.len() < 16 {
            a.competing_heads.push(observation);
        } else {
            a.competing_heads_full = true;
        }
    }

    // ------------------------------------------------------------------------------------------- the timer

    /// Credit the host's reading, resend at 1/3 and 2/3, poll the boards, and when the interval has run start the
    /// reconcile round that precedes adoption.
    pub(crate) fn owner_tick(&mut self, mono: &MonotonicSample) {
        self.expire_cancelled_floors(mono);
        if self
            .attempt()
            .is_none_or(|a| a.state != AttemptState::Waiting)
        {
            return;
        }
        let Some(a) = self.attempt_mut() else { return };
        watch::credit(&mut a.obs, mono);
        let (credited, resends, polled, pending, reconciling, last_post) = (
            a.obs.credited_ms,
            a.resends,
            a.polled_ms,
            a.pending_reads,
            a.reconcile_round.is_some(),
            a.last_request_post_ms,
        );
        let delay_ms = self
            .attempt_ctx()
            .map_or(recovery::DEFAULT_DELAY_SECONDS, |(_, _, p)| p.delay_seconds)
            * 1000;
        let due = |n: u64| credited >= delay_ms / 3 * n && delay_ms > 0;
        let resend_mark = if due(2) { 2 } else { u8::from(due(1)) };
        let refresh_due =
            last_post.is_none_or(|last| self.now_ms.saturating_sub(last) >= REQUEST_REFRESH_MS);
        if resend_mark > resends || refresh_due {
            if let Some(a) = self.attempt_mut() {
                a.resends = resend_mark.max(resends);
            }
            self.owner_post_all();
        }
        if pending == 0 && !reconciling {
            if self.owner_complete_ready() {
                self.owner_reconcile_now();
            } else if credited.saturating_sub(polled) >= POLL_CREDIT_MS {
                if let Some(a) = self.attempt_mut() {
                    a.polled_ms = credited;
                }
                self.owner_round(false);
            }
        }
    }

    /// Would the held successor verify as complete right now: this device's own interval run, no veto, and the pin held.
    fn owner_complete_ready(&self) -> bool {
        let (Some(j), Some(a), Some((head, creds, policy))) = (
            self.st.app.recovery_join.as_ref(),
            self.attempt(),
            self.attempt_ctx(),
        ) else {
            return false;
        };
        let Some(held) = a.obs.successor.clone() else {
            return false;
        };
        j.evidence == EvidenceStage::Pinned
            && matches!(
                watch::verify_held(&head, &creds, &policy, &a.obs, &held),
                Ok(watch::Held::Complete)
            )
    }

    /// After a round: a veto or a supersession ends the attempt; otherwise, a finished reconcile round with no conflict
    /// adopts the successor.
    fn owner_evaluate(&mut self) {
        let Some(a) = self.attempt().cloned() else {
            return;
        };
        if a.state != AttemptState::Waiting || a.pending_reads > 0 {
            return;
        }
        if a.reconcile_round == Some(a.round) {
            if let Some(a) = self.attempt_mut() {
                a.reconcile_round = None;
            }
            if a.round_conflict
                || a.has_competing_heads()
                || ((a.veto_page_full || a.round_veto_unanswered || a.round_record_missing)
                    && !a.controller_approved)
                || !self.owner_complete_ready()
            {
                return;
            }
            self.owner_adopt();
        }
    }

    // ---------------------------------------------------------------------------------------------- adoption

    /// Install the account: the tentative device becomes `st.device`, the chain gains the verified successor with the
    /// evidence for its recovery link, the recovery policy rotates and the old devices are revoked by the successor's
    /// own shape. All of it is checked first and applied in this one transaction; any failure changes nothing.
    fn owner_adopt(&mut self) -> bool {
        let (Some(j), Some(a), Some((head, creds, policy))) = (
            self.st.app.recovery_join.clone(),
            self.attempt().cloned(),
            self.attempt_ctx(),
        ) else {
            return false;
        };
        let Some(held) = a.obs.successor.clone() else {
            return false;
        };
        let (Ok(req_bytes), Ok(child), Ok(next_body), Ok(cred_body)) = (
            unhex(&a.obs.request),
            unhex(&held.child),
            unhex(&held.next_policy),
            unhex(&held.credential),
        ) else {
            return false;
        };
        // Re-validate the request against the parent and the target once more (V-002).
        let Ok(req) = recovery::open_request(&req_bytes, policy.recovery_key().unwrap_or_default())
        else {
            return false;
        };
        if watch::is_stale(&head, &policy, &req) || j.evidence != EvidenceStage::Pinned {
            return false;
        }
        if !matches!(
            watch::verify_held(&head, &creds, &policy, &a.obs, &held),
            Ok(watch::Held::Complete)
        ) {
            return false;
        }
        let Some(child_hash) = cbor::decode(&child)
            .ok()
            .and_then(|v| Acs::from_body(v.get(1).ok()?.b().ok()?).ok())
            .map(|c| c.hash())
        else {
            return false;
        };
        let link = RecoveryLinkRec {
            child_hash: hex(&child_hash),
            policy: a.policy.clone(),
            next_policy: held.next_policy.clone(),
            request: a.obs.request.clone(),
            elapsed_seconds: a.obs.credited_ms / 1000,
        };
        let mut chain = a.chain.clone();
        chain.push(held.child.clone());
        let mut all_creds = a.creds.clone();
        if !all_creds.contains(&held.credential) {
            all_creds.push(held.credential.clone());
        }
        let verify = |chain: &[Hex], creds: &[Hex], links: &[RecoveryLinkRec]| {
            let c: Vec<Vec<u8>> = chain.iter().map(|x| unhex(x).ok()).collect::<Option<_>>()?;
            let d: Vec<Vec<u8>> = creds.iter().map(|x| unhex(x).ok()).collect::<Option<_>>()?;
            let ev: Vec<control::RecoveryLinkEvidence> = links
                .iter()
                .filter_map(|l| {
                    Some(control::RecoveryLinkEvidence {
                        child_hash: unhex(&l.child_hash).ok()?.try_into().ok()?,
                        policy: unhex(&l.policy).ok()?,
                        next_policy: unhex(&l.next_policy).ok()?,
                        request: unhex(&l.request).ok()?,
                        elapsed_seconds: l.elapsed_seconds,
                    })
                })
                .collect();
            let head = verify_owner_chain(&c, &d, &ev, j.checkpoint.as_ref())?;
            let local_anchor = if let Some(pin) = &j.checkpoint {
                if control::verify_chain_with(&c, &d, &ev).is_ok() {
                    None
                } else {
                    Some((checkpoint_index(&c, pin)?, pin.clone()))
                }
            } else {
                None
            };
            Some((head, local_anchor))
        };
        let mut links = a.links.clone();
        links.push(link);
        let Some((new_head, local_anchor)) =
            verify(&chain, &all_creds, &links).filter(|(h, _)| h.hash() == child_hash)
        else {
            return false;
        };
        let Some(mut dev) = unhex(&a.device)
            .ok()
            .and_then(|b| crate::crypto::store::Device::from_bytes(&b).ok())
        else {
            return false;
        };
        // The device's credential must be exactly what the verified head commits to.
        let mine = Credential::from_body(&cred_body).ok();
        if mine.as_ref().map(Credential::hash) != Some(dev.credential().hash())
            || !new_head.control.contains(&dev.device_id)
            || hex(&dev.credential().hash()) != a.target
        {
            return false;
        }
        // Verified: apply.
        let now_s = self.now_s();
        dev.account_id = new_head.account_id;
        dev.acs_generation = new_head.generation;
        dev.bundle_expires_at = now_s + BUNDLE_TTL_S;
        dev.rotation_at = now_s;
        let up = dev.generate_one_time(ONE_TIME_KEYS, ONE_TIME_KEYS, self.rng);
        let call = NetCall::PublishKeyMaterial {
            device_id: dev.device_id.to_vec(),
            bundle: up.bundle,
            opks: up.opks,
            pqopks: up.pqopks,
        };
        self.st.app.device_meta.insert(
            hex(&dev.device_id),
            DeviceMeta {
                label: "This device".into(),
                enrolled_at: self.now_ms,
            },
        );
        self.st.app.acs_checkpoint = local_anchor.map(|(index, pin)| {
            chain.drain(..index);
            pin
        });
        self.st.app.acs_chain = chain;
        self.st.app.acs_credentials = all_creds;
        self.st.app.recovery_links = links;
        self.st.app.recovery_policy = Some(held.next_policy.clone());
        self.st.app.recovery_key_saved = true;
        self.st.app.recovery_writer.recovered_with_sheet = true;
        self.st.app.created_at = self.now_ms;
        // What the sealed lists and the second code say about the contacts (ADR-0442).
        let parent = hex(&head.hash());
        let lists: Vec<SealedListRec> = j
            .sealed_lists
            .iter()
            .filter(|l| {
                l.head_hash == parent
                    && a.snapshot_conflict_generation
                        .is_none_or(|g| l.record_generation > g)
            })
            .cloned()
            .collect();
        let was_sealed = !j.sealed_lists.is_empty();
        let opened = j.open_with_code(&lists);
        self.st.app.relationship_code = was_sealed || j.relationship_key.is_some();
        // A sealed list was written under Maximum Privacy: recovering never lowers the level.
        if was_sealed {
            self.st.app.privacy_level = Some(crate::api::PrivacyPolicyLevel::Maximum);
        }
        // The key sheet is the person's own: this device holds the root, so it can keep the record current again.
        if let (Some(place), Some(root)) = (
            j.place.as_ref(),
            unhex(&j.root)
                .ok()
                .and_then(|b| <[u8; 32]>::try_from(b).ok()),
        ) && let Some(scope) = unhex(&place.scope)
            .ok()
            .and_then(|b| <[u8; 32]>::try_from(b).ok())
        {
            let kit = rr::RecoveryKit::make(
                &root,
                scope,
                &place.host,
                place.port,
                RecoveryPolicy::from_body(&next_body)
                    .map(|p| p.epoch())
                    .unwrap_or(a.epoch + 1),
                arr32(self.rng),
                // No second key: no record is written until a new safety code, which draws its own.
                None,
            );
            self.st.app.recovery_kit = Some(SecretHex::from(hex(&kit.to_bytes())));
            self.st.app.recovery_writer.enabled = true;
            self.st.app.recovery_writer.authored = true;
        }
        self.st.app.relationship_restore = None;
        let restored = if j.relationship_key.is_some() || was_sealed {
            opened
        } else {
            // Without a second code, a clear list from the record of the adopted head.
            self.owner_record().and_then(|record| {
                let current = record.head.state_hash == head.hash()
                    && a.snapshot_conflict_generation
                        .is_none_or(|g| record.generation > g);
                match record.relationships {
                    rr::Relationships::Plain(s) if current => Some((record.generation, s)),
                    _ => None,
                }
            })
        };
        let bundle = SuccessorBundle {
            child,
            next_policy: next_body,
            credential: cred_body,
        };
        let bridge: Vec<_> = a.chain.iter().filter_map(|c| unhex(c).ok()).collect();
        let notice = recovery_peer::build_notice(
            &policy.body(),
            &req_bytes,
            &bridge,
            &creds,
            Some(&bundle),
            &[],
        );
        self.st.app.locked_contacts = None;
        if let Some((generation, snapshot)) = restored {
            if let Some(notice) = &notice {
                self.owner_deposit_notices(&snapshot, notice, Purpose::Ack);
            }
            self.st.app.relationship_restore = Some(recovery_second_code::restore_from(
                hex(&child_hash),
                generation,
                snapshot,
                new_head.account_id,
                &Default::default(),
            ));
        } else if !lists.is_empty()
            && let Some(sheet) = j.sheet_binding()
        {
            // Still sealed: keep them, and the notice, until the second code is typed.
            self.st.app.locked_contacts = Some(LockedContacts {
                sheet,
                lists,
                notice: notice.as_deref().map(hex),
                successor: hex(&child_hash),
            });
        }
        self.st.device = Some(dev);
        self.st.app.recovery_join = None;
        self.enqueue(call, Purpose::PublishKeys);
        true
    }
}
