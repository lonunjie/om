// SPDX-License-Identifier: MPL-2.0
//! The `member_invite` frame (kind 14, ADR-0372): a member hands an accepted invitation to an admin's device, with
//! everything that device needs to check it by itself.

use super::*;
use crate::groups::Principal;
use crate::groups::flow::{GroupInviteRec, MemberInvite};
use crate::groups::member_invite::{InviteConsent, InviteOffer, key_package_hash};

impl AppState {
    /// Whether this device holds the proof of the invited person's account (it asks their device for it, ADR-0229).
    pub(in crate::groups) fn carry_member_invite_ready(&self, inv: &GroupInviteRec) -> bool {
        inv.own_device.is_some()
            || self
                .group_carriage
                .peer_heads
                .contains_key(&inv.peer_account)
                && self
                    .group_carriage
                    .peer_chains
                    .contains_key(&inv.peer_account)
    }

    /// Whether this device can prove every member of `room` to a newcomer. The contacts whose proof it lacks are
    /// returned, so that their device can be asked for it; anyone else it cannot prove is an error.
    pub(crate) fn carry_proofs_missing(&self, room: &str, device: &[u8]) -> R<Vec<String>> {
        let tip = self.carry_own_tip()?;
        if !tip.control.iter().any(|d| d[..] == *device) && self.carry_cached_own_head().is_none() {
            return err("no_controller_head");
        }
        let own = hex(&tip.account_id);
        let accounts: BTreeSet<&String> = (self.group_devices.get(room).into_iter())
            .flat_map(|d| d.values().map(|r| &r.account))
            .filter(|a| **a != own)
            .collect();
        let mut ask = vec![];
        for a in accounts {
            if self.carry_contact_head(a).is_some() || self.carry_pinned_head(room, a).is_some() {
                continue;
            }
            let contact = (self.relationships.values())
                .find(|r| r.peer_account_id == *a && r.state == RelState::Active && !r.blocked);
            ask.push(
                contact
                    .ok_or(GroupError("member_evidence_missing"))?
                    .id
                    .clone(),
            );
        }
        Ok(ask)
    }

    /// The offer an invitation brought, if it is the inviter's signed word for this very invitation and this person.
    /// Anything else counts as no offer.
    pub(super) fn carry_offer_in(
        &self,
        rel: &str,
        invite_id: &[u8; 16],
        signed: &[u8],
    ) -> Option<String> {
        let r = self.relationships.get(rel)?;
        let creds: Vec<Credential> = (r.peer_credentials.iter())
            .filter_map(|x| Credential::from_body(&unhex(x).ok()?).ok())
            .filter(|c| Self::rel_active(r, c))
            .collect();
        let (_, offer, _) = InviteOffer::open(signed, |d| {
            (creds.iter().find(|c| &c.device_id == d)).map(|c| c.signing_pk.clone())
        })
        .ok()?;
        (offer.invite_id == *invite_id
            && hex(&offer.inviter) == r.peer_account_id
            && offer.invitee == self.carry_own_tip().ok()?.account_id)
            .then(|| hex(signed))
    }

    /// The consent an answer brought, if it is that person's signed yes to `offer` for what they release.
    pub(super) fn carry_consent_in(
        offer: Option<&str>,
        signed: &[u8],
        account: &str,
        releases: &[DeviceRelease],
    ) -> Option<String> {
        let (_, hash) = InviteOffer::read(&unhex(offer?).ok()?).ok()?;
        check_consent(signed, &hash, account, releases).ok()?;
        Some(hex(signed))
    }

