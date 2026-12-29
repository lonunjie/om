// SPDX-License-Identifier: MPL-2.0
//! The ADR-0163 group commit journal, persisted in `AppState.group_journal`.
//!
//! States (local implementation semantics, not wire): `INTENT_DURABLE -> CANDIDATE_PREPARED ->
//! PUBLISHED_UNCONFIRMED -> ACCEPTED`, with terminal alternatives `SUPERSEDED` and `ABANDONED`. For a UI they read
//! as [`Outcome`]: the first three are `Pending`, `ACCEPTED` is `Committed`, the other two are `Failed`.
//!
//! What the journal guarantees (GROUP_COMMIT_AND_STATE_CONVERGENCE section 5):
//!
//! 1. The authenticated intent and its parent `(state hash, epoch)` are durable before a Commit exists ([`begin`]).
//! 2. The exact Commit bytes, the signed binding, the Welcome and the engine's tentative state (inside its snapshot,
//!    saved in the same `AppState` write) are durable before anything is published ([`prepare`]).
//! 3. A relay acknowledgement is never acceptance: [`published`] only records transport progress.
//! 4. After a crash the recorded parent decides: still canonical, the exact bytes are replayed ([`replay`]);
//!    otherwise the candidate is superseded, never regenerated ([`recover`]).
//! 5. Acceptance promotes the engine, the group head and the idempotency marker in one `AppState` write
//!    ([`accept`]); a re-observed accepted commit does nothing ([`ReceiveOutcome::Duplicate`]).
//! 6. While a candidate is prepared or published the group is not sendable ([`AppState::group_may_send`]).
//! 7. A lost prepared state fails closed: the entry is abandoned and no equivalent bytes are rebuilt.
//!
//! Each `AppState` method here checks everything that can fail before it writes, so an error leaves the state as it
//! was. The engine is separate from `AppState`; where an engine call precedes a write, the engine call is undone
//! (`discard_pending`) if the write cannot happen.
//!
//! [`begin`]: crate::state::AppState::group_journal_begin
//! [`prepare`]: crate::state::AppState::group_journal_prepare
//! [`published`]: crate::state::AppState::group_journal_published
//! [`replay`]: crate::state::AppState::group_journal_replay
//! [`recover`]: crate::state::AppState::group_journal_recover
//! [`accept`]: crate::state::AppState::group_journal_accept

use super::binding::{
    BindingParams, KIND_COORDINATOR_SEQUENCED, KIND_KEY_UPDATE, KIND_MIGRATION, KIND_RECOVERY,
    binding_body, mls_commit_hash, sign_binding, verify_binding,
};
use super::converge::Rank;
use super::migration::{
    LimitMove, OldGroup, Policy, apply_limit_move, migration_signer, prepare_limit_move,
    registry_pins, verify_migration,
};
use super::mls::{CryptoEnv, GroupCrypto};
use super::{Binding, GroupError, GroupState, Intent, Principal, R, b, err, op, req};
use crate::crypto::sig::DeviceSigner;
use crate::crypto::{hex, unhex};
use serde::{Deserialize, Serialize};

/// Terminal entries kept after pruning (most recent by key order of insertion is not tracked: oldest ids go first).
const KEEP_TERMINAL: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JournalState {
    IntentDurable,
    CandidatePrepared,
    PublishedUnconfirmed,
    Accepted,
    Superseded,
    Abandoned,
}

/// The semantic class a UI sees (ADR-0163 section 5, reduced to what a commit can be).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Pending,
    Committed,
    Failed,
}

impl JournalState {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Accepted | Self::Superseded | Self::Abandoned)
    }

    pub fn outcome(self) -> Outcome {
        match self {
            Self::Accepted => Outcome::Committed,
            Self::Superseded | Self::Abandoned => Outcome::Failed,
            _ => Outcome::Pending,
        }
    }
}

/// The exact material of a prepared candidate (all hex; never rebuilt).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub commit: String,
    pub welcome: Option<String>,
    /// The `signed-GroupCommitBinding`.
    pub signed_binding: String,
    pub commit_hash: String,
    pub resulting_epoch: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub intent_id: String,
    pub conversation_id: String,
    pub state: JournalState,
    /// The canonical `GroupControlIntent` body (hex).
    pub intent_body: String,
    /// The acting account (hex), the verified signer's account, evaluated at the parent.
    pub actor_account: String,
    pub parent_state_hash: String,
    pub parent_epoch: u64,
    pub candidate: Option<Candidate>,
    pub publish_attempts: u32,
    /// Why a terminal failure happened (a stable code).
    pub reason: Option<String>,
    /// The acting device's `signed-GroupControlIntent` the Commit frame carries (ADR-0189 1.4(a)).
    #[serde(default)]
    pub signed_intent: Option<String>,
    /// Set by the same Core step that stored the candidate: how many device-lane frames of this Commit are in the
    /// Core outbox. `Some` is G10 condition 1 (ADR-0189 section 2): the exact bytes, the binding, the intent and every
    /// destination's frames are durable together. Absent for an entry a flow-level caller drives by hand.
    #[serde(default)]
    pub queued: Option<u32>,
    /// ADR-0328 (ADR-0330): the `signed-GroupMigration` of an in-place limit-only move (hex). Such an entry carries no
    /// intent (`intent_body` and `actor_account` are empty); its candidate is the move's settings Commit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub migration: Option<String>,
    /// ADR-0331: a refresh of this device's own leaf. Like a move it carries no intent; its candidate is an update
    /// Commit bound by a kind-5 binding.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub key_update: bool,
    /// ADR-0367: the `signed-GroupReaddRequest` (hex) this Commit answers. Like a key update it carries no intent and
    /// changes no ACS field; its candidate replaces one device's leaf and is bound by a kind-3 binding.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub readd: Option<String>,
}

/// A Commit that changes a leaf and nothing else: no intent, the same roster before and after.
enum LeafChange<'a> {
    /// This device's own leaf (ADR-0331).
    Own,
    /// Another device's, by its own signed request (ADR-0367).
    Readd {
        device: &'a [u8],
        key_package: &'a [u8],
        request: &'a [u8],
    },
}

/// What a received leaf-only Commit must be.
pub(super) enum LeafExpected<'a> {
    Own,
    Readd(&'a super::mls::Endpoint),
}

/// What Core must do to publish: the exact prepared bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Publication {
    pub commit: Vec<u8>,
    pub welcome: Option<Vec<u8>>,
    pub signed_binding: Vec<u8>,
}

