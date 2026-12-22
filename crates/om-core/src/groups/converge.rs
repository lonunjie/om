// SPDX-License-Identifier: MPL-2.0
//! ADR-0367: noticing that this device is on a losing branch.
//!
//! Two valid Commits can share one parent, and MLS cannot undo a merge. So a device keeps, for each group, the last few
//! parents it moved on from (at most `past_epoch_window`): the state and the devices as they were, and the ADR-0173 rank
//! of the Commit it merged there. A Commit that arrives late for one of them is judged from what is signed alone: the
//! binding and the intent, by devices that were in the group at that parent. No old epoch secret is kept, and the order
//! or time of arrival never counts. If the late Commit sorts first, this device is on a losing branch: it remembers the
//! Commit it should be on ([`Wanted`]) and goes on using its branch until a device of the winning one adds it again.
//! Anything that sorts after is ignored, quietly.

use super::binding::{
    KIND_COORDINATOR_SEQUENCED, KIND_DIRECT_REDUCTION, KIND_KEY_UPDATE, KIND_MIGRATION,
    mls_commit_hash, verify_binding,
};
use super::carriage as cg;
use super::flow::GroupDeviceRec;
use super::{Binding, GroupError, GroupRec, GroupState, Intent, LBL_BINDING_HASH, Principal, R};
use super::{err, op};
use crate::crypto::sig::ds_hash;
use crate::crypto::{hex, unhex};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The wire's upper bound of `past_epoch_window`: never more saved parents than this, whatever a state says.
const MAX_PARENTS: u64 = 8;
/// Accepted Commits remembered per group, by hash only: enough to know the branch this device is on.
const MAX_TRAIL: usize = 64;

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
    device: String,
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
    pub(super) rank: Rank,
    /// Its `mls_commit_hash` (hex).
    pub(super) commit: String,
    /// The state it leads to, and the devices that were in the group at the parent.
    pub(super) result: GroupRec,
    pub(super) devices: BTreeMap<String, GroupDeviceRec>,
}

/// What a device keeps about one group's recent past. Bounded: at most [`MAX_PARENTS`] parents, [`MAX_TRAIL`] hashes and
/// one wanted Commit, however many late Commits arrive.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupPast {
    /// Oldest first.
    #[serde(default)]
    pub(super) parents: Vec<PastParent>,
    /// The hashes of the Commits this device merged, newest last.
    #[serde(default)]
    pub(super) trail: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) wanted: Option<Wanted>,
}

/// A Commit as its signatures alone describe it.
pub(super) struct Claim<'a> {
    pub signed_binding: &'a [u8],
    pub commit: &'a [u8],
    /// The `signed-GroupControlIntent`, for the kinds that carry one.
    pub signed_intent: Option<&'a [u8]>,
}

impl AppState {
    /// The group moved from `parent` by the Commit `bd` (its body: `body`). Called with the directory still as it was at
    /// the parent, in the same write as the new head.
    pub(super) fn group_past_push(&mut self, parent: &GroupState, bd: &Binding, body: &[u8]) {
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
        past.trail.push(hex(&bd.mls_commit_hash));
        let over = past.trail.len().saturating_sub(MAX_TRAIL);
        past.trail.drain(..over);
    }

    /// Whether this device is on a losing branch of `conv` and waits to be added again on the winning one.
    pub fn group_behind(&self, conv: &[u8]) -> bool {
        self.group_past
            .get(&hex(conv))
            .is_some_and(|p| p.wanted.is_some())
    }

    /// Judge a Commit whose parent this device already moved on from. `None`: its parent is not a saved one (the caller
    /// goes on as before). `Some(true)`: it sorts before the Commit merged there and this device now wants it.
    /// `Some(false)`: nothing to do. An error means it is not a valid Commit at that parent, and nothing changed.
    pub(super) fn group_judge_late(&mut self, conv: &[u8], c: &Claim<'_>) -> R<Option<bool>> {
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
        if let Some(w) = &past.wanted
            && (w.parent_epoch < parent.mls_epoch_ref
                || (w.parent_epoch == parent.mls_epoch_ref && w.rank <= rank))
        {
            return Ok(Some(false));
        }
        let devices = p.devices.clone();
        let result = self.group_claim_result(&parent, &devices, c)?;
        self.group_past.entry(key).or_default().wanted = Some(Wanted {
            parent_epoch: parent.mls_epoch_ref,
            rank,
            commit: hex(&mls_commit_hash(c.commit)),
            result: GroupRec::of(&result),
            devices,
        });
        Ok(Some(true))
    }

    /// A Commit at this device's own head that its engine cannot read, though everything signed about it is valid. It is
    /// wanted like a late one: another device may have been able to merge it.
    pub(super) fn group_judge_unreadable(&mut self, conv: &[u8], c: &Claim<'_>) -> R<bool> {
        let head = self.group_state(conv)?;
        let body = cg::envelope_body(c.signed_binding)?;
        let bd = Binding::decode(&body)?;
        if bd.previous_state_hash.as_slice() != head.hash().as_slice()
            || bd.previous_mls_epoch != head.mls_epoch_ref
        {
            return Ok(false);
        }
        let rank = Rank::of(&bd, &body, &head);
        let key = hex(conv);
        if self
            .group_past
            .get(&key)
            .and_then(|p| p.wanted.as_ref())
            .is_some_and(|w| w.parent_epoch < head.mls_epoch_ref || w.rank <= rank)
        {
            return Ok(true);
        }
        let devices = self.group_dir(conv);
        let result = self.group_claim_result(&head, &devices, c)?;
        self.group_past.entry(key).or_default().wanted = Some(Wanted {
            parent_epoch: head.mls_epoch_ref,
            rank,
            commit: hex(&mls_commit_hash(c.commit)),
            result: GroupRec::of(&result),
            devices,
        });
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
            if !self.group_device_authorized(&conv, &account, d, &pk) {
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
                    then.rejoin_coordinator(parent, &committer, &who)?;
                    then.group_apply_at(parent, &intent, &who, parent.mls_epoch_ref + 1)?
                } else {
                    self.group_apply_at(parent, &intent, &who, parent.mls_epoch_ref + 1)?
                }
            }
            // The state is untouched; only the epoch it names moves (ADR-0330, ADR-0331).
            KIND_KEY_UPDATE => {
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
