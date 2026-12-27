// SPDX-License-Identifier: MPL-2.0
//! ADR-0367: noticing that this device is on a losing branch.
//!
//! Two valid Commits can share one parent, and MLS cannot undo a merge. So a device keeps, for each group, the last few
//! parents it moved on from (at most `past_epoch_window`): the state and the devices as they were, and the ADR-0173 rank
//! of the Commit it merged there. A Commit that arrives late for one of them is judged from what is signed alone: the
//! binding and the intent, by devices that were in the group at that parent. No old epoch secret is used for that (the
//! ones the engine keeps for late messages, ADR-0121 rule 4, cannot follow a branch), and the order or time of arrival
//! never counts. If the late Commit sorts first, this device is on a losing branch: it remembers the
//! Commit it should be on ([`Wanted`]) and goes on using its branch until a device of the winning one adds it again.
//! Anything that sorts after is ignored, quietly.

use super::binding::{
    KIND_COORDINATOR_SEQUENCED, KIND_DIRECT_REDUCTION, KIND_KEY_UPDATE, KIND_MIGRATION,
    KIND_RECOVERY, mls_commit_hash, verify_binding,
};
use super::carriage as cg;
use super::flow::GroupDeviceRec;
use super::mls::GroupCrypto;
use super::{Binding, GroupError, GroupRec, GroupState, Intent, LBL_BINDING_HASH, Principal, R};
use super::{err, op};
use crate::crypto::cbor::{self, V};
use crate::crypto::sig::ds_hash;
use crate::crypto::{hex, unhex};
use crate::state::{AppState, SecretHex};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The wire's upper bound of `past_epoch_window`: never more saved parents than this, whatever a state says.
const MAX_PARENTS: u64 = 8;
/// Accepted Commits remembered per group, by hash only: enough to know the branch this device is on.
const MAX_TRAIL: usize = 64;
/// Better Commits remembered at once. More than one only while the branch of the best one does not answer.
const MAX_WANTED: usize = 4;
/// Events of this device kept to be sent again after a repair, and their size in hex characters.
const MAX_SENT: usize = 100;
const MAX_SENT_BYTES: usize = 128 * 1024;
/// Events still to be sent again, and ids of requests remembered after the fact.
const MAX_OWED: usize = 400;
const MAX_ASKED_BEFORE: usize = 8;
/// Unanswered requests after which a device stops waiting, and how long it goes on asking about once a day.
pub(super) const FAST_TRIES: u32 = 6;
pub(super) const KEEP_ASKING_MS: u64 = 14 * 24 * 60 * 60 * 1000;

fn un(x: &str) -> R<Vec<u8>> {
    unhex(x).map_err(|_| GroupError("record_corrupt"))
}

/// The ADR-0173 rule 1 key of one Commit at its parent; the smallest is canonical. Whether a Commit is direct is
/// derived, not believed (ADR-0367): one labelled coordinator-sequenced counts as such only if its committer is the
/// first of the parent's coordinator succession. The hex strings sort as the bytes do.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Rank {
    not_reducing: bool,
    direct: bool,
    pub(super) device: String,
    binding_hash: String,
}

impl Rank {
    pub fn of(bd: &Binding, body: &[u8], parent: &GroupState) -> Self {
        let direct = match bd.binding_kind {
            KIND_COORDINATOR_SEQUENCED => {
                parent.coordinator_succession.first() != Some(&bd.committer_device)
            }
            KIND_MIGRATION => false,
            _ => true,
        };
        Rank {
            not_reducing: !bd.reducing,
            direct,
            device: hex(&bd.committer_device),
            binding_hash: hex(&ds_hash(LBL_BINDING_HASH, body)),
        }
    }
}

/// The kind a new Commit is labelled with: a reduction by anyone but the coordinator is a direct one.
pub(super) fn label_of(parent: &GroupState, reducing: bool, me: &[u8]) -> u64 {
    if reducing && parent.coordinator_succession.first().map(Vec::as_slice) != Some(me) {
        KIND_DIRECT_REDUCTION
    } else {
        KIND_COORDINATOR_SEQUENCED
    }
}

/// A parent this device moved on from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PastParent {
    pub(super) state: GroupRec,
    pub(super) devices: BTreeMap<String, GroupDeviceRec>,
    /// The rank of the Commit this device merged here.
    pub(super) merged: Rank,
}