/// The MLS action an intent needs. It must agree with the intent's operation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CommitPlan {
    /// `member.admit`: add the devices behind these KeyPackages.
    Add(Vec<Vec<u8>>),
    /// `member.remove` / `member.leave`: remove these device leaves.
    Remove(Vec<Vec<u8>>),
    /// A policy or role change: no membership change, a self-update Commit (admission, security policy, roles).
    Update,
}

/// What restart reconciliation says to do with an open entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Recovery {
    /// Intent is durable and its parent is canonical, no Commit exists yet: prepare one.
    Prepare(String),
    /// Retransmit exactly these prepared bytes ([`AppState::group_journal_replay`]).
    Retransmit(String),
    /// The parent is no longer canonical: the entry is superseded; rebase a still-applicable reducing intent, or
    /// revalidate a non-reducing one, as a fresh intent.
    Superseded(String),
    /// The prepared state was lost: failed closed, reconcile and build a fresh authorized candidate.
    Abandoned(String),
}

/// What observing a received Commit did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReceiveOutcome {
    /// Applied to the canonical head; `superseded` names this device's own losing candidate, if there was one.
    Applied {
        epoch: u64,
        still_member: bool,
        superseded: Option<String>,
    },
    /// The accepted Commit was seen before: nothing repeated.
    Duplicate,
    /// This is this device's own candidate coming back: call `group_journal_accept`.
    OwnCandidate(String),
    /// A same-parent candidate of this device is canonical by the ADR-0173 key; the received one is inert here.
    Loses,
}

fn h(x: &[u8]) -> String {
    hex(x)
}

fn un(x: &str) -> R<Vec<u8>> {
    unhex(x).map_err(|_| GroupError("record_corrupt"))
}

fn mls<T>(r: Result<T, super::mls::MlsError>) -> R<T> {
    r.map_err(|e| GroupError(e.0))
}

impl crate::state::AppState {
    /// Bind the MLS `group_id` of a conversation (once).
    pub fn group_bind_mls_id(&mut self, conversation_id: &[u8], group_id: &[u8]) -> R<()> {
        let key = h(conversation_id);
        match self.group_mls_ids.get(&key) {
            Some(x) if *x == h(group_id) => Ok(()),
            Some(_) => err("mls_id_rebound"),
            None => {
                self.group_mls_ids.insert(key, h(group_id));
                Ok(())
            }
        }
    }

    pub fn group_mls_id(&self, conversation_id: &[u8]) -> R<Vec<u8>> {
        un(self
            .group_mls_ids
            .get(&h(conversation_id))
            .ok_or(GroupError("unknown_group"))?)
    }

    /// Whether application messages may be sent: false while a candidate for this group is prepared or published
    /// (ADR-0163 rule 6, "no tentative-branch messaging").
    pub fn group_may_send(&self, conversation_id: &[u8]) -> bool {
        let c = h(conversation_id);
        !self.group_journal.values().any(|e| {
            e.conversation_id == c
                && matches!(
                    e.state,
                    JournalState::CandidatePrepared | JournalState::PublishedUnconfirmed
                )
        })
    }

    fn open_entry_for(&self, conversation_id: &str) -> Option<&JournalEntry> {
        self.group_journal
            .values()
            .find(|e| e.conversation_id == conversation_id && !e.state.is_terminal())
    }

    fn parent_is_canonical(&self, e: &JournalEntry) -> R<bool> {
        let head = self
            .group(&un(&e.conversation_id)?)?
            .ok_or(GroupError("unknown_group"))?;
        Ok(h(&head.hash()) == e.parent_state_hash && head.mls_epoch_ref == e.parent_epoch)
    }

    fn entry(&self, intent_id: &str) -> R<&JournalEntry> {
        self.group_journal
            .get(intent_id)
            .ok_or(GroupError("unknown_intent"))
    }

    fn prune_journal(&mut self) {
        let terminal: Vec<String> = self
            .group_journal
            .iter()
            .filter(|(_, e)| e.state.is_terminal())
            .map(|(k, _)| k.clone())
            .collect();
        if terminal.len() > KEEP_TERMINAL {
            for k in &terminal[..terminal.len() - KEEP_TERMINAL] {
                self.group_journal.remove(k);
            }
        }
    }

    /// Step 1, INTENT_DURABLE. Records the intent against the current head after proving it would apply there.
    /// Idempotent for the same intent id and body; refuses a second open entry for the group (`journal_busy`).
    pub fn group_journal_begin(
        &mut self,
        intent_body: &[u8],
        actor_account: &[u8],
    ) -> R<JournalEntry> {
        let intent = Intent::decode(intent_body)?;
        let id = h(&intent.intent_id);
        if let Some(e) = self.group_journal.get(&id) {
            return if e.intent_body == h(intent_body) {
                Ok(e.clone())
            } else {
                err("intent_id_reused")
            };
        }
        let head = self
            .group(&intent.conversation_id)?
            .ok_or(GroupError("unknown_group"))?;
        let actor = Principal::account(actor_account.to_vec());
        // Authorization and shape are evaluated at the parent now; a refused intent is never made durable.
        self.group_apply_at(&head, &intent, &actor, head.mls_epoch_ref + 1)?;
        let conv = h(&intent.conversation_id);
        if self.open_entry_for(&conv).is_some() {
            return err("journal_busy");
        }
        let e = JournalEntry {
            intent_id: id.clone(),
            conversation_id: conv,
            state: JournalState::IntentDurable,
            intent_body: h(intent_body),
            actor_account: h(actor_account),
            parent_state_hash: h(&head.hash()),
            parent_epoch: head.mls_epoch_ref,
            candidate: None,
            publish_attempts: 0,
            reason: None,
            signed_intent: None,
            queued: None,
            migration: None,
            key_update: false,
            readd: None,
        };
        self.group_journal.insert(id, e.clone());
        Ok(e)
    }

