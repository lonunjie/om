// SPDX-License-Identifier: MPL-2.0
//! The frames of ADR-0367 section 5: a device on a losing branch asks to be added again (kind 12), a device of the
//! winning branch answers with a recovery Commit (kind 13) and a Welcome that names the request.

use super::*;
use crate::groups::binding::{claimed_signer, verify_binding};
use crate::groups::carriage::ReaddRequest;

impl AppState {
    /// Judge a Commit whose parent this device moved on from; `None` if it is not such a one. One made at the same time
    /// as the Commit this device just came back by waits for that Commit, which names the parent.
    pub(super) fn carry_judge(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        conv: &[u8],
        claim: &Claim<'_>,
    ) -> R<Option<GroupReply>> {
        if let Some(lost) = self.group_judge_late(conv, claim, gctx.now_ms)? {
            let mut rep = self.group_judged(gctx, conv, lost)?;
            if !lost
                && let Some((_, intent)) = (claim.signed_intent)
                    .and_then(|s| Some((cg::envelope_signer(s)?, cg::envelope_body(s).ok()?)))
            {
                self.group_member_invite_spent(conv, &intent, gctx.now_ms, &mut rep)?;
            }
            return Ok(Some(rep));
        }
        if self
            .group_past
            .get(held.room)
            .is_some_and(|p| p.beside_return(claim))
        {
            return self
                .carry_hold(held, "commit_parent_missing", vec![], vec![])
                .map(Some);
        }
        Ok(None)
    }