/// The Commit this device should be on and is not.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Wanted {
    /// The epoch of the parent the two branches share.
    pub(super) parent_epoch: u64,
    pub(super) parent: GroupRec,
    pub(super) rank: Rank,
    /// Its `mls_commit_hash` (hex).
    pub(super) commit: String,
    /// The state it leads to, and the devices that were in the group at the parent.
    pub(super) result: GroupRec,
    pub(super) devices: BTreeMap<String, GroupDeviceRec>,
    /// When it was first seen, how often this device asked, and when it asks next.
    pub(super) since_ms: u64,
    pub(super) tries: u32,
    pub(super) next_ms: u64,
    /// The ids of the last requests, any of which may still be answered.
    #[serde(default)]
    pub(super) asked: Vec<String>,
    /// Devices whose answer this one could not accept: not asked again until every other one was.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) unproven: Vec<String>,
    /// The KeyPackage released with them (hex), and when it was made.
    #[serde(default)]
    pub(super) key_package: Option<(String, u64)>,
}

impl Wanted {
    pub(super) fn waiting(&self) -> bool {
        self.tries < FAST_TRIES
    }
    /// The account that made it (hex), as the directory at its parent has it.
    pub(super) fn committer_account(&self) -> String {
        self.devices
            .get(&self.rank.device)
            .map(|r| r.account.clone())
            .unwrap_or_default()
    }
    fn place(&self) -> (u64, &Rank) {
        (self.parent_epoch, &self.rank)
    }
}

/// One Commit this device merged.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Step {
    pub(super) parent_epoch: u64,
    /// Its `mls_commit_hash` (hex).
    pub(super) commit: String,
    /// The intent id and body (hex), if this device committed it: what it has to ask for again if the branch loses.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) mine: Option<(String, String)>,
}

/// An event this device sent, kept while the branch it was sent on can still lose.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sent {
    pub(super) epoch: u64,
    pub(super) id: String,
    /// When its content ends (seconds), if it does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) expires_s: Option<u64>,
    pub(super) plain: SecretHex,
}

/// What a device keeps about one group's recent past. Every list is bounded, however many late Commits arrive.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupPast {
    /// Oldest first.
    #[serde(default)]
    pub(super) parents: Vec<PastParent>,
    /// The Commits this device merged, newest last.
    #[serde(default)]
    pub(super) trail: Vec<Step>,
    /// The Commits it should be on instead, the one that counts first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) wanted: Vec<Wanted>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) sent: Vec<Sent>,
    /// Requests of others answered here, by anyone: `(request id, device, when in ms)`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) answered: Vec<(String, String, u64)>,
    /// The request this device last came back by, until the recovery Commit that answered it is seen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) back_by: Option<(String, GroupRec)>,
    /// Requests of this device whose Commit was dropped from `wanted`: a late answer to one still names it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) asked_before: Vec<String>,
    /// Events still to be sent again: to one device, or to everyone.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) owed: Vec<(Option<String>, Sent)>,
    /// Intents of this device that were on a losing branch and are asked for again here.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) again: Vec<(String, String)>,
    /// Not before this: a new Commit at once would outrun what the others are sending again.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub(super) again_ms: u64,
    /// The group's crypto profile, kept when this device is removed: the removal may turn out not to count.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) profile: Option<u64>,
}

impl GroupPast {
    /// Forget what cannot be needed again: events older than the oldest parent still judged or wanted, ended ones, and
    /// the oldest beyond the bounds.
    fn prune_sent(&mut self, now_epoch: u64) {
        let floor = (self.parents.iter())
            .filter_map(|p| p.state.open().ok().map(|s| s.mls_epoch_ref))
            .chain(self.wanted.iter().map(|w| w.parent_epoch))
            .min()
            .unwrap_or(now_epoch);
        self.sent.retain(|s| s.epoch >= floor);
        let mut size: usize = self.sent.iter().map(|s| s.plain.len()).sum();
        while self.sent.len() > MAX_SENT || size > MAX_SENT_BYTES {
            size -= self.sent.remove(0).plain.len();
        }
    }