    pub(in crate::groups) fn carry_member_invite_frame(
        &self,
        ctx: &mut GroupCtx<'_>,
        inv: &GroupInviteRec,
    ) -> R<Vec<u8>> {
        let signed = |x: &Option<String>| un(x.as_deref().ok_or(GroupError("record_corrupt"))?);
        let room = invite_room(&inv.id);
        let releases = (inv.releases.iter())
            .map(|r| {
                let device = un16(&r.device)?;
                let p = (self.group_carriage.peer(&room, &device))
                    .ok_or(GroupError("member_evidence_missing"))?;
                Ok(Release {
                    device,
                    key_package: un(&r.key_package)?,
                    credential: un(&p.credential)?,
                    route: un(&p.record)?,
                })
            })
            .collect::<R<_>>()?;
        let head = if inv.own_device.is_some() {
            let device =
                (ctx.engine.device_id().try_into()).map_err(|_| GroupError("record_corrupt"))?;
            let tip = self.carry_own_tip()?;
            let head = if tip.control.contains(&device) && !tip.quarantined.contains(&device) {
                let rnd = crate::crypto::rng::arr32(&mut *ctx.rng);
                let (account, hash) = (&tip.account_id, tip.hash());
                cg::sign_account_head(ctx.signer, &device, account, tip.generation, &hash, rnd)
            } else {
                (self.carry_cached_own_head()).ok_or(GroupError("no_controller_head"))?
            };
            self.carry_own_proof(head)?
        } else {
            self.carry_contact_head(&inv.peer_account)
                .ok_or(GroupError("member_evidence_missing"))?
        };
        cg::encode_frame(&FrameBody::MemberInvite {
            offer: signed(&inv.offer)?,
            consent: signed(&inv.consent)?,
            releases,
            head,
        })
    }

    /// `member_invite` (kind 14). Nothing in it is believed because of who sent it: the offer must be signed by a device
    /// of this group's roster for its own account and open to this group, the released credentials must be proven by the
    /// invited person's account, and the consent must be signed by one of those devices over this offer and these
    /// KeyPackages.
    pub(super) fn carry_member_invite_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        offer: Vec<u8>,
        consent: Vec<u8>,
        releases: Vec<Release>,
        head: cg::AccountHead,
    ) -> R<GroupReply> {
        let room = held.room;
        if !self.groups.contains_key(room) {
            return err("unknown_group");
        }
        let conv = un(room)?;
        let dir = self.group_devices.get(room).cloned().unwrap_or_default();
        let (device, asked, offer_hash) =
            InviteOffer::open(&offer, |d| dir.get(&hex(d)).and_then(|r| unhex(&r.pk).ok()))?;
        let by = &dir[&hex(&device)];
        if by.account != hex(&asked.inviter)
            || !self.group_device_authorized(room, &asked.inviter, &device, &un(&by.pk)?)
        {
            return err("not_authorized");
        }
        if !asked.names(&conv) {
            return err("route_for_another_room");
        }
        let invitee = hex(&asked.invitee);
        if head.account != asked.invitee {
            return err("credential_not_committed");
        }
        // This person blocked them: their device does not let them in; another admin's may.
        if (self.relationships.values()).any(|r| r.peer_account_id == invitee && r.blocked) {
            return err("not_authorized");
        }
        // The newcomer must be able to prove everyone who is there (ADR-0189 section 1.4): ask for what is missing first.
        let refresh = self.carry_proofs_missing(room, gctx.engine.device_id())?;
        if !refresh.is_empty() {
            return self.carry_hold(held, "account_head_missing", refresh, vec![]);
        }
        let key = cg::room_head_key(room, &invitee);
        let had = self.group_carriage.room_heads.contains_key(&key);
        match self.carry_room_head(room, &head) {
            RoomHeadVerdict::Initial(rh) | RoomHeadVerdict::Advance(rh) => {
                self.group_carriage.room_heads.insert(key.clone(), rh);
            }
            RoomHeadVerdict::Conflict => {
                if let Some(rh) = self.group_carriage.room_heads.get_mut(&key) {
                    rh.conflict = true;
                }
            }
            RoomHeadVerdict::Ignore => {}
        }
        let (mut out, mut routes) = (vec![], vec![]);
        for r in &releases {
            let cred = match self.carry_trust(room, &r.credential)? {
                Trust::Ok(c) => c,
                Trust::Hold {
                    refresh,
                    unanchored,
                } => {
                    if !had {
                        self.group_carriage.room_heads.remove(&key);
                    }
                    return self.carry_hold(held, "account_head_missing", refresh, unanchored);
                }
            };
            if cred.account_id != asked.invitee {
                return err("credential_not_committed");
            }
            if cred.device_id != r.device {
                return err("route_for_another_device");
            }
            let rec = RouteRecord::open(&r.route, &r.device, &cred.signing_pk, held.now_s)?;
            out.push(DeviceRelease {
                device: hex(&r.device),
                key_package: hex(&r.key_package),
                pk: hex(&cred.signing_pk),
            });
            routes.push((r, rec));
        }
        check_consent(&consent, &offer_hash, &invitee, &out)?;
        let mut rep = GroupReply::default();
        let kept = self.group_member_invite_in(
            gctx,
            &conv,
            MemberInvite {
                offer,
                consent,
                releases: out,
            },
            &mut rep,
        )?;
        match kept {
            Some(id) => {
                for (r, rec) in routes {
                    self.group_carriage.learn_peer(
                        &invite_room(&id),
                        &r.device,
                        &rec,
                        &r.route,
                        &r.credential,
                    )?;
                }
            }
            None if !had
                && !(self.group_devices.get(room))
                    .is_some_and(|d| d.values().any(|r| r.account == invitee))
                && !(self.group_invites.values())
                    .any(|i| i.conversation_id == room && i.peer_account == invitee) =>
            {
                self.group_carriage.room_heads.remove(&key);
            }
            None => {}
        }
        Ok(rep)
    }

    /// Whether a Welcome for an offered invitation may come from `signer` (an account, hex) instead of the inviter: only
    /// if its state holds the inviter, and the signer as someone who may let people in.
    pub(super) fn carry_welcome_by_admin(inv: &GroupInviteRec, state: &[u8], signer: &str) -> bool {
        let member = |g: &GroupState, a: &str| {
            un(a)
                .map(Principal::account)
                .ok()
                .filter(|p| g.member(p).is_some())
        };
        inv.offer.is_some()
            && GroupState::decode(state).is_ok_and(|g| {
                member(&g, &inv.peer_account).is_some()
                    && member(&g, signer)
                        .is_some_and(|p| g.capabilities_of(&p).contains("room.manage_admission"))
            })
    }
}

