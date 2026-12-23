// SPDX-License-Identifier: MPL-2.0
//! Group links (ADR-0373): the request a person's device makes, the same request at the device of an admin who answers
//! the link, and the `link_share` frame (kind 15) between admins' devices.

use super::member_invite::check_consent;
use super::*;
use crate::crypto::delivery::KeyMaterial;
use crate::groups::Principal;
use crate::groups::flow::{GroupInviteRec, GroupLinkRec, LinkAsk, LinkJoin, LinkServer};
use crate::groups::link::{self, LinkRequest, LinkShare, Server};
use crate::groups::member_invite::key_package_hash;

const CAP_ADMIT: &str = "room.manage_admission";

/// What came of looking at one request to join.
pub(in crate::groups) enum LinkAskDone {
    /// Kept or acted on, with the invitation's id.
    Taken(GroupReply),
    /// These contacts' devices are asked for a proof first.
    Wait(Vec<String>),
}

impl AppState {
    /// The request of the person who opened a link, with where and with which key its answer may come: the route their
    /// device releases for this group.
    pub(crate) fn carry_link_request<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        inv: &GroupInviteRec,
    ) -> R<(LinkRequest, RelayEntry, KeyMaterial)> {
        let l = inv.link.as_ref().ok_or(GroupError("record_corrupt"))?;
        let own = (inv.releases.iter())
            .find(|r| r.device == hex(&env.device_id))
            .ok_or(GroupError("no_own_release"))?;
        let route = self.carry_route_for(env, &invite_room(&inv.id))?;
        let rec = RouteRecord::open(&route, &env.device_id, &env.signer.public(), env.now_s)?;
        let me = [(hex(&env.device_id), hex(&env.account_id), String::new())];
        let head = (self.carry_heads_for(env, "", &me, false)?.pop())
            .ok_or(GroupError("no_controller_head"))?;
        let request = LinkRequest {
            join_ref: un(&l.join_ref)?,
            invite_id: un16(&inv.id)?,
            consent: un(inv.consent.as_deref().ok_or(GroupError("record_corrupt"))?)?,
            releases: vec![Release {
                device: env.device_id,
                key_package: un(&own.key_package)?,
                credential: self.carry_own_credential(env)?,
                route,
            }],
            head,
        };
        let entry = (rec.relays.into_iter().next()).ok_or(GroupError("malformed"))?;
        Ok((request, entry, rec.delivery))
    }

    /// Someone asks to join through a link this device answers. Nothing in the request is believed: the account proof
    /// must verify, every released credential and route must belong to it, and the consent must be signed by one of
    /// those devices, for this link and these KeyPackages. The caller discards everything on an error.
    pub(in crate::groups) fn carry_link_request_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        ask: &LinkAsk,
    ) -> R<LinkAskDone> {
        let req = LinkRequest::decode(&un(&ask.request)?)?;
        let rec = (self.group_links.get(&ask.join_ref).cloned())
            .filter(|l| hex(&req.join_ref) == l.join_ref)
            .ok_or(GroupError("link_unknown"))?;
        let seed = rec.seed()?.ok_or(GroupError("link_unknown"))?;
        let digest = crate::intro::key_digest(&link::signer(&seed, &req.join_ref)?.public());
        let room = rec.conversation_id.clone();
        let conv = un(&room)?;
        let who = Principal::account(req.head.account.to_vec());
        let account = hex(&who.id);
        self.group_link_may_ask(gctx, &conv, &rec.join_ref, &who)?;
        let now_s = gctx.now_ms / 1000;
        let missing = self.carry_proofs_missing(&room, gctx.engine.device_id())?;
        if !missing.is_empty() {
            return Ok(LinkAskDone::Wait(missing));
        }
        let key = cg::room_head_key(&room, &account);
        match self.carry_room_head(&room, &req.head) {
            RoomHeadVerdict::Initial(rh) | RoomHeadVerdict::Advance(rh) => {
                self.group_carriage.room_heads.insert(key, rh);
            }
            RoomHeadVerdict::Conflict => return err("account_conflict"),
            RoomHeadVerdict::Ignore => {}
        }
        let (mut out, mut routes) = (vec![], vec![]);
        for r in &req.releases {
            let cred = match self.carry_trust(&room, &r.credential)? {
                Trust::Ok(c) => c,
                Trust::Hold { refresh, .. } if !refresh.is_empty() => {
                    return Ok(LinkAskDone::Wait(refresh));
                }
                Trust::Hold { .. } => return err("credential_not_committed"),
            };
            if cred.account_id != req.head.account {
                return err("credential_not_committed");
            }
            if cred.device_id != r.device {
                return err("route_for_another_device");
            }
            let rec = RouteRecord::open(&r.route, &r.device, &cred.signing_pk, now_s)?;
            out.push(DeviceRelease {
                device: hex(&r.device),
                key_package: hex(&r.key_package),
                pk: hex(&cred.signing_pk),
            });
            routes.push((r, rec));
        }
        let wanted = link::target(&req.join_ref, &digest);
        check_consent(&req.consent, &wanted, &account, &out)?;
        let mut rep = GroupReply::default();
        let id = hex(&req.invite_id);
        self.group_link_request_in(
            gctx,
            &conv,
            &rec,
            ask,
            &id,
            &who,
            &req.consent,
            out,
            &mut rep,
        )?;
        for (r, route) in routes {
            self.group_carriage.learn_peer(
                &invite_room(&id),
                &r.device,
                &route,
                &r.route,
                &r.credential,
            )?;
        }
        Ok(LinkAskDone::Taken(rep))
    }

    /// Whether a Welcome answers a request through the link `l`: its state still holds that link, and lets `signer` (an
    /// account, hex) admit people.
    pub(super) fn carry_welcome_by_link(l: &LinkJoin, state: &[u8], signer: &str) -> bool {
        let Ok(who) = un(signer).map(Principal::account) else {
            return false;
        };
        GroupState::decode(state).is_ok_and(|g| {
            g.invites.iter().any(|i| hex(&i.join_ref) == l.join_ref)
                && g.member(&who).is_some()
                && g.capabilities_of(&who).contains(CAP_ADMIT)
        })
    }

    /// `link_share` (kind 15). Without a key, a device of an admin asks to help answer a link this device made; with it,
    /// the device that made the link answers. Both are signed by a device of the group's roster for its own account.
    pub(super) fn carry_link_share_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        signed: &[u8],
    ) -> R<GroupReply> {
        let room = held.room;
        let dir = self.group_devices.get(room).cloned().unwrap_or_default();
        let (device, share) =
            LinkShare::open(signed, |d| dir.get(&hex(d)).and_then(|r| unhex(&r.pk).ok()))?;
        let by = &dir[&hex(&device)];
        let account = un(&by.account)?;
        if !self.group_device_authorized(room, &account, &device, &un(&by.pk)?) {
            return err("not_authorized");
        }
        if hex(&share.conversation_id) != room || share.to[..] != *gctx.engine.device_id() {
            return err("route_for_another_room");
        }
        let servers: Vec<LinkServer> = share.servers.iter().map(LinkServer::of).collect();
        let mut rep = GroupReply::default();
        let join_ref = hex(&share.join_ref);
        match share.key {
            None => {
                let [asks] = &servers[..] else {
                    return err("malformed");
                };
                if asks.account != by.account || asks.device != hex(&device) {
                    return err("not_authorized");
                }
                self.group_link_helper_in(gctx, room, &join_ref, asks.clone(), &mut rep)?;
            }
            Some((seed, name)) => {
                let from = LinkServer {
                    account: by.account.clone(),
                    device: hex(&device),
                    service: String::new(),
                };
                self.group_link_key_in(gctx, room, &join_ref, &from, servers, &seed, &name)?;
            }
        }
        Ok(rep)
    }

    /// The signed `link_share` for the device `to`.
    pub(in crate::groups) fn carry_link_share(
        &self,
        gctx: &mut GroupCtx<'_>,
        rec: &GroupLinkRec,
        to: &str,
        servers: &[LinkServer],
        with_key: bool,
    ) -> R<GroupWire> {
        let key = match rec.seed()? {
            Some(seed) if with_key => Some((seed, rec.name.clone())),
            _ => None,
        };
        let share = LinkShare {
            conversation_id: (un(&rec.conversation_id)?.try_into())
                .map_err(|_| GroupError("record_corrupt"))?,
            join_ref: un(&rec.join_ref)?,
            to: un16(to)?,
            servers: servers.iter().map(LinkServer::wire).collect::<R<_>>()?,
            key,
        };
        let device: [u8; 16] =
            (gctx.engine.device_id().try_into()).map_err(|_| GroupError("record_corrupt"))?;
        let mut rnd = [0u8; 32];
        gctx.rng.fill_bytes(&mut rnd);
        Ok(GroupWire::LinkShare {
            conversation_id: rec.conversation_id.clone(),
            join_ref: rec.join_ref.clone(),
            share: hex(&share.sign(gctx.signer, &device, rnd)?).into(),
        })
    }
}

impl LinkServer {
    fn of(s: &Server) -> Self {
        LinkServer {
            account: hex(&s.account),
            device: hex(&s.device),
            service: s.service.clone(),
        }
    }

    fn wire(&self) -> R<Server> {
        Ok(Server {
            account: un(&self.account)?
                .try_into()
                .map_err(|_| GroupError("record_corrupt"))?,
            device: un16(&self.device)?,
            service: self.service.clone(),
        })
    }
}

/// Every KeyPackage a set of releases names, as a consent covers them.
pub(in crate::groups) fn release_hashes(releases: &[DeviceRelease]) -> R<BTreeSet<[u8; 32]>> {
    (releases.iter())
        .map(|r| Ok(key_package_hash(&un(&r.key_package)?)))
        .collect()
}