    /// Drop events whose content has ended (disappearing messages).
    pub(super) fn expire_sent(&mut self, now_s: u64) {
        let there = |s: &Sent| s.expires_s.is_none_or(|e| e > now_s);
        self.sent.retain(there);
        self.owed.retain(|(_, s)| there(s));
    }

    /// Whether a Commit has the same parent as the one this device came back by, which it has not seen yet.
    pub(super) fn beside_return(&self, c: &Claim<'_>) -> bool {
        let joined = (self.back_by.as_ref()).and_then(|(_, s)| s.open().ok());
        let bound = cg::envelope_body(c.signed_binding)
            .and_then(|b| Binding::decode(&b))
            .ok();
        joined.zip(bound).is_some_and(|(s, b)| {
            let parent = super::journal::reanchor(&s, s.mls_epoch_ref.saturating_sub(1));
            b.previous_mls_epoch == parent.mls_epoch_ref
                && b.previous_state_hash.as_slice() == parent.hash().as_slice()
        })
    }

    /// Whether this device waits for the answer to its request `id`.
    pub(super) fn asked(&self, id: &str) -> bool {
        self.wanted.iter().any(|w| w.asked.iter().any(|x| x == id))
    }

    pub(super) fn owe(&mut self, to: Option<&str>, events: Vec<Sent>) {
        self.owed
            .extend(events.into_iter().map(|s| (to.map(str::to_string), s)));
        let over = self.owed.len().saturating_sub(MAX_OWED);
        self.owed.drain(..over);
    }

    /// This device moved to the branch of `w`: what it keeps of the past is that branch's. `head` is the state it joined.
    pub(super) fn moved(&mut self, w: &Wanted, request_id: &str, head: &GroupRec) {
        self.parents.retain(|p| {
            p.state
                .open()
                .is_ok_and(|s| s.mls_epoch_ref < w.parent_epoch)
        });
        self.parents.push(PastParent {
            state: w.parent.clone(),
            devices: w.devices.clone(),
            merged: w.rank.clone(),
        });
        self.trail.retain(|t| t.parent_epoch < w.parent_epoch);
        self.trail.push(Step {
            parent_epoch: w.parent_epoch,
            commit: w.commit.clone(),
            mine: None,
        });
        for x in self.wanted.iter().filter(|x| x.place() >= w.place()) {
            self.asked_before.extend(x.asked.iter().cloned());
        }
        self.asked_before.retain(|x| x != request_id);
        let over = self.asked_before.len().saturating_sub(MAX_ASKED_BEFORE);
        self.asked_before.drain(..over);
        self.wanted.retain(|x| x.place() < w.place());
        self.back_by = Some((request_id.to_string(), head.clone()));
        self.profile = None;
    }
}

/// A Commit as its signatures alone describe it.
pub(super) struct Claim<'a> {
    pub signed_binding: &'a [u8],
    pub commit: &'a [u8],
    /// The `signed-GroupControlIntent`, for the kinds that carry one.
    pub signed_intent: Option<&'a [u8]>,
}

impl AppState {
    /// The group moved from `parent` by the Commit `bd` (its body: `body`; `mine`: the intent id and body, if this device
    /// committed it). Called with the directory still as it was at the parent, in the same write as the new head.
    pub(super) fn group_past_push(
        &mut self,
        engine: &mut dyn GroupCrypto,
        group_id: &[u8],
        parent: &GroupState,
        bd: &Binding,
        body: &[u8],
        mine: Option<(String, String)>,
    ) -> R<()> {
        let conv = hex(&parent.conversation_id);
        let devices = self.group_devices.get(&conv).cloned().unwrap_or_default();
        let past = self.group_past.entry(conv).or_default();
        past.parents.push(PastParent {
            state: GroupRec::of(parent),
            devices,
            merged: Rank::of(bd, body, parent),
        });
        let window = parent.policy.past_epoch_window.min(MAX_PARENTS) as usize;
        let over = past.parents.len().saturating_sub(window);
        past.parents.drain(..over);
        past.trail.push(Step {
            parent_epoch: parent.mls_epoch_ref,
            commit: hex(&bd.mls_commit_hash),
            mine,
        });
        let over = past.trail.len().saturating_sub(MAX_TRAIL);
        past.trail.drain(..over);
        past.prune_sent(parent.mls_epoch_ref + 1);
        // ADR-0121 rule 4: the secrets of an epoch that fell out of the window are deleted with this Commit.
        engine
            .keep_past_epochs(group_id, parent.policy.past_epoch_window)
            .map_err(|e| GroupError(e.0))
    }

