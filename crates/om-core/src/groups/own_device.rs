// SPDX-License-Identifier: MPL-2.0
//! ADR-0380: a person's other device joins their groups. What every member's device checks: who may add or take out a
//! device of a member, and against which state of that member's account. Everybody computes the same answer from the
//! group's state and the signed account states, so the answer never splits the group.

use super::endpoint::{Bound, active_in, endpoint_in};
use super::mls::Endpoint;
use super::rejoin::{check_inviter, device_in};
use super::{GroupError, GroupState, Intent, Principal, R, b, err, op, req, target_of, u};
use crate::control::safety_frozen;
use crate::crypto::binding::{Acs, Credential};
use crate::crypto::{hex, unhex};
use crate::state::{AppState, RelState};

/// `new_device_policy` 2: an admin lets each new device in.
pub(super) const ADMIN_APPROVAL: u64 = 2;

/// What a device operation says: whose device, which one, and the account state (generation) that proves it.
pub(super) struct DeviceOp {
    pub who: Principal,
    pub device: Vec<u8>,
    pub generation: u64,
    pub head: [u8; 32],
}

pub(super) fn device_op(intent: &Intent) -> R<Option<DeviceOp>> {
    if !matches!(intent.operation, op::DEVICE_ADD | op::DEVICE_REMOVE_REVOKED) {
        return Ok(None);
    }
    let (who, _) = target_of(&intent.args)?;
    Ok(Some(DeviceOp {
        who,
        device: b(req(&intent.args, 2)?)?,
        generation: u(req(&intent.args, 3)?)?,
        head: (intent.acs_head_hash.as_deref())
            .and_then(|x| x.try_into().ok())
            .ok_or(GroupError("stale_account_head"))?,
    }))
}

/// Whether `intent` is one of the changes ADR-0380 allows, by its shape alone: a member's own device brings or takes out
/// another device of the same member, or, where an admin approves new devices, an admin's device brings it. Everything
/// else about devices stays under ADR-0207.
pub(super) fn own_device_rule(parent: &GroupState, intent: &Intent, actor: &Principal) -> bool {
    let Ok((who, _)) = target_of(&intent.args) else {
        return false;
    };
    let approval = parent.policy.new_device_policy == ADMIN_APPROVAL;
    match (intent.operation, intent.authorization_kind) {
        (op::DEVICE_REMOVE_REVOKED, 4) => who == *actor,
        (op::DEVICE_ADD, 4) => who == *actor && !approval,
        (op::DEVICE_ADD, 1) => approval && check_inviter(parent, actor).is_ok(),
        _ => false,
    }
}

fn signed_state(signed: &str) -> Option<Acs> {
    let v = crate::crypto::cbor::decode(&unhex(signed).ok()?).ok()?;
    Acs::from_body(v.get(1).ok()?.b().ok()?).ok()
}

fn credentials(list: &[String]) -> Vec<Credential> {
    (list.iter())
        .filter_map(|x| Credential::from_body(&unhex(x).ok()?).ok())
        .collect()
}

impl AppState {
    /// The account state a device operation names, if it is one this device verified: the newest it holds, or one on the
    /// way to it. An account moves on while a Commit travels, so a member that already knows the next state still accepts
    /// a Commit that names the one before it.
    pub(super) fn group_named_state(
        &self,
        room: &str,
        account: &[u8],
        generation: u64,
        hash: &[u8; 32],
    ) -> Option<(Acs, Vec<Credential>)> {
        let is =
            |a: &Acs| a.account_id == account && a.generation == generation && a.hash() == hash[..];
        let (tip, creds) = (self.group_commit_heads(room).into_iter())
            .find(|(head, _)| head.account_id == account)?;
        if is(&tip) {
            return Some((tip, creds));
        }
        if tip.generation <= generation {
            return None;
        }
        // Every chain below was verified up to a state this device pinned.
        let key = hex(account);
        let own = (self.carry_own_tip().ok()).is_some_and(|t| t.account_id == account);
        if own {
            return (self.acs_chain.iter().rev())
                .filter_map(|s| signed_state(s))
                .find(is)
                .map(|a| (a, credentials(&self.acs_credentials)));
        }
        let peer = (self.group_carriage.peer_chains.get(&key)).map(|p| (&p.states, &p.credentials));
        let pin = (self.group_carriage.room_head(room, &key)).map(|p| (&p.chain, &p.credentials));
        (peer.into_iter().chain(pin))
            .find_map(|(states, creds)| {
                (states.iter().rev())
                    .filter_map(|s| signed_state(s))
                    .find(is)
                    .map(|a| (a, credentials(creds)))
            })
            .or_else(|| {
                // No kept proof crosses a recovery, but this device checked the states itself.
                let passed = self.group_carriage.passed_states.get(&key)?;
                passed
                    .before(&tip)
                    .find(is)
                    .map(|a| (a, credentials(&passed.credentials)))
            })
    }

    /// Whether a device operation of ADR-0380 names an account state this device cannot check yet.
    pub(super) fn group_named_state_missing(&self, room: &str, o: &DeviceOp) -> bool {
        self.group_named_state(room, &o.who.id, o.generation, &o.head)
            .is_none()
    }