    /// Step 2, CANDIDATE_PREPARED. Creates the pending Commit, builds and signs the binding, and stores the exact
    /// bytes together with the engine snapshot (which holds the tentative state) in this one write.
    pub fn group_journal_prepare(
        &mut self,
        intent_id: &str,
        plan: &CommitPlan,
        binding_kind: u64,
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
        signer: &DeviceSigner,
    ) -> R<Publication> {
        let e = self.entry(intent_id)?.clone();
        if e.state != JournalState::IntentDurable {
            return err("bad_journal_state");
        }
        if binding_kind == KIND_RECOVERY {
            return err("recovery_unsupported");
        }
        if binding_kind == KIND_MIGRATION {
            // A migration carries no intent; it goes through groups::migration (ADR-0286).
            return err("migration_not_intent");
        }
        if binding_kind == KIND_KEY_UPDATE {
            // A key update carries no intent; it goes through `group_journal_prepare_key_update` (ADR-0331).
            return err("key_update_not_intent");
        }
        if !self.parent_is_canonical(&e)? {
            return err("stale_parent");
        }
        let conv = un(&e.conversation_id)?;
        let group_id = self.group_mls_id(&conv)?;
        let intent = Intent::decode(&un(&e.intent_body)?)?;
        let head = self.group(&conv)?.ok_or(GroupError("unknown_group"))?;
        let actor = Principal::account(un(&e.actor_account)?);
        let next = self.group_apply_at(&head, &intent, &actor, head.mls_epoch_ref + 1)?;
        match (intent.operation, plan) {
            (op::MEMBER_ADMIT | op::DEVICE_ADD, CommitPlan::Add(_))
            | (
                op::MEMBER_REMOVE | op::MEMBER_LEAVE | op::DEVICE_REMOVE_REVOKED,
                CommitPlan::Remove(_),
            )
            | (
                op::PROFILE_SET
                | op::ROLE_DEFINE
                | op::ROLE_ASSIGN
                | op::ADMISSION_SET
                | op::SECURITY_POLICY_SET
                | op::GOVERNANCE_SET
                | op::DISAPPEARING_TIMER_SET
                | op::INVITE_LINK_ISSUE
                | op::INVITE_LINK_REVOKE
                | op::DELIVERY_SET
                | op::TOPIC_MODERATOR_ADD
                | op::TOPIC_MODERATOR_REMOVE,
                CommitPlan::Update,
            ) => {}
            // A bot with no leaf left goes from the roster alone (ADR-0444).
            (op::MEMBER_REMOVE, CommitPlan::Update)
                if self.bot_without_leaves(&conv, &intent)? => {}
            // A ban takes a member out in the same Commit; every other moderation change moves no leaf (ADR-0371).
            (o, CommitPlan::Remove(_)) if self.ban_removes(&head, o, &intent)? => {}
            (o, CommitPlan::Update)
                if super::moderation::is_operation(o)
                    && !self.ban_removes(&head, o, &intent)? => {}
            _ => return err("plan_mismatch"),
        }
        if matches!(intent.operation, op::DEVICE_ADD | op::DEVICE_REMOVE_REVOKED) {
            let device = b(req(&intent.args, 2)?)?;
            let valid = match plan {
                CommitPlan::Add(kps) if kps.len() == 1 => {
                    let endpoint = mls(engine.key_package_endpoint(&kps[0]))?;
                    let (target, _) = super::target_of(&intent.args)?;
                    // The newest state counts for a change of this device's own making.
                    endpoint.device == device
                        && self
                            .group_bind(&hex(&conv), &[endpoint], Some(&target.id))
                            .is_ok()
                }
                CommitPlan::Remove(devs) => devs.as_slice() == [device],
                _ => false,
            };
            if !valid {
                return err("plan_mismatch");
            }
        }
        if mls(engine.epoch(&group_id))? != e.parent_epoch {
            return err("epoch_mismatch");
        }
        let prepared = mls(match plan {
            CommitPlan::Add(kps) => engine.add_commit(env, &group_id, kps),
            CommitPlan::Remove(devs) => engine.remove_commit(env, &group_id, devs),
            CommitPlan::Update => engine.update_commit(env, &group_id),
        })?;
        let built = (|| -> R<(Vec<u8>, Vec<u8>)> {
            if prepared.resulting_epoch != e.parent_epoch + 1 {
                return err("epoch_step");
            }
            let body = binding_body(&BindingParams {
                conversation_id: conv.clone(),
                binding_kind,
                reducing: intent.reducing,
                previous_state_hash: head.hash(),
                previous_state_version: head.state_version,
                previous_mls_epoch: e.parent_epoch,
                resulting_mls_epoch: prepared.resulting_epoch,
                intent_hash: Some(Intent::hash_of_body(&un(&e.intent_body)?)),
                mls_commit_hash: mls_commit_hash(&prepared.commit),
                resulting_state_hash: next.hash(),
                committer_device: engine.device_id().to_vec(),
                readded_devices: Vec::new(),
            })?;
            let rnd = crate::crypto::rng::arr32(env.rng);
            let signed = sign_binding(signer, engine.device_id(), &body, rnd);
            Ok((body, signed))
        })();
        let (_body, signed) = match built {
            Ok(x) => x,
            Err(x) => {
                let _ = engine.discard_pending(&group_id);
                return Err(x);
            }
        };
        let entry = self
            .group_journal
            .get_mut(intent_id)
            .expect("entry checked above");
        entry.candidate = Some(Candidate {
            commit: h(&prepared.commit),
            welcome: prepared.welcome.as_ref().map(|w| h(w)),
            signed_binding: h(&signed),
            commit_hash: h(&mls_commit_hash(&prepared.commit)),
            resulting_epoch: prepared.resulting_epoch,
        });
        entry.state = JournalState::CandidatePrepared;
        self.group_crypto_save(engine);
        Ok(Publication {
            commit: prepared.commit,
            welcome: prepared.welcome,
            signed_binding: signed,
        })
    }

    /// Record that the candidate was handed to transport (also each retry). Transport progress only.
    pub fn group_journal_published(&mut self, intent_id: &str) -> R<()> {
        let e = self.entry(intent_id)?;
        if !matches!(
            e.state,
            JournalState::CandidatePrepared | JournalState::PublishedUnconfirmed
        ) {
            return err("bad_journal_state");
        }
        let e = self.group_journal.get_mut(intent_id).expect("checked");
        e.state = JournalState::PublishedUnconfirmed;
        e.publish_attempts += 1;
        Ok(())
    }