    /// The Commit this device came back by, now that it is known: its parent is judged from here on like any other.
    pub(super) fn group_past_back(
        &mut self,
        parent: &GroupState,
        devices: BTreeMap<String, GroupDeviceRec>,
        bd: &Binding,
        body: &[u8],
    ) {
        let past = self
            .group_past
            .entry(hex(&parent.conversation_id))
            .or_default();
        past.back_by = None;
        // In its place: this device may have merged later ones since.
        let place = |e: Option<u64>| e.is_none_or(|e| e <= parent.mls_epoch_ref);
        let i = (past.parents.iter())
            .take_while(|p| place(p.state.open().ok().map(|s| s.mls_epoch_ref)))
            .count();
        past.parents.insert(
            i,
            PastParent {
                state: GroupRec::of(parent),
                devices,
                merged: Rank::of(bd, body, parent),
            },
        );
        let i = (past.trail.iter())
            .take_while(|t| place(Some(t.parent_epoch)))
            .count();
        past.trail.insert(
            i,
            Step {
                parent_epoch: parent.mls_epoch_ref,
                commit: hex(&bd.mls_commit_hash),
                mine: None,
            },
        );
    }

    /// Keep an event this device just sent in `epoch`. A deletion also takes back the copy of what it deletes.
    pub(super) fn group_past_sent(&mut self, conv: &[u8], s: Sent, deletes: Option<String>) {
        let past = self.group_past.entry(hex(conv)).or_default();
        if let Some(id) = deletes {
            past.sent.retain(|x| x.id != id);
            past.owed.retain(|(_, x)| x.id != id);
        }
        let epoch = s.epoch;
        past.sent.push(s);
        past.prune_sent(epoch);
    }

    /// Whether this device is on a losing branch of `conv` and waits to be added again on the winning one.
    pub fn group_behind(&self, conv: &[u8]) -> bool {
        self.group_past
            .get(&hex(conv))
            .is_some_and(|p| p.wanted.iter().any(Wanted::waiting))
    }

    /// Judge a Commit whose parent this device already moved on from. `None`: its parent is not a saved one (the caller
    /// goes on as before). `Some(true)`: it sorts before the Commit merged there and this device now wants it.
    /// `Some(false)`: nothing to do. An error means it is not a valid Commit at that parent, and nothing changed.
    pub(super) fn group_judge_late(
        &mut self,
        conv: &[u8],
        c: &Claim<'_>,
        now_ms: u64,
    ) -> R<Option<bool>> {
        let bd = Binding::decode(&cg::envelope_body(c.signed_binding)?)?;
        let key = hex(conv);
        let Some(past) = self.group_past.get(&key) else {
            return Ok(None);
        };
        if bd.conversation_id != conv {
            return Ok(None);
        }
        let Some((parent, p)) = past.parents.iter().rev().find_map(|p| {
            let s = p.state.open().ok()?;
            (s.hash().as_slice() == bd.previous_state_hash.as_slice()
                && s.mls_epoch_ref == bd.previous_mls_epoch)
                .then_some((s, p))
        }) else {
            return Ok(None);
        };
        // Cheap first: what is already merged or wanted, or sorts after it, needs no signature check.
        let rank = Rank::of(&bd, &cg::envelope_body(c.signed_binding)?, &parent);
        if rank >= p.merged {
            return Ok(Some(false));
        }
        let devices = p.devices.clone();
        Ok(Some(self.group_want(&parent, devices, rank, c, now_ms)?))
    }

