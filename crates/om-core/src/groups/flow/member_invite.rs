// SPDX-License-Identifier: MPL-2.0
//! ADR-0372: how a member's invitation completes. The member who may not let people in asks the admins' devices, one
//! after the other; an admin's device that holds the signed offer and the signed consent adds the person by its own
//! Commit, at once or after that admin's yes (`join_rule` 2).

use super::readd::wait_ms;
use super::*;
use crate::groups::member_invite::{
    InviteConsent, InviteOffer, consent_current, key_package_hash, target,
};

/// People one member may have waiting for one admin's device.
const MAX_WAITING_PER_INVITER: usize = 32;
/// The person's device is asked for a new KeyPackage when the one it released is this old.
const RELEASE_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// A verified request to complete a member's invitation: every signature and every release was checked by the carriage.
pub(in crate::groups) struct MemberInvite {
    pub offer: Vec<u8>,
    pub consent: Vec<u8>,
    pub releases: Vec<DeviceRelease>,
}

/// Reasons that pass by themselves: the request stays and is tried again.
pub(super) fn passes(reason: &str) -> bool {
    matches!(
        reason,
        "journal_busy"
            | "join_needs_approval"
            | "commit_in_flight"
            | "outbox_full"
            | "waiting_for_apps"
            | "revoked_leaf_pending"
    )
}

/// Whether an invitation that arrives again is for the same group as the one this person said yes to.
pub(super) fn same_offer(old: Option<&str>, new: Option<&str>) -> bool {
    let read = |x: &str| {
        un(x)
            .and_then(|x| InviteOffer::read(&x))
            .ok()
            .map(|(_, hash)| hash)
    };
    match (old, new) {
        (None, None) => true,
        (Some(a), Some(b)) => read(a).is_some_and(|a| Some(a) == read(b)),
        _ => false,
    }
}

impl AppState {
    // ---- what each side signs --------------------------------------------------------------------------------------

    /// The inviter's signed word for one person and one group.
    pub(super) fn group_offer(
        &self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        invite_id: &[u8; 16],
        invitee: &[u8],
    ) -> R<String> {
        let id32 = |x: &[u8]| <[u8; 32]>::try_from(x).map_err(|_| GroupError("record_corrupt"));
        let offer = InviteOffer {
            invite_id: *invite_id,
            group: target(invite_id, conv),
            inviter: id32(&ctx.my_account)?,
            invitee: id32(invitee)?,
        };
        let device = my_device(ctx)?;
        let mut rnd = [0u8; 32];
        ctx.rng.fill_bytes(&mut rnd);
        Ok(h(&offer.sign(ctx.signer, &device, rnd)?))
    }

    /// The invited person's signed yes to `offer`, for exactly the KeyPackages it releases.
    pub(super) fn group_consent(
        &self,
        ctx: &mut GroupCtx<'_>,
        offer: &str,
        releases: &[DeviceRelease],
        given_at: u64,
    ) -> R<String> {
        let (_, hash) = InviteOffer::read(&un(offer)?)?;
        let consent = InviteConsent {
            offer: hash,
            account: (ctx.my_account.as_slice().try_into())
                .map_err(|_| GroupError("record_corrupt"))?,
            key_packages: (releases.iter())
                .map(|r| Ok(key_package_hash(&un(&r.key_package)?)))
                .collect::<R<_>>()?,
            given_at,
        };
        let device = my_device(ctx)?;
        let mut rnd = [0u8; 32];
        ctx.rng.fill_bytes(&mut rnd);
        Ok(h(&consent.sign(ctx.signer, &device, rnd)?))
    }

    // ---- the inviter -----------------------------------------------------------------------------------------------

    /// The person said yes to an invitation of someone who cannot let them in: ask an admin's device now. `false` if
    /// this person can add them alone, or the answer came without the proof an admin needs (an older app).
    pub(super) fn group_ask_first(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        invite_id: &str,
        rep: &mut GroupReply,
    ) -> R<bool> {
        let inv = &self.group_invites[invite_id];
        let me = Principal::account(ctx.my_account.clone());
        if inv.consent.is_none()
            || self
                .group_state(&un(&inv.conversation_id)?)?
                .capabilities_of(&me)
                .contains(CAP_ADMIT)
        {
            return Ok(false);
        }
        self.group_invites.get_mut(invite_id).expect("found").ask = Some(Ask {
            tries: 0,
            next_ms: ctx.now_ms,
            since_ms: ctx.now_ms,
        });
        rep.events.push(GroupEvent::WaitingForAdmin {
            invite_id: invite_id.to_string(),
        });
        if self.carry_member_invite_ready(&self.group_invites[invite_id]) {
            self.group_member_invite_step(ctx, invite_id, rep)?;
        }
        Ok(true)
    }