    /// The exact prepared bytes for a retry, only while the recorded parent is canonical and the engine still holds
    /// the identical pending Commit. Anything else is an error and nothing is rebuilt.
    pub fn group_journal_replay(
        &self,
        intent_id: &str,
        engine: &dyn GroupCrypto,
    ) -> R<Publication> {
        let e = self.entry(intent_id)?;
        if !matches!(
            e.state,
            JournalState::CandidatePrepared | JournalState::PublishedUnconfirmed
        ) {
            return err("bad_journal_state");
        }
        if !self.parent_is_canonical(e)? {
            return err("stale_parent");
        }
        let c = e.candidate.as_ref().ok_or(GroupError("record_corrupt"))?;
        let commit = un(&c.commit)?;
        let group_id = self.group_mls_id(&un(&e.conversation_id)?)?;
        match mls(engine.pending(&group_id))? {
            Some(p) if p.commit == commit => Ok(Publication {
                commit,
                welcome: c.welcome.as_deref().map(un).transpose()?,
                signed_binding: un(&c.signed_binding)?,
            }),
            _ => err("candidate_unrecoverable"),
        }
    }

    fn finish(
        &mut self,
        intent_id: &str,
        engine: &mut dyn GroupCrypto,
        state: JournalState,
        reason: &str,
    ) -> R<()> {
        let e = self.entry(intent_id)?.clone();
        if e.state.is_terminal() {
            return err("bad_journal_state");
        }
        if e.candidate.is_some() {
            let gid = self.group_mls_id(&un(&e.conversation_id)?)?;
            if mls(engine.pending(&gid))?.is_some() {
                mls(engine.discard_pending(&gid))?;
            }
            self.group_crypto_save(engine);
        }
        let e = self.group_journal.get_mut(intent_id).expect("checked");
        e.state = state;
        e.reason = Some(reason.to_string());
        self.prune_journal();
        Ok(())
    }

    /// SUPERSEDED: a same-parent candidate lost, or its parent moved. Its tentative state is dropped, never merged.
    pub fn group_journal_supersede(
        &mut self,
        intent_id: &str,
        engine: &mut dyn GroupCrypto,
        reason: &str,
    ) -> R<()> {
        self.finish(intent_id, engine, JournalState::Superseded, reason)
    }

    /// ABANDONED: no longer wanted, or its prepared state is lost.
    pub fn group_journal_abandon(
        &mut self,
        intent_id: &str,
        engine: &mut dyn GroupCrypto,
        reason: &str,
    ) -> R<()> {
        self.finish(intent_id, engine, JournalState::Abandoned, reason)
    }

    /// ACCEPTED: the ordering profile accepted this candidate. Promotes the engine (merge), the canonical head and
    /// the idempotency marker together; every check runs before the first change.
    pub fn group_journal_accept(
        &mut self,
        intent_id: &str,
        engine: &mut dyn GroupCrypto,
    ) -> R<GroupState> {
        let e = self.entry(intent_id)?.clone();
        if !matches!(
            e.state,
            JournalState::CandidatePrepared | JournalState::PublishedUnconfirmed
        ) {
            return err("bad_journal_state");
        }
        if !self.parent_is_canonical(&e)? {
            return err("stale_parent");
        }
        let c = e.candidate.as_ref().ok_or(GroupError("record_corrupt"))?;
        let conv = un(&e.conversation_id)?;
        let gid = self.group_mls_id(&conv)?;
        match mls(engine.pending(&gid))? {
            Some(p) if h(&p.commit) == c.commit => {}
            _ => return err("candidate_unrecoverable"),
        }
        let head = self.group(&conv)?.ok_or(GroupError("unknown_group"))?;
        if e.migration.is_some() || e.key_update || e.readd.is_some() {
            // ADR-0330, ADR-0331: an in-place move or a key update changes no ACS field; the head's epoch reference
            // follows the merged epoch.
            let kind = if e.key_update {
                KIND_KEY_UPDATE
            } else if e.readd.is_some() {
                KIND_RECOVERY
            } else {
                KIND_MIGRATION
            };
            let vb = verify_own_binding(c)?;
            if vb.binding_kind != kind || vb.resulting_mls_epoch != c.resulting_epoch {
                return err("record_corrupt");
            }
            let info = mls(engine.merge_pending(&gid))?;
            if info.epoch != c.resulting_epoch {
                return err("epoch_integrity");
            }
            let next = reanchor(&head, info.epoch);
            self.group_past_push(
                engine,
                &gid,
                &head,
                &vb,
                &verify_own_body(&un(&c.signed_binding)?)?,
                None,
            )?;
            self.groups
                .insert(e.conversation_id.clone(), super::GroupRec::of(&next));
            self.group_accepted
                .insert(e.conversation_id.clone(), c.commit_hash.clone());
            self.group_crypto_save(engine);
            self.group_journal
                .get_mut(intent_id)
                .expect("checked")
                .state = JournalState::Accepted;
            self.prune_journal();
            return Ok(next);
        }
        let intent = Intent::decode(&un(&e.intent_body)?)?;
        let actor = Principal::account(un(&e.actor_account)?);
        let next = self.group_apply_at(&head, &intent, &actor, e.parent_epoch + 1)?;
        let vb = verify_own_binding(c)?;
        if vb.resulting_state_hash != next.hash() {
            return err("resulting_state_mismatch");
        }
        let info = mls(engine.merge_pending(&gid))?;
        if info.epoch != c.resulting_epoch {
            // The engine has merged; this cannot be undone here, so it is a hard integrity failure.
            return err("epoch_integrity");
        }
        let mine = Some((e.intent_id.clone(), e.intent_body.clone()));
        self.group_past_push(
            engine,
            &gid,
            &head,
            &vb,
            &verify_own_body(&un(&c.signed_binding)?)?,
            mine,
        )?;
        self.groups
            .insert(e.conversation_id.clone(), super::GroupRec::of(&next));
        self.group_accepted
            .insert(e.conversation_id.clone(), c.commit_hash.clone());
        self.group_crypto_save(engine);
        let entry = self.group_journal.get_mut(intent_id).expect("checked");
        entry.state = JournalState::Accepted;
        self.prune_journal();
        Ok(next)
    }

    /// Restart reconciliation of every open entry, in intent-id order. Mutates only entries it must supersede or
    /// abandon; returns what Core should do for each.
    pub fn group_journal_recover(&mut self, engine: &mut dyn GroupCrypto) -> R<Vec<Recovery>> {
        let open: Vec<JournalEntry> = self
            .group_journal
            .values()
            .filter(|e| !e.state.is_terminal())
            .cloned()
            .collect();
        let mut out = Vec::new();
        for e in open {
            let canonical = self.parent_is_canonical(&e)?;
            let id = e.intent_id.clone();
            if e.state == JournalState::IntentDurable {
                if canonical {
                    out.push(Recovery::Prepare(id));
                } else {
                    self.group_journal_supersede(&id, engine, "parent_moved")?;
                    out.push(Recovery::Superseded(id));
                }
                continue;
            }
            if !canonical {
                self.group_journal_supersede(&id, engine, "parent_moved")?;
                out.push(Recovery::Superseded(id));
            } else if self.group_journal_replay(&id, engine).is_ok() {
                out.push(Recovery::Retransmit(id));
            } else {
                self.group_journal_abandon(&id, engine, "prepared_state_lost")?;
                out.push(Recovery::Abandoned(id));
            }
        }
        Ok(out)
    }

