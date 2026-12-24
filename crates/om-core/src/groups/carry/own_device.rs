// SPDX-License-Identifier: MPL-2.0
//! Carriage of ADR-0380: the invitation between a person's own devices, and the account states behind a change to a
//! member's devices.

use super::*;
use crate::groups::flow::OWN_DEVICES;
use crate::groups::member_invite::InviteOffer;
use crate::groups::own_device::{DeviceOp, device_op, own_device_rule};

impl AppState {
    /// An Invite, Accept or Decline from another device of this account, `sender`, which the caller checked against the
    /// account's newest state. It is queued for the flow like one from a contact, and nothing in it is believed because
    /// of who sent it: an offer must be signed by that device, and a release proven by the account's state.
    pub(crate) fn carry_own_lane_in(
        &mut self,
        event_id: &[u8; 16],
        sender: &[u8; 16],
        body: LaneBody,
        now_s: u64,
    ) -> R<()> {
        let eid = hex(event_id);
        if (self.group_carriage.lane_in.iter()).any(|x| x.event_id == eid) {
            return Ok(());
        }
        cg::lane_has_room(&self.group_carriage.lane_in, OWN_DEVICES)?;
        let account = self.carry_own_tip()?.account_id;
        let wire = match &body {
            LaneBody::Invite {
                invite_id,
                room_name,
                group_profile,
                offer,
                ..
            } => {
                let creds: Vec<Credential> = (self.acs_credentials.iter())
                    .filter_map(|x| Credential::from_body(&unhex(x).ok()?).ok())
                    .collect();
                let signed = offer.as_deref().ok_or(GroupError("invite_refused"))?;
                let (who, asked, _) = InviteOffer::open(signed, |d| {
                    (creds.iter().find(|c| &c.device_id == d)).map(|c| c.signing_pk.clone())
                })?;
                if who != *sender
                    || asked.invite_id != *invite_id
                    || asked.inviter != account
                    || asked.invitee != account
                {
                    return err("invite_refused");
                }
                GroupWire::Invite {
                    invite_id: hex(invite_id),
                    conversation_id: String::new(),
                    name: room_name.clone(),
                    profile: group_profile
                        .unwrap_or(super::super::migration::CLASSICAL_GROUP_PROFILE),
                    offer: Some(hex(signed)),
                }
            }
            LaneBody::Accept {
                invite_id,
                releases,
                consent,
                ..
            } => {
                let id = hex(invite_id);
                let inv = (self.group_invites.get(&id))
                    .filter(|i| {
                        i.dir == InviteDir::Outgoing
                            && i.state == InviteState::Offered
                            && i.relationship_id == OWN_DEVICES
                            && i.own_device.as_deref() == Some(&hex(sender))
                    })
                    .ok_or(GroupError("accept_unknown_invite"))?;
                let offer = inv.offer.clone();
                let [r] = releases.as_slice() else {
                    return err("release_mismatch");
                };
                let Trust::Ok(cred) = self.carry_trust(&invite_room(&id), &r.credential)? else {
                    return err("credential_not_committed");
                };
                if cred.account_id != account {
                    return err("credential_not_committed");
                }
                if cred.device_id != r.device || r.device != *sender {
                    return err("route_for_another_device");
                }
                let rec = RouteRecord::open(&r.route, &r.device, &cred.signing_pk, now_s)?;
                let out = vec![DeviceRelease {
                    device: hex(&r.device),
                    key_package: hex(&r.key_package),
                    pk: hex(&cred.signing_pk),
                }];
                let consent = (consent.as_deref()).and_then(|x| {
                    Self::carry_consent_in(offer.as_deref(), x, &hex(&account), &out)
                });
                self.group_carriage.learn_peer(
                    &invite_room(&id),
                    &r.device,
                    &rec,
                    &r.route,
                    &r.credential,
                )?;
                GroupWire::Accept {
                    invite_id: id,
                    releases: out,
                    consent,
                }
            }
            _ => return err("wrong_channel"),
        };
        self.group_carriage.lane_in.push(LaneIn {
            relationship_id: OWN_DEVICES.to_string(),
            event_id: eid,
            wire,
            received_s: now_s,
        });
        Ok(())
    }

    /// This account's own proof, for someone who may hold an older one.
    pub(in crate::groups) fn carry_own_proof(&self, head: Vec<u8>) -> R<cg::AccountHead> {
        let tip = self.carry_own_tip()?;
        Ok(cg::AccountHead {
            account: tip.account_id,
            head,
            state: tip.body(),
            credentials: all_bytes(&self.acs_credentials),
            chain: all_bytes(&self.acs_chain),
        })
    }

    /// The account whose newest state goes with a change to a member's devices, so that every member can check it: they
    /// may hold an older one, on which the device is not there yet, or not yet taken out.
    pub(super) fn carry_device_change_account(&self, intent: &[u8]) -> Option<String> {
        let intent = Intent::decode(&cg::envelope_body(intent).ok()?).ok()?;
        let o = device_op(&intent).ok()??;
        Some(hex(&o.who.id))
    }

    /// Before a change to a member's devices is judged: take the newer state of that account it brought, and say if this
    /// device still cannot check the one it names. `None`: not such a change, or not from a device of this group.
    pub(super) fn carry_device_change_in(
        &mut self,
        room: &str,
        conv: &[u8],
        signed_intent: &[u8],
        heads: &[cg::AccountHead],
    ) -> Option<DeviceChange> {
        let dir = self.group_devices.get(room)?;
        let (actor, body) = cg::open_intent(signed_intent, |d| {
            dir.get(&hex(d)).and_then(|r| unhex(&r.pk).ok())
        })
        .ok()?;
        let who = Principal::account(unhex(&dir.get(&hex(&actor))?.account).ok()?);
        let intent = Intent::decode(&body).ok()?;
        let op = device_op(&intent).ok()??;
        let g = self.group_state(conv).ok()?;
        g.member(&op.who)?;
        for h in heads.iter().filter(|h| h.account[..] == op.who.id[..]) {
            let k = cg::room_head_key(room, &hex(&h.account));
            match self.carry_room_head(room, h) {
                RoomHeadVerdict::Advance(rh) => {
                    self.group_carriage.room_heads.insert(k, rh);
                    self.group_own.look_again();
                }
                RoomHeadVerdict::Conflict => {
                    if let Some(rh) = self.group_carriage.room_heads.get_mut(&k) {
                        rh.conflict = true;
                    }
                }
                RoomHeadVerdict::Initial(_) | RoomHeadVerdict::Ignore => {}
            }
        }
        let own_rule = own_device_rule(&g, &intent, &who);
        let missing = own_rule && self.group_named_state_missing(room, &op);
        Some(DeviceChange {
            op,
            own_rule,
            missing,
        })
    }

    /// The credential of the device an ADR-0380 change adds: the account state the change names decides, not the newest.
    pub(super) fn carry_trust_named(
        &self,
        room: &str,
        o: &DeviceOp,
        signed: &[u8],
    ) -> Option<Credential> {
        let cred = Credential::from_body(&cg::envelope_body(signed).ok()?).ok()?;
        let (named, _) = self.group_named_state(room, &o.who.id, o.generation, &o.head)?;
        crate::groups::endpoint::active_in(&named, &cred).then_some(cred)
    }
}

/// What a received Commit says about a member's devices.
pub(super) struct DeviceChange {
    pub op: DeviceOp,
    /// ADR-0380 allows it, by its shape.
    pub own_rule: bool,
    /// It names an account state this device does not hold.
    pub missing: bool,
}