/// The consent is signed by a released device of `account`, answers the offer and covers every released KeyPackage.
pub(super) fn check_consent(
    signed: &[u8],
    offer: &[u8; 32],
    account: &str,
    releases: &[DeviceRelease],
) -> R<()> {
    let (_, yes) = InviteConsent::open(signed, |d| {
        let r = releases.iter().find(|r| r.device == hex(d))?;
        unhex(&r.pk).ok()
    })?;
    let covered = releases.iter().all(|r| {
        unhex(&r.key_package).is_ok_and(|k| yes.key_packages.contains(&key_package_hash(&k)))
    });
    if yes.offer != *offer || hex(&yes.account) != account || !covered {
        return err("consent_mismatch");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::groups::{GenesisParams, genesis};

    #[test]
    fn only_someone_the_state_lets_admit_may_welcome_in_the_inviters_place() {
        let (admin, inviter, member) = ([1u8; 32], [2u8; 32], [3u8; 32]);
        let mut g = genesis(&GenesisParams {
            conversation_id: vec![9; 32],
            creator: Principal::account(admin.to_vec()),
            creator_incarnation: vec![1; 16],
            creator_device: vec![1; 16],
            admin_role_id: vec![2; 16],
            member_role_id: vec![3; 16],
            name: "g".into(),
            protection: 1,
        })
        .unwrap();
        for (n, who) in [(4u8, inviter), (5, member)] {
            let mut m = g.membership[0].clone();
            m.principal = Principal::account(who.to_vec());
            m.incarnation = vec![n; 16];
            m.role_ids = vec![vec![3; 16]];
            g.membership.push(m);
        }
        let inv = |offer: Option<&str>| -> GroupInviteRec {
            serde_json::from_value(serde_json::json!({
                "id": "00", "conversationId": "", "groupName": "g", "dir": "incoming", "state": "accepted",
                "relationshipId": "r", "peerAccount": hex(&inviter), "releases": [], "intentId": null,
                "createdMs": 0, "offer": offer,
            }))
            .unwrap()
        };
        let by = |inv: &GroupInviteRec, g: &GroupState, who: &[u8; 32]| {
            AppState::carry_welcome_by_admin(inv, &g.encode(), &hex(who))
        };
        assert!(by(&inv(Some("00")), &g, &admin));
        assert!(!by(&inv(Some("00")), &g, &member), "a member may not");
        assert!(!by(&inv(Some("00")), &g, &[7; 32]), "a stranger may not");
        assert!(!by(&inv(None), &g, &admin), "nor anyone without an offer");
        g.membership.retain(|m| m.principal.id != inviter);
        assert!(
            !by(&inv(Some("00")), &g, &admin),
            "the inviter must be there"
        );
    }
}