    /// Observe a Commit made by another device. Verifies the signed binding against `committer_pk`, checks it against
    /// the canonical head and the intent, resolves a same-parent race by the ADR-0173 key, then applies the Commit
    /// and the state change together. Idempotent for an accepted Commit.
    #[allow(clippy::too_many_arguments)]
    pub fn group_receive_commit(
        &mut self,
        signed_binding: &[u8],
        committer_pk: &[u8],
        commit: &[u8],
        intent_body: &[u8],
        actor_account: &[u8],
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
    ) -> R<ReceiveOutcome> {
        let vb = verify_binding(signed_binding, committer_pk)?;
        let bd = &vb.binding;
        if bd.binding_kind == KIND_RECOVERY {
            return err("recovery_unsupported");
        }
        if bd.binding_kind == KIND_MIGRATION {
            return err("migration_not_intent");
        }
        if bd.binding_kind == KIND_KEY_UPDATE {
            return err("key_update_not_intent");
        }
        let chash = mls_commit_hash(commit);
        if bd.mls_commit_hash != chash {
            return err("commit_hash_mismatch");
        }
        let conv_hex = h(&bd.conversation_id);
        if self.group_accepted.get(&conv_hex) == Some(&h(&chash)) {
            return Ok(ReceiveOutcome::Duplicate);
        }
        let head = self
            .group(&bd.conversation_id)?
            .ok_or(GroupError("unknown_group"))?;
        if bd.previous_state_hash != head.hash()
            || bd.previous_state_version != head.state_version
            || bd.previous_mls_epoch != head.mls_epoch_ref
        {
            return err("stale_parent");
        }
        let intent = Intent::decode(intent_body)?;
        if Some(Intent::hash_of_body(intent_body).to_vec()) != bd.intent_hash {
            return err("intent_hash_mismatch");
        }
        if intent.reducing != bd.reducing {
            return err("reducing_mismatch");
        }
        let actor = Principal::account(actor_account.to_vec());
        let next = self.group_apply_at(&head, &intent, &actor, head.mls_epoch_ref + 1)?;
        if next.hash().as_slice() != bd.resulting_state_hash.as_slice() {
            return err("resulting_state_mismatch");
        }
        let gid = self.group_mls_id(&bd.conversation_id)?;
        let ci = mls(engine.inspect_commit(&gid, commit))?;
        if ci.from_epoch != bd.previous_mls_epoch
            || ci.resulting_epoch != bd.resulting_mls_epoch
            || ci.committer != bd.committer_device
        {
            return err("commit_binding_mismatch");
        }
        // Same-parent race against this device's own candidate. Our own Commit coming back is recognised first: its
        // author cannot open it, so the engine reports no leaves for it and the effect check below is for others'.
        let mut superseded = None;
        let own = self
            .open_entry_for(&conv_hex)
            .filter(|e| e.candidate.is_some())
            .cloned();
        let mut race = None;
        if let Some(own) = own {
            let oc = own.candidate.as_ref().expect("filtered");
            let ob = un(&oc.signed_binding)?;
            let obody = verify_own_body(&ob)?;
            let theirs = Rank::of(bd, &vb.body, &head);
            let ours = Rank::of(&Binding::decode(&obody)?, &obody, &head);
            if theirs == ours {
                return Ok(ReceiveOutcome::OwnCandidate(own.intent_id));
            }
            race = Some((own, ours < theirs));
        }
        if !self.commit_effect_matches(&bd.conversation_id, &intent, &ci)? {
            return err("commit_binding_mismatch");
        }
        if let Some((own, ours_wins)) = race {
            if ours_wins {
                return Ok(ReceiveOutcome::Loses);
            }
            let id = own.intent_id.clone();
            self.group_journal_supersede(&id, engine, "lost_same_parent")?;
            superseded = Some(id);
        }
        let info = mls(engine.process_commit(env, &gid, commit))?;
        self.group_past_push(engine, &gid, &head, bd, &vb.body, None)?;
        self.groups
            .insert(conv_hex.clone(), super::GroupRec::of(&next));
        self.group_accepted.insert(conv_hex, h(&chash));
        self.group_crypto_save(engine);
        Ok(ReceiveOutcome::Applied {
            epoch: info.epoch,
            still_member: info.still_member,
            superseded,
        })
    }
}

impl crate::state::AppState {
    /// Whether this intent bans someone who is a member of `head`.
    /// The removal names a bot this device holds no leaf of: all its endpoints were withdrawn (ADR-0444).
    fn bot_without_leaves(&self, conv: &[u8], intent: &Intent) -> R<bool> {
        let (who, _) = super::target_of(&intent.args)?;
        Ok(cfg!(feature = "scope-engines")
            && who.kind == super::PRINCIPAL_SERVICE
            && !self
                .group_scope_members
                .get(&h(conv))
                .is_some_and(|d| d.values().any(|r| r.principal == h(&who.id))))
    }

    fn ban_removes(&self, head: &GroupState, operation: u64, intent: &Intent) -> R<bool> {
        Ok(operation == op::MEMBER_BAN
            && head
                .member(&super::moderation::target(&intent.args)?)
                .is_some())
    }