    fn group_member_invite_due(&self, i: &GroupInviteRec, now_ms: u64) -> bool {
        let Some(given_at) = i.given_at.filter(|_| i.dir == InviteDir::Outgoing) else {
            return false;
        };
        let old = !consent_current(given_at, now_ms / 1000);
        if i.invited_by.is_some() {
            return old && i.state != InviteState::Admitting;
        }
        if i.own_device.is_some() {
            // Its other steps are `group_own_step`'s (ADR-0380).
            return i.state == InviteState::Accepted
                && i.ask
                    .is_some_and(|a| a.next_ms <= now_ms && self.carry_member_invite_ready(i));
        }
        match i.state {
            InviteState::Offered => old,
            InviteState::Accepted => i
                .ask
                .is_some_and(|a| old || (a.next_ms <= now_ms && self.carry_member_invite_ready(i))),
            _ => false,
        }
    }

    pub(super) fn group_member_invites_due(&self, now_ms: u64) -> bool {
        (self.group_invites.values()).any(|i| self.group_member_invite_due(i, now_ms))
    }

    /// Everything due about members' invitations: ask the next admin's device, give up, forget.
    pub(super) fn group_member_invites_step(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let due: Vec<String> = (self.group_invites.values())
            .filter(|i| self.group_member_invite_due(i, ctx.now_ms))
            .map(|i| i.id.clone())
            .collect();
        for id in due {
            self.group_member_invite_step(ctx, &id, rep)?;
        }
        Ok(())
    }

    fn group_member_invite_step(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        id: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let inv = self.group_invites[id].clone();
        if inv.invited_by.is_some() {
            // On an admin's device: a yes this old is not acted on any more, so nothing needs remembering either.
            self.group_member_invite_forget(id, inv.state == InviteState::Done);
            return Ok(());
        }
        let conv = un(&inv.conversation_id)?;
        let current = (inv.given_at).is_some_and(|t| consent_current(t, ctx.now_ms / 1000));
        let g = (self.group_state(&conv).ok()).filter(|_| {
            let peer = self.group_invite_peer(&ctx.my_account, &inv.relationship_id);
            current && peer.is_ok()
        });
        let Some(g) = g else {
            if inv.own_device.is_some() {
                self.group_own_again(id, ctx.now_ms);
                return Ok(());
            }
            let i = self.group_invites.get_mut(id).expect("found");
            i.state = InviteState::Expired;
            i.ask = None;
            rep.events.push(GroupEvent::AdmitBlocked {
                invite_id: id.to_string(),
                reason: "invite_expired",
            });
            return Ok(());
        };
        let caps = g.capabilities_of(&Principal::account(ctx.my_account.clone()));
        let own = inv.own_device.is_some();
        if own
            && (caps.contains(CAP_ADMIT)
                || g.policy.new_device_policy != crate::groups::own_device::ADMIN_APPROVAL)
        {
            // No admin is needed any more.
            self.group_invites.get_mut(id).expect("found").ask = None;
            self.group_own.look_again();
            return Ok(());
        }
        if caps.contains(CAP_ADMIT) {
            // This person became an admin meanwhile, and adds them as any admin does.
            self.group_invites.get_mut(id).expect("found").ask = None;
            if let Err(x) = self.group_admit(ctx, id, rep) {
                rep.events.push(GroupEvent::AdmitBlocked {
                    invite_id: id.to_string(),
                    reason: x.0,
                });
            }
            return Ok(());
        }
        let Some(ask) = inv.ask else {
            return Ok(());
        };
        let stale = ask.since_ms.saturating_add(RELEASE_MS) <= ctx.now_ms
            || inv.releases.iter().any(|r| {
                un(&r.key_package).is_ok_and(|kp| {
                    ctx.engine
                        .key_package_endpoint(&kp)
                        .is_err_and(|e| e.0 == "key_package_expired")
                })
            });
        if stale && own {
            self.group_own_again(id, ctx.now_ms);
            return Ok(());
        }
        if stale {
            return self.group_member_invite_renew(id, rep);
        }
        let to = self.group_admitters(&g, ctx.engine.device_id(), ctx.now_ms / 1000);
        let i = self.group_invites.get_mut(id).expect("found");
        i.ask = Some(Ask {
            tries: ask.tries.saturating_add(1),
            next_ms: ctx.now_ms.saturating_add(wait_ms(ask.tries)),
            ..ask
        });
        // Without a usable proof of the person's account just now, or anyone to ask, this turn passes.
        if (own || caps.contains("room.invite"))
            && !to.is_empty()
            && let Ok(frame) = self.carry_member_invite_frame(ctx, &inv)
        {
            let (device, account) = &to[ask.tries as usize % to.len()];
            rep.out.push(Outbound {
                to: Target::Device {
                    account: un(account)?,
                    device: un(device)?,
                },
                wire: std::sync::Arc::new(GroupWire::MemberInvite {
                    conversation_id: inv.conversation_id.clone(),
                    invite_id: id.to_string(),
                    frame: h(&frame),
                }),
            });
        }
        Ok(())
    }