    /// Remember a better Commit, if there is room for it: `true` if it is new here. Known ones cost no signature check,
    /// and one whose branch did not answer makes room before one that has not been asked for yet.
    fn group_want(
        &mut self,
        parent: &GroupState,
        devices: BTreeMap<String, GroupDeviceRec>,
        rank: Rank,
        c: &Claim<'_>,
        now_ms: u64,
    ) -> R<bool> {
        let key = hex(&parent.conversation_id);
        let commit = hex(&mls_commit_hash(c.commit));
        let known = |p: &GroupPast| p.wanted.iter().any(|w| w.commit == commit);
        let full =
            |p: &GroupPast| p.wanted.len() >= MAX_WANTED && p.wanted.iter().all(Wanted::waiting);
        if self
            .group_past
            .get(&key)
            .is_some_and(|p| known(p) || full(p))
        {
            return Ok(false);
        }
        let result = self.group_claim_result(parent, &devices, c)?;
        let past = self.group_past.entry(key).or_default();
        if past.wanted.len() >= MAX_WANTED
            && let Some(i) = past.wanted.iter().rposition(|w| !w.waiting())
        {
            past.wanted.remove(i);
        }
        past.wanted.push(Wanted {
            parent_epoch: parent.mls_epoch_ref,
            parent: GroupRec::of(parent),
            rank,
            commit,
            result: GroupRec::of(&result),
            devices,
            since_ms: now_ms,
            tries: 0,
            next_ms: now_ms,
            asked: vec![],
            unproven: vec![],
            key_package: None,
        });
        past.wanted.sort_by(|a, b| a.place().cmp(&b.place()));
        Ok(true)
    }

    /// A Commit at this device's own head that its engine cannot read, though everything signed about it is valid. It is
    /// wanted like a late one: another device may have been able to merge it.
    pub(super) fn group_judge_unreadable(
        &mut self,
        conv: &[u8],
        c: &Claim<'_>,
        now_ms: u64,
    ) -> R<bool> {
        let head = self.group_state(conv)?;
        let body = cg::envelope_body(c.signed_binding)?;
        let bd = Binding::decode(&body)?;
        if bd.previous_state_hash.as_slice() != head.hash().as_slice()
            || bd.previous_mls_epoch != head.mls_epoch_ref
        {
            return Ok(false);
        }
        let rank = Rank::of(&bd, &body, &head);
        let devices = self.group_dir(conv);
        self.group_want(&head, devices, rank, c, now_ms)?;
        Ok(true)
    }

    /// Everything about a Commit that its signatures prove, at `parent` with the devices it had: who committed and who
    /// acted, that both may, and the state it leads to. The MLS Commit itself is only matched by hash.
    fn group_claim_result(
        &self,
        parent: &GroupState,
        devices: &BTreeMap<String, GroupDeviceRec>,
        c: &Claim<'_>,
    ) -> R<GroupState> {
        let conv = hex(&parent.conversation_id);
        let known = |d: &[u8]| -> R<(Vec<u8>, Vec<u8>)> {
            let rec = devices
                .get(&hex(d))
                .ok_or(GroupError("non_roster_sender"))?;
            let (account, pk) = (un(&rec.account)?, un(&rec.pk)?);
            if !self.group_commit_authorized(&conv, &account, d, &pk) {
                return err("committer_not_authorized");
            }
            Ok((account, pk))
        };
        let committer =
            super::binding::claimed_signer(c.signed_binding).ok_or(GroupError("malformed"))?;
        let bd = verify_binding(c.signed_binding, &known(&committer)?.1)?.binding;
        if bd.mls_commit_hash != mls_commit_hash(c.commit) {
            return err("commit_binding_mismatch");
        }
        let next = match bd.binding_kind {
            KIND_COORDINATOR_SEQUENCED | KIND_DIRECT_REDUCTION => {
                let signed = c.signed_intent.ok_or(GroupError("intent_unsigned"))?;
                let actor = cg::envelope_signer(signed).ok_or(GroupError("malformed"))?;
                let (account, pk) = known(&actor)?;
                let (_, body) = cg::open_intent(signed, |_| Some(pk.clone()))?;
                let intent = Intent::decode(&body)?;
                if Some(Intent::hash_of_body(&body).to_vec()) != bd.intent_hash {
                    return err("intent_hash_mismatch");
                }
                if intent.reducing != bd.reducing {
                    return err("reducing_mismatch");
                }
                let who = Principal::account(account);
                if matches!(intent.operation, op::DEVICE_ADD | op::DEVICE_REMOVE_REVOKED) {
                    // These are checked against the device list, so against the one of that parent.
                    if committer != actor {
                        return err("not_authorized");
                    }
                    let mut then = self.clone();
                    then.group_devices.insert(conv, devices.clone());
                    then.group_device_committer(parent, &intent, &committer, &who)?;
                    then.group_apply_at(parent, &intent, &who, parent.mls_epoch_ref + 1)?
                } else {
                    self.group_apply_at(parent, &intent, &who, parent.mls_epoch_ref + 1)?
                }
            }
            // The state is untouched; only the epoch it names moves (ADR-0330, ADR-0331, ADR-0367).
            KIND_KEY_UPDATE | KIND_RECOVERY => {
                let again = readded(&cg::envelope_body(c.signed_binding)?)?;
                if again.iter().any(|d| !devices.contains_key(&hex(d))) {
                    return err("non_roster_sender");
                }
                return Ok(super::journal::reanchor(parent, parent.mls_epoch_ref + 1));
            }
            KIND_MIGRATION if parent.coordinator_succession.first() == Some(&committer) => {
                return Ok(super::journal::reanchor(parent, parent.mls_epoch_ref + 1));
            }
            _ => return err("not_authorized"),
        };
        if next.hash().as_slice() != bd.resulting_state_hash.as_slice() {
            return err("resulting_state_mismatch");
        }
        Ok(next)
    }
}