    /// Whether the leaves an observed Commit adds and removes are exactly the change its intent states, so the human
    /// roster and the MLS tree cannot diverge (GROUP_CHAT_ARCHITECTURE.md "Human roster vs cryptographic clients" and
    /// "Removing a person"; GROUP_COMMIT_AND_STATE_CONVERGENCE.md sections 1 and 4). The sender enforces the same
    /// pairing in `group_journal_prepare`; a receiver must not trust it. Without this check an authorized committer
    /// could pair a role or policy intent with an MLS Add of a leaf outside the roster (a hidden reader that outlives
    /// the committer's own removal), or a removal intent with a Commit that leaves the removed account's leaves in place.
    fn commit_effect_matches(
        &self,
        conv: &[u8],
        intent: &Intent,
        ci: &super::mls::CommitInfo,
    ) -> R<bool> {
        Ok(match intent.operation {
            op::DEVICE_ADD => {
                let device = b(req(&intent.args, 2)?)?;
                let named = super::own_device::device_op(intent)?;
                ci.removed.is_empty()
                    && matches!((ci.added.as_slice(), &named), ([leaf], Some(o))
                        if leaf.device == device && self.group_bind_named(&hex(conv), o, leaf).is_ok())
            }
            op::DEVICE_REMOVE_REVOKED => {
                let device = b(req(&intent.args, 2)?)?;
                ci.added.is_empty() && ci.removed.as_slice() == [device]
            }
            // The shape only: which account's leaves these are is checked against this device's directory and heads by
            // `group_commit_roster_matches`, before the Commit reaches this journal.
            op::MEMBER_ADMIT => ci.removed.is_empty() && !ci.added.is_empty(),
            op::MEMBER_REMOVE | op::MEMBER_LEAVE => {
                ci.added.is_empty()
                    && (!ci.removed.is_empty() || self.bot_without_leaves(conv, intent)?)
            }
            op::MEMBER_BAN => {
                let head = self.group(conv)?.ok_or(GroupError("unknown_group"))?;
                let member = self.ban_removes(&head, op::MEMBER_BAN, intent)?;
                ci.added.is_empty() && ci.removed.is_empty() != member
            }
            // Every other operation changes the roster's roles or policy, never its leaves.
            _ => ci.added.is_empty() && ci.removed.is_empty(),
        })
    }
}

/// ADR-0330: the head after an in-place move. No ACS field changes (ADR-0328: the move carries no intent); only the
/// epoch reference follows MLS, so the next Commit's parent names the epoch the engine is at. Every device derives
/// the same head from the same accepted move.
pub(super) fn reanchor(head: &GroupState, epoch: u64) -> GroupState {
    let mut next = head.clone();
    next.mls_epoch_ref = epoch;
    next
}

/// The profile policy Core checks a move under: the shipped registry and its pins. No group floor is recorded yet
/// (ADR-0286 section 8 is not built), so the floor is 0 and no advisory forbids an id.
fn move_policy() -> Policy<'static> {
    Policy {
        registry: crate::crypto::profile::CURRENT,
        pins: &registry_pins,
        floor: 0,
        forbidden: &[],
    }
}

/// The parent of an in-place move: head, MLS group id, leaves, profile.
type MoveParent = (GroupState, Vec<u8>, Vec<Vec<u8>>, u64);

impl crate::state::AppState {
    /// The parent an in-place move starts from, as this device holds it.
    fn move_parent(&self, conv: &[u8], engine: &dyn GroupCrypto) -> R<MoveParent> {
        let head = self.group(conv)?.ok_or(GroupError("unknown_group"))?;
        let gid = self.group_mls_id(conv)?;
        let leaves = mls(engine.members(&gid))?;
        let profile = mls(engine.group_profile(&gid))?;
        Ok((head, gid, leaves, profile))
    }

    /// ADR-0330, the sender: prepare the in-place limit-only move of a Room to `to_profile` (ADR-0328) as one journal
    /// candidate, so it is published, retried, superseded and accepted exactly like a Commit (ADR-0163). Refused while
    /// another entry of the Room is open (`journal_busy`). Returns the entry id; the caller fans the frame out.
    pub fn group_journal_prepare_move(
        &mut self,
        conv: &[u8],
        to_profile: u64,
        migration_id: [u8; 16],
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
        signer: &DeviceSigner,
    ) -> R<(String, LimitMove)> {
        let conv_hex = h(conv);
        if self.open_entry_for(&conv_hex).is_some() {
            return err("journal_busy");
        }
        let (head, gid, leaves, profile) = self.move_parent(conv, engine)?;
        let old = OldGroup {
            conversation_id: conv,
            state_hash: head.hash(),
            state_version: head.state_version,
            mls_group_id: &gid,
            mls_epoch: head.mls_epoch_ref,
            profile,
            leaves: &leaves,
        };
        let mv = prepare_limit_move(
            engine,
            env,
            signer,
            &old,
            &move_policy(),
            to_profile,
            migration_id,
        )?;
        let resulting_epoch = match mls(engine.pending(&gid))? {
            Some(p) if p.commit == mv.commit => p.resulting_epoch,
            _ => {
                let _ = engine.discard_pending(&gid);
                return err("candidate_unrecoverable");
            }
        };
        let id = format!("move-{}", h(&migration_id));
        if self.group_journal.contains_key(&id) {
            let _ = engine.discard_pending(&gid);
            return err("migration_id_reused");
        }
        self.group_journal.insert(
            id.clone(),
            JournalEntry {
                intent_id: id.clone(),
                conversation_id: conv_hex,
                state: JournalState::CandidatePrepared,
                intent_body: String::new(),
                actor_account: String::new(),
                parent_state_hash: h(&head.hash()),
                parent_epoch: head.mls_epoch_ref,
                candidate: Some(Candidate {
                    commit: h(&mv.commit),
                    welcome: None,
                    signed_binding: h(&mv.signed_binding),
                    commit_hash: h(&mls_commit_hash(&mv.commit)),
                    resulting_epoch,
                }),
                publish_attempts: 0,
                reason: None,
                signed_intent: None,
                queued: None,
                migration: Some(h(&mv.signed_record)),
                key_update: false,
                readd: None,
            },
        );
        self.group_crypto_save(engine);
        Ok((id, mv))
    }