    /// The devices that may complete an invitation and can be reached, in the order every member asks them: the group's
    /// coordinator succession first.
    fn group_admitters(&self, g: &GroupState, me: &[u8], now_s: u64) -> Vec<(String, String)> {
        let conv = h(&g.conversation_id);
        let mut v: Vec<_> = (self.group_dir(&g.conversation_id).into_iter())
            .filter(|(d, r)| {
                *d != h(me)
                    && un(&r.account).is_ok_and(|a| {
                        g.capabilities_of(&Principal::account(a))
                            .contains(CAP_ADMIT)
                    })
                    && un(d).is_ok_and(|d| {
                        (self.group_carriage.peer(&conv, &d)).is_some_and(|p| p.expires_at > now_s)
                    })
            })
            .map(|(d, r)| {
                let place = (g.coordinator_succession.iter()).position(|x| h(x) == d);
                (place.unwrap_or(usize::MAX), d, r.account)
            })
            .collect();
        v.sort();
        v.into_iter().map(|(_, d, a)| (d, a)).collect()
    }

    /// Ask the person's device for a new KeyPackage with the same invitation: they said yes to it, so it answers by
    /// itself, and its new consent still says when they did.
    fn group_member_invite_renew(&mut self, id: &str, rep: &mut GroupReply) -> R<()> {
        let i = self
            .group_invites
            .get_mut(id)
            .ok_or(GroupError("unknown_invite"))?;
        i.state = InviteState::Offered;
        i.releases.clear();
        i.consent = None;
        i.ask = None;
        let i = i.clone();
        rep.out.push(Outbound {
            to: Target::Relationship(i.relationship_id),
            wire: std::sync::Arc::new(GroupWire::Invite {
                invite_id: i.id,
                conversation_id: i.conversation_id,
                name: i.group_name,
                profile: i.profile,
                offer: i.offer,
            }),
        });
        Ok(())
    }

    // ---- an admin's device -----------------------------------------------------------------------------------------

    /// Whether the inviter named in a relayed invitation may still ask for this person, and the person's yes still
    /// stands. An invitation of this device's own person passes.
    pub(super) fn group_member_invite_current(
        &self,
        inv: &GroupInviteRec,
        g: &GroupState,
        now_s: u64,
    ) -> R<()> {
        let Some(by) = &inv.invited_by else {
            return Ok(());
        };
        let given_at = inv.given_at.ok_or(GroupError("record_corrupt"))?;
        if !consent_current(given_at, now_s) {
            return err("invite_expired");
        }
        if inv.own_device.is_some() {
            let who = Principal::account(un(by)?);
            let asked = g.policy.new_device_policy == crate::groups::own_device::ADMIN_APPROVAL;
            return if asked && g.member(&who).is_some() {
                Ok(())
            } else {
                err("inviter_not_authorized")
            };
        }
        if !(g.capabilities_of(&Principal::account(un(by)?))).contains("room.invite") {
            return err("inviter_not_authorized");
        }
        if let Some(v) = &inv.via_link {
            super::links::link_open(g, &v.join_ref, now_s)?;
        }
        // Someone taken out after they said yes does not come back by the same yes.
        let removed = (self.group_member_log.get(&inv.conversation_id))
            .into_iter()
            .flatten()
            .filter(|n| n.at_ms / 1000 >= given_at)
            .flat_map(|n| &n.changes)
            .any(|c| c.field == "member_removed" && c.from == inv.peer_account);
        if removed {
            return err("removed_since_consent");
        }
        Ok(())
    }