    /// The signed request of this device, naming its own route.
    pub(super) fn carry_readd_request_out<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        wire: &GroupWire,
    ) -> R<FrameBody> {
        let GroupWire::ReaddRequest {
            conversation_id,
            request_id,
            parent_epoch,
            wanted,
            key_package,
        } = wire
        else {
            return err("frame_kind_not_wired");
        };
        let route = self.carry_route_for(env, conversation_id)?;
        let mut rnd = [0u8; 32];
        env.rng.fill_bytes(&mut rnd);
        let request = ReaddRequest {
            conversation: un32(conversation_id)?,
            request_id: un16(request_id)?,
            parent_epoch: *parent_epoch,
            wanted: un32(wanted)?,
            key_package: un(key_package)?,
            route,
        }
        .sign(env.signer, &env.device_id, rnd)?;
        Ok(FrameBody::ReaddRequest { request })
    }

    /// The Welcome that answers a request: every device of the group with its evidence, and the heads this device holds.
    pub(super) fn carry_readd_welcome_body<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        wire: &GroupWire,
    ) -> R<FrameBody> {
        let GroupWire::ReaddWelcome {
            conversation_id,
            request_id,
            welcome,
            state,
            directory,
        } = wire
        else {
            return err("frame_kind_not_wired");
        };
        let mut routes = vec![];
        for (dev, _, _) in directory {
            let device = un16(dev)?;
            let (credential, route) = if device == env.device_id {
                let route = self.carry_route_for(env, conversation_id)?;
                (self.carry_own_credential(env)?, route)
            } else {
                let p = self
                    .group_carriage
                    .peer(conversation_id, &device)
                    .ok_or(GroupError("member_evidence_missing"))?;
                (un(&p.credential)?, un(&p.record)?)
            };
            routes.push(DeviceEvidence {
                device,
                credential,
                route,
            });
        }
        let heads = self.carry_heads_for(env, conversation_id, directory, false)?;
        let mut rnd = [0u8; 32];
        env.rng.fill_bytes(&mut rnd);
        Ok(FrameBody::Welcome {
            bots: None,
            invite_id: un16(request_id)?,
            welcome: un(welcome)?,
            state: cg::sign_state(env.signer, &env.device_id, &un(state)?, rnd),
            routes,
            heads,
        })
    }

    /// Open a request against this device's roster and learn the route it names.
    fn carry_readd_open(
        &mut self,
        room: &str,
        signed: &[u8],
        now_s: u64,
    ) -> R<([u8; 16], ReaddRequest)> {
        let dir = self.group_devices.get(room).cloned().unwrap_or_default();
        let (device, req) =
            ReaddRequest::open(signed, |d| dir.get(&hex(d)).and_then(|r| unhex(&r.pk).ok()))?;
        if hex(&req.conversation) != room {
            return err("route_for_another_room");
        }
        let rec = &dir[&hex(&device)];
        let pk = un(&rec.pk)?;
        if !self.group_device_authorized(room, &un(&rec.account)?, &device, &pk) {
            return err("not_authorized");
        }
        // A route that ended or is not newer than the one held changes nothing.
        if let Some(cred) = self
            .group_carriage
            .peer(room, &device)
            .map(|p| p.credential.clone())
            && let Ok(route) = RouteRecord::open(&req.route, &device, &pk, now_s)
        {
            match self
                .group_carriage
                .learn_peer(room, &device, &route, &req.route, &un(&cred)?)
            {
                Ok(()) | Err(GroupError("route_not_newer")) => {}
                Err(e) => return Err(e),
            }
        }
        Ok((device, req))
    }

    /// `readd_request` (kind 12).
    pub(super) fn carry_readd_request_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        room: &str,
        signed: Vec<u8>,
    ) -> R<GroupReply> {
        if !self.groups.contains_key(room) {
            return err("unknown_group");
        }
        let (device, req) = self.carry_readd_open(room, &signed, held.now_s)?;
        if device[..] == *gctx.engine.device_id() {
            return err("not_authorized");
        }
        let mut rep = GroupReply::default();
        self.group_readd_answer(gctx, &device, &signed, &req, &mut rep)?;
        Ok(rep)
    }

    /// `recovery` (kind 13): judged like any other Commit when it is late, merged when it is for this device's head, and
    /// held while its parent, or the Welcome of this device's own request, is still to come.
    pub(super) fn carry_recovery_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        room: &str,
        binding: Vec<u8>,
        commit: Vec<u8>,
        request: Vec<u8>,
    ) -> R<GroupReply> {
        let conv = un(room).map_err(|_| GroupError("welcome_missing"))?;
        let claim = Claim {
            signed_binding: &binding,
            commit: &commit,
            signed_intent: None,
        };
        let device = cg::envelope_signer(&request).ok_or(GroupError("malformed"))?;
        if device[..] == *gctx.engine.device_id() {
            let me = gctx.signer.public();
            let (_, req) = ReaddRequest::open(&request, |_| Some(me.clone()))?;
            if req.conversation[..] != conv[..] {
                return err("route_for_another_room");
            }
            let mut rep = GroupReply::default();
            return if self.group_recovery_of_me(gctx, &conv, &claim, &req, &mut rep)? {
                Ok(rep)
            } else {
                self.carry_hold(held, "commit_parent_missing", vec![], vec![])
            };
        }
        if let Some(rep) = self.carry_judge(gctx, held, &conv, &claim)? {
            return Ok(rep);
        }
        let epoch = self.group_state(&conv)?.mls_epoch_ref;
        let committer = claimed_signer(&binding).ok_or(GroupError("malformed"))?;
        let pk = self
            .group_devices
            .get(room)
            .and_then(|d| d.get(&hex(&committer)))
            .and_then(|r| unhex(&r.pk).ok())
            .ok_or(GroupError("non_roster_sender"))?;
        let vb = verify_binding(&binding, &pk)?;
        if vb.binding.conversation_id != conv {
            return err("route_for_another_room");
        }
        if vb.binding.previous_mls_epoch > epoch {
            return self.carry_hold(held, "commit_parent_missing", vec![], vec![]);
        }
        let (device, req) = self.carry_readd_open(room, &request, held.now_s)?;
        if super::super::converge::readded(&vb.body)? != [device.to_vec()]
            || req.parent_epoch > epoch
        {
            return err("commit_binding_mismatch");
        }
        // Signed and valid, but this device's engine cannot read it: as for any other Commit.
        if committer[..] != *gctx.engine.device_id()
            && gctx
                .engine
                .inspect_commit(&self.group_mls_id(&conv)?, &commit)
                .is_err()
            && self.group_judge_unreadable(&conv, &claim, gctx.now_ms)?
        {
            return self.group_judged(gctx, &conv, true);
        }
        let mut rep = GroupReply::default();
        self.group_recovery_in(gctx, &conv, &binding, &commit, &device, &req, &mut rep)?;
        Ok(rep)
    }

    /// A Welcome that arrived on the group's own route: only the answer to a request of this device can.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn carry_readd_welcome_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        room: &str,
        request_id: [u8; 16],
        welcome: Vec<u8>,
        state: Vec<u8>,
        routes: Vec<DeviceEvidence>,
        heads: Vec<cg::AccountHead>,
    ) -> R<GroupReply> {
        let id = hex(&request_id);
        match self.group_past.get(room) {
            Some(p) if p.asked(&id) => {}
            // The recovery Commit that says what it is for comes first.
            Some(p) if p.asked_before.contains(&id) => {
                return self.carry_hold(held, "commit_parent_missing", vec![], vec![]);
            }
            _ => return err("welcome_without_request"),
        }
        let added = self.carry_take_heads(room, &heads, &routes, &[]);
        let (mut proven, mut refresh, mut unanchored) = (vec![], vec![], vec![]);
        for e in routes {
            match self.carry_trust(room, &e.credential)? {
                Trust::Ok(cred) if cred.device_id != e.device => {
                    return err("route_for_another_device");
                }
                Trust::Ok(cred) => proven.push((e, cred)),
                Trust::Hold {
                    refresh: r,
                    unanchored: u,
                } => {
                    refresh.extend(r);
                    unanchored.extend(u);
                }
            }
        }
        if !refresh.is_empty() || !unanchored.is_empty() {
            for k in &added {
                self.group_carriage.room_heads.remove(k);
            }
            refresh.sort();
            refresh.dedup();
            unanchored.sort();
            unanchored.dedup();
            return self.carry_hold(held, "account_head_missing", refresh, unanchored);
        }
        let (signer, body) = cg::open_state(&state, |d| {
            proven
                .iter()
                .find(|(e, _)| &e.device == d)
                .map(|(_, c)| c.signing_pk.clone())
        })?;
        let directory: Vec<_> = proven
            .iter()
            .map(|(e, c)| (hex(&e.device), hex(&c.account_id), hex(&c.signing_pk)))
            .collect();
        let mut rep = GroupReply::default();
        let joined = self.group_readd_welcome(
            gctx,
            &un(room)?,
            &id,
            &signer,
            &welcome,
            &body,
            &directory,
            &mut rep,
        )?;
        if !joined {
            return Ok(rep);
        }
        for (e, cred) in &proven {
            // One member's ended route must not keep this device out; that member sends its next one by itself.
            if e.device[..] != *gctx.engine.device_id()
                && let Ok(rec) =
                    RouteRecord::open(&e.route, &e.device, &cred.signing_pk, held.now_s)
            {
                match self
                    .group_carriage
                    .learn_peer(room, &e.device, &rec, &e.route, &e.credential)
                {
                    Ok(()) | Err(GroupError("route_not_newer")) => {}
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(rep)
    }
}

fn un32(x: &str) -> R<[u8; 32]> {
    un(x)?.try_into().map_err(|_| GroupError("malformed"))
}