    /// ADR-0330, the receiver: observe an in-place move. `key_of` gives a roster device's key from this device's own
    /// directory (never from the frame). Only the Room's coordinator (first in the succession) may move it. A
    /// same-parent race with this device's own candidate is resolved by the ADR-0173 key, as for any Commit; the move
    /// is then checked and applied by `migration::apply_limit_move` and the head re-anchored to the new epoch.
    #[allow(clippy::too_many_arguments)]
    pub fn group_receive_move(
        &mut self,
        signed_record: &[u8],
        signed_binding: &[u8],
        commit: &[u8],
        key_of: &dyn Fn(&[u8]) -> Option<Vec<u8>>,
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
    ) -> R<ReceiveOutcome> {
        let signer = migration_signer(signed_record).ok_or(GroupError("malformed"))?;
        let pk = key_of(&signer).ok_or(GroupError("non_roster_sender"))?;
        let rec = verify_migration(signed_record, &pk)?;
        let vb = verify_binding(signed_binding, &pk)?;
        let conv = rec.record.conversation_id.clone();
        let conv_hex = h(&conv);
        let chash = mls_commit_hash(commit);
        if vb.binding.mls_commit_hash != chash || vb.binding.conversation_id != conv {
            return err("commit_binding_mismatch");
        }
        if self.group_accepted.get(&conv_hex) == Some(&h(&chash)) {
            return Ok(ReceiveOutcome::Duplicate);
        }
        let (head, gid, leaves, profile) = self.move_parent(&conv, engine)?;
        if head.coordinator_succession.first() != Some(&signer) {
            return err("committer_not_coordinator");
        }
        let mut superseded = None;
        let own = self
            .open_entry_for(&conv_hex)
            .filter(|e| e.candidate.is_some())
            .cloned();
        if let Some(own) = own {
            let oc = own.candidate.as_ref().expect("filtered");
            let obody = verify_own_body(&un(&oc.signed_binding)?)?;
            let theirs = Rank::of(&vb.binding, &vb.body, &head);
            let ours = Rank::of(&Binding::decode(&obody)?, &obody, &head);
            if theirs == ours {
                return Ok(ReceiveOutcome::OwnCandidate(own.intent_id));
            }
            if ours < theirs {
                return Ok(ReceiveOutcome::Loses);
            }
            self.group_journal_supersede(&own.intent_id, engine, "lost_same_parent")?;
            superseded = Some(own.intent_id);
        }
        let old = OldGroup {
            conversation_id: &conv,
            state_hash: head.hash(),
            state_version: head.state_version,
            mls_group_id: &gid,
            mls_epoch: head.mls_epoch_ref,
            profile,
            leaves: &leaves,
        };
        let (_generation, info) = apply_limit_move(
            engine,
            env,
            key_of,
            signed_record,
            signed_binding,
            commit,
            &old,
            &move_policy(),
        )?;
        if info.epoch != vb.binding.resulting_mls_epoch {
            return err("epoch_integrity");
        }
        let next = reanchor(&head, info.epoch);
        self.group_past_push(engine, &gid, &head, &vb.binding, &vb.body, None)?;
        self.groups
            .insert(conv_hex.clone(), super::GroupRec::of(&next));
        self.group_accepted.insert(conv_hex, h(&chash));
        self.group_crypto_save(engine);
        Ok(ReceiveOutcome::Applied {
            epoch: info.epoch,
            still_member: info.still_member,
            superseded,
        })
    }
}

impl crate::state::AppState {
    /// ADR-0331, the sender: prepare a refresh of this device's own leaf (an MLS Commit with no proposals, so with an
    /// update path) as one journal candidate bound by a kind-5 binding, published, retried, superseded and accepted
    /// like any Commit (ADR-0163). No ACS field changes; the head is re-anchored to the new epoch on acceptance, as
    /// for an in-place move (ADR-0330 decision 3). Refused while another entry of the Room is open (`journal_busy`).
    pub fn group_journal_prepare_key_update(
        &mut self,
        conv: &[u8],
        update_id: [u8; 16],
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
        signer: &DeviceSigner,
    ) -> R<(String, Publication)> {
        let id = format!("keys-{}", h(&update_id));
        self.prepare_leaf_change(conv, id, LeafChange::Own, engine, env, signer)
    }

    /// ADR-0367, a device of the winning branch: prepare the recovery Commit that answers `request`, the signed request
    /// of `device`. The caller checked the request. Otherwise as [`Self::group_journal_prepare_key_update`].
    #[allow(clippy::too_many_arguments)]
    pub(super) fn group_journal_prepare_readd(
        &mut self,
        conv: &[u8],
        request_id: &[u8; 16],
        device: &[u8],
        key_package: &[u8],
        request: &[u8],
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
        signer: &DeviceSigner,
    ) -> R<(String, Publication)> {
        let id = format!("readd-{}", h(request_id));
        let change = LeafChange::Readd {
            device,
            key_package,
            request,
        };
        self.prepare_leaf_change(conv, id, change, engine, env, signer)
    }

    fn prepare_leaf_change(
        &mut self,
        conv: &[u8],
        id: String,
        change: LeafChange<'_>,
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
        signer: &DeviceSigner,
    ) -> R<(String, Publication)> {
        let conv_hex = h(conv);
        if self.open_entry_for(&conv_hex).is_some() {
            return err("journal_busy");
        }
        if self.group_journal.contains_key(&id) {
            return err("intent_id_reused");
        }
        let head = self.group(conv)?.ok_or(GroupError("unknown_group"))?;
        let gid = self.group_mls_id(conv)?;
        if mls(engine.epoch(&gid))? != head.mls_epoch_ref {
            return err("epoch_mismatch");
        }
        let (prepared, kind, readded, readd) = match &change {
            LeafChange::Own => (
                mls(engine.update_commit(env, &gid))?,
                KIND_KEY_UPDATE,
                vec![],
                None,
            ),
            LeafChange::Readd {
                device,
                key_package,
                request,
            } => (
                mls(engine.readd_commit(env, &gid, device, key_package))?,
                KIND_RECOVERY,
                vec![device.to_vec()],
                Some(h(request)),
            ),
        };
        let built = (|| -> R<Vec<u8>> {
            if prepared.resulting_epoch != head.mls_epoch_ref + 1
                || prepared.welcome.is_some() != readd.is_some()
            {
                return err("epoch_step");
            }
            let body = binding_body(&BindingParams {
                conversation_id: conv.to_vec(),
                binding_kind: kind,
                reducing: false,
                previous_state_hash: head.hash(),
                previous_state_version: head.state_version,
                previous_mls_epoch: head.mls_epoch_ref,
                resulting_mls_epoch: prepared.resulting_epoch,
                intent_hash: None,
                mls_commit_hash: mls_commit_hash(&prepared.commit),
                resulting_state_hash: head.hash(),
                committer_device: engine.device_id().to_vec(),
                readded_devices: readded.clone(),
            })?;
            let rnd = crate::crypto::rng::arr32(env.rng);
            Ok(sign_binding(signer, engine.device_id(), &body, rnd))
        })();
        let signed = match built {
            Ok(x) => x,
            Err(x) => {
                let _ = engine.discard_pending(&gid);
                return Err(x);
            }
        };
        self.group_journal.insert(
            id.clone(),
            JournalEntry {
                intent_id: id.clone(),
                conversation_id: conv_hex,
                state: JournalState::CandidatePrepared,
                intent_body: String::new(),
                actor_account: String::new(),
                parent_state_hash: h(&head.hash()),
                parent_epoch: head.mls_epoch_ref,
                candidate: Some(Candidate {
                    commit: h(&prepared.commit),
                    welcome: prepared.welcome.as_ref().map(|w| h(w)),
                    signed_binding: h(&signed),
                    commit_hash: h(&mls_commit_hash(&prepared.commit)),
                    resulting_epoch: prepared.resulting_epoch,
                }),
                publish_attempts: 0,
                reason: None,
                signed_intent: None,
                queued: None,
                migration: None,
                key_update: readd.is_none(),
                readd,
            },
        );
        self.group_crypto_save(engine);
        Ok((
            id,
            Publication {
                commit: prepared.commit,
                welcome: prepared.welcome,
                signed_binding: signed,
            },
        ))
    }