    /// A member asks this device to complete an invitation. Adds the person, or keeps the request until this person or
    /// the group's next Commit decides; a request that cannot succeed leaves nothing behind but the event. Returns the
    /// invitation's id if it was kept or acted on.
    pub(in crate::groups) fn group_member_invite_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        req: MemberInvite,
        rep: &mut GroupReply,
    ) -> R<Option<String>> {
        let (offer, _) = InviteOffer::read(&req.offer)?;
        let given_at = InviteConsent::given(&req.consent).ok_or(GroupError("malformed"))?;
        let (id, key) = (h(&offer.invite_id), h(conv));
        let (by, peer) = (h(&offer.inviter), h(&offer.invitee));
        let g = self.group_state(conv)?;
        // A member asks for another device of their own (ADR-0380), or for a person who is not here yet.
        let own = offer.inviter == offer.invitee;
        let own_device = match req.releases.as_slice() {
            [r] if own => Some(r.device.clone()),
            _ if own => return err("release_mismatch"),
            _ => None,
        };
        let there = match &own_device {
            Some(d) => self.group_dir(conv).contains_key(d),
            None => (g.member(&Principal::account(offer.invitee.to_vec()))).is_some(),
        };
        if there {
            return Ok(None); // another admin was first
        }
        let me = Principal::account(ctx.my_account.clone());
        if !g.capabilities_of(&me).contains(CAP_ADMIT) || self.group_leaving.contains(&key) {
            return err("not_authorized");
        }
        let known = self.group_invites.get(&id);
        if let Some(i) = known {
            let same = i.dir == InviteDir::Outgoing
                && i.conversation_id == key
                && i.peer_account == peer
                && i.invited_by.as_ref() == Some(&by);
            if !same {
                return err("invite_refused");
            }
            // Being added, or this admin said no: asking again changes neither.
            if matches!(i.state, InviteState::Admitting | InviteState::Declined) {
                return Ok(None);
            }
        }
        let waiting = |i: &&GroupInviteRec| {
            i.id != id && i.conversation_id == key && i.state == InviteState::Accepted
        };
        // This admin's own invitation of the same person is further along.
        if (self.group_invites.values()).filter(waiting).any(|i| {
            i.peer_account == peer && i.dir == InviteDir::Outgoing && i.own_device == own_device
        }) {
            return Ok(None);
        }
        if (self.group_invites.values())
            .filter(waiting)
            .filter(|i| i.invited_by.as_ref() == Some(&by) && i.via_link.is_none())
            .count()
            >= MAX_WAITING_PER_INVITER
        {
            return err("too_many_waiting");
        }
        // A yes lets a person in once: an invitation that was used up needs a new one.
        let approved = known.is_some_and(|i| i.approved && i.state == InviteState::Accepted);
        let inv = GroupInviteRec {
            id: id.clone(),
            conversation_id: key,
            group_name: g.profile.name.clone(),
            dir: InviteDir::Outgoing,
            state: InviteState::Accepted,
            relationship_id: String::new(),
            peer_account: peer,
            releases: req.releases,
            intent_id: None,
            created_ms: ctx.now_ms,
            rejoin: None,
            approved,
            profile: mls(ctx.engine.group_profile(&self.group_mls_id(conv)?))?,
            offer: Some(h(&req.offer)),
            consent: Some(h(&req.consent)),
            given_at: Some(given_at),
            ask: None,
            invited_by: Some(by),
            link: None,
            via_link: None,
            own_device,
        };
        self.group_member_invite_current(&inv, &g, ctx.now_ms / 1000)?;
        self.group_invites.insert(id.clone(), inv);
        self.group_own.look |= own;
        if let Err(x) = self.group_admit(ctx, &id, rep) {
            rep.events.push(GroupEvent::AdmitBlocked {
                invite_id: id.clone(),
                reason: x.0,
            });
            if self.group_member_invite_failed(&id, x.0) {
                return Ok(None);
            }
        }
        Ok(Some(id))
    }

    /// A relayed invitation could not be completed: unless the reason passes by itself it is forgotten, and a later
    /// request starts afresh. `true` if it was.
    pub(super) fn group_member_invite_failed(&mut self, id: &str, reason: &str) -> bool {
        let relayed = (self.group_invites.get(id)).is_some_and(|i| i.invited_by.is_some());
        if !relayed || passes(reason) {
            return false;
        }
        self.group_member_invite_forget(id, false);
        true
    }

    /// Forget a relayed invitation, the routes released with it and, unless the person is in the group, their pin.
    pub(super) fn group_member_invite_forget(&mut self, id: &str, member: bool) {
        let Some(i) = self.group_invites.remove(id) else {
            return;
        };
        let c = &mut self.group_carriage;
        c.peers.remove(&crate::groups::carry::invite_room(id));
        let member = member
            || (self.groups.get(&i.conversation_id))
                .and_then(|g| g.open().ok())
                .zip(un(&i.peer_account).ok())
                .is_some_and(|(g, a)| g.member(&Principal::account(a)).is_some());
        if !member {
            c.room_heads.remove(&crate::groups::carriage::room_head_key(
                &i.conversation_id,
                &i.peer_account,
            ));
        }
    }

    // ---- both ------------------------------------------------------------------------------------------------------

    /// The group's members changed: an invitation whose person is in it is finished, whoever added them.
    pub(super) fn group_member_invites_after(&mut self, conv: &[u8], after: &GroupState) {
        let key = h(conv);
        // Nobody lets a blocked person in, so an invitation of theirs waits for nothing (ADR-0371).
        let x = after.moderation();
        let blocked: Vec<(String, bool)> = (self.group_invites.values())
            .filter(|i| {
                i.dir == InviteDir::Outgoing
                    && i.conversation_id == key
                    && i.intent_id.is_none()
                    && matches!(i.state, InviteState::Offered | InviteState::Accepted)
                    && un(&i.peer_account).is_ok_and(|a| x.banned(&Principal::account(a)))
            })
            .map(|i| (i.id.clone(), i.invited_by.is_some()))
            .collect();
        for (id, relayed) in blocked {
            if relayed {
                self.group_member_invite_forget(&id, false);
            } else {
                let i = self.group_invites.get_mut(&id).expect("listed");
                i.state = InviteState::Declined;
                i.ask = None;
            }
        }
        let done: Vec<(String, bool)> = (self.group_invites.values())
            .filter(|i| {
                i.dir == InviteDir::Outgoing
                    && i.conversation_id == key
                    && i.given_at.is_some()
                    && i.own_device.is_none()
                    && i.intent_id.is_none()
                    && matches!(i.state, InviteState::Offered | InviteState::Accepted)
                    && un(&i.peer_account)
                        .is_ok_and(|a| after.member(&Principal::account(a)).is_some())
            })
            .map(|i| (i.id.clone(), i.invited_by.is_some()))
            .collect();
        for (id, relayed) in done {
            if relayed {
                self.group_member_invite_forget(&id, true);
            } else {
                let i = self.group_invites.get_mut(&id).expect("listed");
                i.state = InviteState::Done;
                i.ask = None;
            }
        }
    }

    /// This person is in the group now: their other invitations into it are finished too, or it would be listed as one they
    /// still wait for. Only a signed offer says which group an invitation is for (ADR-0189 section 1.1, ADR-0372), and only
    /// to someone who knows the group; one without it stays.
    pub(super) fn group_member_invites_joined(&mut self, conv: &[u8], now_s: u64) {
        let names = |i: &GroupInviteRec| {
            (i.offer.as_deref())
                .and_then(|o| InviteOffer::read(&un(o).ok()?).ok())
                .is_some_and(|(offer, _)| offer.names(conv))
        };
        for i in self.group_invites.values_mut() {
            if i.dir == InviteDir::Incoming
                && matches!(i.state, InviteState::Offered | InviteState::Accepted)
                && names(i)
            {
                i.state = InviteState::Done;
                i.conversation_id = h(conv);
                self.group_carriage
                    .retire_room(&crate::groups::carry::invite_room(&i.id), now_s);
            }
        }
    }

    /// This device moved to another branch, on which people it knew as added after `parent` are not: nobody removed them,
    /// their Add did not count. Where this person had invited one, the same invitation asks for a new KeyPackage.
    pub(super) fn group_member_invites_lost(
        &mut self,
        ctx: &GroupCtx<'_>,
        before: &GroupState,
        parent: &GroupState,
        now: &GroupState,
        rep: &mut GroupReply,
    ) -> R<()> {
        let key = h(&now.conversation_id);
        let lost: BTreeSet<String> = (before.membership.iter())
            .map(|m| &m.principal)
            .filter(|p| now.member(p).is_none() && parent.member(p).is_none())
            .map(|p| h(&p.id))
            .collect();
        if lost.is_empty() {
            return Ok(());
        }
        if let Some(last) = self
            .group_member_log
            .get_mut(&key)
            .and_then(|l| l.last_mut())
        {
            (last.changes).retain(|c| !(c.field == "member_removed" && lost.contains(&c.from)));
        }
        for id in self.group_invites_of(&key, |a| lost.contains(a), ctx.now_ms) {
            self.group_member_invite_renew(&id, rep)?;
        }
        Ok(())
    }

    /// A Commit of another branch, which does not count, added this person's invitee: the KeyPackage is used up there.
    pub(in crate::groups) fn group_member_invite_spent(
        &mut self,
        conv: &[u8],
        intent: &[u8],
        now_ms: u64,
        rep: &mut GroupReply,
    ) -> R<()> {
        let Some(who) = (Intent::decode(intent).ok())
            .filter(|i| i.operation == op::MEMBER_ADMIT && i.conversation_id == conv)
            .and_then(|i| Principal::parse(super::super::req(&i.args, 0).ok()?).ok())
        else {
            return Ok(());
        };
        if self.group_state(conv)?.member(&who).is_some() {
            return Ok(());
        }
        for id in self.group_invites_of(&h(conv), |a| *a == h(&who.id), now_ms) {
            self.group_member_invite_renew(&id, rep)?;
        }
        Ok(())
    }

    /// This person's own offered invitations into `conv` (hex) whose person said yes, for the accounts `of` picks.
    fn group_invites_of(
        &self,
        conv: &str,
        of: impl Fn(&String) -> bool,
        now_ms: u64,
    ) -> Vec<String> {
        (self.group_invites.values())
            .filter(|i| {
                i.dir == InviteDir::Outgoing
                    && i.conversation_id == conv
                    && i.offer.is_some()
                    && i.own_device.is_none()
                    && i.invited_by.is_none()
                    && i.intent_id.is_none()
                    && matches!(i.state, InviteState::Accepted | InviteState::Done)
                    && i.given_at
                        .is_some_and(|t| consent_current(t, now_ms / 1000))
                    && of(&i.peer_account)
            })
            .map(|i| i.id.clone())
            .collect()
    }

    /// This person's unfinished invitations into a group, for its page.
    pub(super) fn group_invitations(&self, g: &GroupState, admits: bool) -> Vec<InvitationView> {
        let key = h(&g.conversation_id);
        let mine: Vec<&GroupInviteRec> = (self.group_invites.values())
            .filter(|i| {
                i.dir == InviteDir::Outgoing
                    && i.conversation_id == key
                    && i.invited_by.is_none()
                    && i.rejoin.is_none()
                    && i.own_device.is_none()
                    && un(&i.peer_account).is_ok_and(|a| g.member(&Principal::account(a)).is_none())
            })
            .collect();
        let state = |i: &GroupInviteRec| match i.state {
            InviteState::Offered if i.given_at.is_some() => Some(InvitationState::WaitingForAdmin),
            InviteState::Offered => Some(InvitationState::Invited),
            InviteState::Accepted if admits => Some(InvitationState::Accepted),
            InviteState::Accepted if i.consent.is_some() => Some(InvitationState::WaitingForAdmin),
            InviteState::Accepted => Some(InvitationState::NeedsAdminInvite),
            InviteState::Admitting => Some(InvitationState::Accepted),
            InviteState::Expired
                if !mine
                    .iter()
                    .any(|x| x.peer_account == i.peer_account && x.created_ms > i.created_ms) =>
            {
                Some(InvitationState::Expired)
            }
            _ => None,
        };
        (mine.iter())
            .filter_map(|i| {
                Some(InvitationView {
                    invite_id: i.id.clone(),
                    account: i.peer_account.clone(),
                    display: self.group_contact_name(&i.peer_account),
                    state: state(i)?,
                })
            })
            .collect()
    }
}

fn my_device(ctx: &GroupCtx<'_>) -> R<[u8; 16]> {
    (ctx.engine.device_id().try_into()).map_err(|_| GroupError("record_corrupt"))
}