    /// The evidence of an ADR-0380 change: the named state lists the device as active for an Add, and as revoked or
    /// quarantined for a removal.
    pub(super) fn group_own_device_ok(&self, parent: &GroupState, intent: &Intent) -> R<()> {
        let o = device_op(intent)?.ok_or(GroupError("unknown_operation"))?;
        let room = hex(&parent.conversation_id);
        let (named, creds) = self
            .group_named_state(&room, &o.who.id, o.generation, &o.head)
            .ok_or(GroupError("stale_account_head"))?;
        let there = self
            .group_dir(&parent.conversation_id)
            .remove(&hex(&o.device));
        let ok = if intent.operation == op::DEVICE_REMOVE_REVOKED {
            there.is_some_and(|r| r.account == hex(&o.who.id))
                && (device_in(&named.revoked, &o.device)
                    || device_in(&named.quarantined, &o.device))
        } else {
            there.is_none()
                && !safety_frozen(&named)
                && creds
                    .iter()
                    .any(|c| o.device == c.device_id && active_in(&named, c))
        };
        if ok { Ok(()) } else { err("not_authorized") }
    }

    /// Prove the one leaf a `device.add` brings against the account state the Commit names. An older rule than ADR-0380
    /// knows only the newest state, and [`Self::group_apply_at`] still asks for exactly that one there.
    pub(super) fn group_bind_named(&self, room: &str, o: &DeviceOp, ep: &Endpoint) -> R<Bound> {
        if ep.device != o.device {
            return err("endpoint_unbound");
        }
        self.group_named_state(room, &o.who.id, o.generation, &o.head)
            .and_then(|(acs, creds)| endpoint_in(&acs, &creds, ep))
            .ok_or(GroupError("endpoint_unbound"))
    }

    /// The account's newest state here, for a change this device is about to make: `None` when it has none, or one under
    /// which nothing new is approved.
    pub(super) fn group_account_state(&self, room: &str, account: &[u8]) -> Option<Acs> {
        (self.group_heads(room).into_iter())
            .map(|(head, _)| head)
            .find(|head| head.account_id == account)
            .filter(|head| !safety_frozen(head))
    }

    /// The contacts whose device can bring an account's newest state.
    pub(super) fn group_contacts_of(&self, account: &str) -> Vec<String> {
        (self.relationships.values())
            .filter(|r| r.peer_account_id == account && r.state == RelState::Active && !r.blocked)
            .map(|r| r.id.clone())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::groups::{GenesisParams, Member, genesis, map};
    use om_codec::cbor::Value;

    #[test]
    fn who_may_change_a_members_devices_is_decided_by_the_groups_own_setting() {
        let who = |n: u8| Principal::account(vec![n; 32]);
        // an admin (1) and an ordinary member (2)
        let group = |policy: u64| {
            let mut g = genesis(&GenesisParams {
                conversation_id: vec![9; 32],
                creator: who(1),
                creator_incarnation: vec![1; 16],
                creator_device: vec![1; 16],
                admin_role_id: vec![0xa0; 16],
                member_role_id: vec![0xa1; 16],
                name: "Book club".into(),
                protection: 1,
            })
            .unwrap();
            g.policy.new_device_policy = policy;
            g.membership.push(Member {
                principal: who(2),
                incarnation: vec![2; 16],
                role_ids: vec![vec![0xa1; 16]],
                endpoint_policy: 1,
            });
            g
        };
        let (open, asks) = (group(1), group(ADMIN_APPROVAL));
        let (add, out) = (op::DEVICE_ADD, op::DEVICE_REMOVE_REVOKED);
        for (g, operation, kind, whose, by, allowed) in [
            // the member's own device, unless an admin approves new devices
            (&open, add, 4, 2, 2, true),
            (&asks, add, 4, 2, 2, false),
            // an admin's device, only where an admin approves
            (&open, add, 1, 2, 1, false),
            (&asks, add, 1, 2, 1, true),
            (&asks, add, 1, 2, 2, false),
            // nobody for somebody else, and a revoked device goes without approval
            (&open, add, 4, 1, 2, false),
            (&open, out, 4, 1, 2, false),
            (&asks, out, 4, 2, 2, true),
        ] {
            let intent = Intent {
                conversation_id: vec![9; 32],
                previous_state_hash: vec![1; 32],
                previous_state_version: 1,
                intent_id: vec![5; 16],
                operation,
                reducing: operation == out,
                args: map(vec![
                    (0, who(whose).value()),
                    (1, Value::Bytes(vec![whose; 16])),
                    (2, Value::Bytes(vec![7; 16])),
                    (3, Value::Uint(3)),
                ]),
                authorization_kind: kind,
                acs_head_hash: Some(vec![1; 32]),
                has_space_intent: false,
                join_ref: None,
            };
            assert_eq!(
                own_device_rule(g, &intent, &who(by)),
                allowed,
                "operation {operation} kind {kind} for {whose} by {by}"
            );
        }
    }
}