    /// ADR-0331, the receiver: observe another device's refresh of its own leaf. `committer_pk` comes from this
    /// device's own directory. The binding must be kind 5 on the canonical head, and the Commit must add and remove
    /// nobody and be made by the device the binding names (an MLS Commit with no proposals carries an update path, RFC
    /// 9420 section 12.4, so the committer's leaf is refreshed). A same-parent race is resolved by the ADR-0173 key, in
    /// which a key update sorts as direct and so yields to every other change. The head is re-anchored, never bumped.
    pub fn group_receive_key_update(
        &mut self,
        signed_binding: &[u8],
        committer_pk: &[u8],
        commit: &[u8],
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
    ) -> R<ReceiveOutcome> {
        self.receive_leaf_change(
            signed_binding,
            committer_pk,
            commit,
            LeafExpected::Own,
            engine,
            env,
        )
    }

    /// A key update, or (ADR-0367) a recovery Commit that replaces exactly the leaf `expect` names by the one its device
    /// asked for. The caller checked the request it answers.
    pub(super) fn receive_leaf_change(
        &mut self,
        signed_binding: &[u8],
        committer_pk: &[u8],
        commit: &[u8],
        expect: LeafExpected<'_>,
        engine: &mut dyn GroupCrypto,
        env: &mut CryptoEnv<'_>,
    ) -> R<ReceiveOutcome> {
        let vb = verify_binding(signed_binding, committer_pk)?;
        let bd = &vb.binding;
        let kind = match expect {
            LeafExpected::Own => KIND_KEY_UPDATE,
            LeafExpected::Readd(_) => KIND_RECOVERY,
        };
        if bd.binding_kind != kind {
            return err("binding_kind_mismatch");
        }
        let chash = mls_commit_hash(commit);
        if bd.mls_commit_hash != chash {
            return err("commit_hash_mismatch");
        }
        let conv_hex = h(&bd.conversation_id);
        if self.group_accepted.get(&conv_hex) == Some(&h(&chash)) {
            return Ok(ReceiveOutcome::Duplicate);
        }
        let head = self
            .group(&bd.conversation_id)?
            .ok_or(GroupError("unknown_group"))?;
        if bd.previous_state_hash != head.hash()
            || bd.previous_state_version != head.state_version
            || bd.previous_mls_epoch != head.mls_epoch_ref
        {
            return err("stale_parent");
        }
        let gid = self.group_mls_id(&bd.conversation_id)?;
        let own = self
            .open_entry_for(&conv_hex)
            .filter(|e| e.candidate.is_some())
            .cloned();
        let mut race = None;
        if let Some(own) = own {
            let oc = own.candidate.as_ref().expect("filtered");
            let obody = verify_own_body(&un(&oc.signed_binding)?)?;
            let theirs = Rank::of(bd, &vb.body, &head);
            let ours = Rank::of(&Binding::decode(&obody)?, &obody, &head);
            if theirs == ours {
                return Ok(ReceiveOutcome::OwnCandidate(own.intent_id));
            }
            race = Some((own, ours < theirs));
        }
        let ci = mls(engine.inspect_commit(&gid, commit))?;
        if ci.from_epoch != bd.previous_mls_epoch
            || ci.resulting_epoch != bd.resulting_mls_epoch
            || ci.committer != bd.committer_device
        {
            return err("commit_binding_mismatch");
        }
        match expect {
            LeafExpected::Own if !ci.added.is_empty() || !ci.removed.is_empty() => {
                return err("key_update_changes_membership");
            }
            LeafExpected::Readd(leaf)
                if ci.added.len() != 1
                    || ci.added[0] != *leaf
                    || ci.removed != [leaf.device.clone()] =>
            {
                return err("recovery_changes_membership");
            }
            _ => {}
        }
        let mut superseded = None;
        if let Some((own, ours_wins)) = race {
            if ours_wins {
                return Ok(ReceiveOutcome::Loses);
            }
            self.group_journal_supersede(&own.intent_id, engine, "lost_same_parent")?;
            superseded = Some(own.intent_id);
        }
        let info = mls(engine.process_commit(env, &gid, commit))?;
        if info.epoch != bd.resulting_mls_epoch {
            return err("epoch_integrity");
        }
        let next = reanchor(&head, info.epoch);
        self.group_past_push(engine, &gid, &head, bd, &vb.body, None)?;
        self.groups
            .insert(conv_hex.clone(), super::GroupRec::of(&next));
        self.group_accepted.insert(conv_hex, h(&chash));
        self.group_crypto_save(engine);
        Ok(ReceiveOutcome::Applied {
            epoch: info.epoch,
            still_member: info.still_member,
            superseded,
        })
    }
}

/// The body of a binding this device itself signed and stored (the signature was made by us; the body is re-parsed
/// strictly, so a corrupted record is refused).
fn verify_own_body(signed: &[u8]) -> R<Vec<u8>> {
    let v = crate::crypto::cbor::decode(signed).map_err(|_| GroupError("record_corrupt"))?;
    let body = v
        .get(1)
        .and_then(|x| x.b())
        .map_err(|_| GroupError("record_corrupt"))?
        .to_vec();
    Binding::decode(&body)?;
    Ok(body)
}

fn verify_own_binding(c: &Candidate) -> R<Binding> {
    Binding::decode(&verify_own_body(&un(&c.signed_binding)?)?)
}

/// Used by tests and Core callers that want the coordinator-sequenced kind without importing the binding module.
pub const DEFAULT_BINDING_KIND: u64 = KIND_COORDINATOR_SEQUENCED;