fn is_zero(x: &u64) -> bool {
    *x == 0
}

/// The devices a recovery binding names (key 13); none for any other binding.
pub(super) fn readded(body: &[u8]) -> R<Vec<Vec<u8>>> {
    let bad = |_| GroupError("malformed");
    match cbor::decode(body).map_err(bad)?.opt(13) {
        None => Ok(vec![]),
        Some(V::A(v)) => v
            .iter()
            .map(|d| d.b().map(<[u8]>::to_vec).map_err(bad))
            .collect(),
        Some(_) => err("malformed"),
    }
}

#[cfg(test)]
mod tests {
    use crate::groups::*;

    /// A group of an admin (1) and an ordinary member (2), whose role also grants `extra`.
    fn base(extra: &[&str]) -> GroupState {
        let mut g = genesis(&GenesisParams {
            conversation_id: vec![9; 32],
            creator: Principal::account(vec![1; 32]),
            creator_incarnation: vec![1; 16],
            creator_device: vec![1; 16],
            admin_role_id: vec![0xa0; 16],
            member_role_id: vec![0xa1; 16],
            name: "Book club".into(),
            protection: 1,
        })
        .unwrap();
        for r in g.role_definitions.iter_mut().filter(|r| r.id[0] == 0xa1) {
            for c in extra {
                if !r.grants.iter().any(|g| g == c) {
                    r.grants.push(c.to_string());
                }
            }
            r.grants.sort();
        }
        g.membership.push(person(2, 0xa1));
        g
    }

    fn person(n: u8, role: u8) -> Member {
        Member {
            principal: Principal::account(vec![n; 32]),
            incarnation: vec![n; 16],
            role_ids: vec![vec![role; 16]],
            endpoint_policy: 1,
        }
    }

    #[test]
    fn a_later_state_is_believed_as_far_as_its_signer_could_have_made_it() {
        let who = |n: u8| Principal::account(vec![n; 32]);
        let later = |g: &GroupState, new: Option<Member>, name: &str| {
            let mut l = g.clone();
            l.previous_state_hash = Some(g.hash().to_vec());
            l.state_version += 1;
            l.mls_epoch_ref += 2;
            l.profile.name = name.into();
            l.membership.extend(new);
            l
        };
        let (plain, may_admit) = (base(&[]), base(&["room.invite", "room.manage_admission"]));
        let new = || Some(person(3, 0xa1));
        for (g, new, name, by, believed) in [
            // an admin: anything
            (&plain, new(), "Other", 1, true),
            // a member: nothing, unless its role lets it admit people, and then only that
            (&plain, None, "Book club", 2, true),
            (&plain, None, "Other", 2, false),
            (&plain, new(), "Book club", 2, false),
            (&may_admit, new(), "Book club", 2, true),
            (&may_admit, new(), "Other", 2, false),
            (&may_admit, Some(person(3, 0xa0)), "Book club", 2, false),
            // someone who is not in the group: never, also not when the later state says so
            (&may_admit, new(), "Book club", 3, false),
        ] {
            let l = later(g, new, name);
            assert_eq!(
                later_state_proven(g, &l, &who(by)),
                believed,
                "{by} {name} {}",
                l.membership.len()
            );
        }
    }
}
