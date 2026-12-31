// SPDX-License-Identifier: MPL-2.0
//! Group carriage, Package 2a: the glue between [`super::carriage`] (wire objects, routes, seals) and the group flow
//! ([`super::flow`]). Every function here either returns a verdict that leaves `AppState` exactly as it was (a drop),
//! or applies the whole step.
//!
//! Wired: the relationship lane (Invite, Accept, Decline as kinds 15 to 17), and every device-lane frame except the
//! admit request: Welcome, application, Commit and LeaveRequest (signed `GroupControlIntent`, type 29), and route
//! updates, in and out. Package 2b added the Core-owned outbox and the G10 acceptance rule (`group_settle`), the
//! pending Welcome and Commit queue and messaging-only Accepts (ADR-0212). `admit_request` remains unwired.

use super::carriage::{
    self as cg, DeviceEvidence, FrameBody, LaneBody, LaneIn, MyRoute, Release, RouteRecord, Sealed,
};
use super::converge::Claim;
use super::flow::{
    DeviceRelease, GroupCtx, GroupEvent, GroupReply, GroupWire, InviteDir, InviteState, Outbound,
    Sender, Target,
};
use super::{GroupError, GroupState, Intent, Principal, R, err};
use crate::control;
use crate::crypto::binding::{Acs, Credential};
use crate::crypto::delivery;
use crate::crypto::rng::{CryptoRng, RngCore};
use crate::crypto::sig::DeviceSigner;
use crate::crypto::{hex, unhex};
use crate::route::{DepositRevocation, QueueRetirement, RelayEntry, RoomRouteOffer};
use crate::state::{AppState, RelState};
use std::collections::BTreeSet;

mod link;
mod member_invite;
mod own_device;
mod readd;
pub(super) use link::{LinkAskDone, release_hashes};

/// What a carriage step needs from the device and the host besides `AppState`.
pub struct CarryEnv<'a, Rg: RngCore + CryptoRng> {
    pub signer: &'a DeviceSigner,
    pub device_id: [u8; 16],
    pub account_id: [u8; 32],
    pub rng: &'a mut Rg,
    /// Single-use route offers: each is a deposit capability the host's provider adapter minted with
    /// `POST /v1/relay/deposit-capabilities` on this device's own queue (ADR-0189 1.3).
    pub offers: &'a mut Vec<RoomRouteOffer>,
    pub now_s: u64,
}

fn un(x: &str) -> R<Vec<u8>> {
    unhex(x).map_err(|_| GroupError("record_corrupt"))
}
fn un16(x: &str) -> R<[u8; 16]> {
    un(x)?.try_into().map_err(|_| GroupError("record_corrupt"))
}
pub(super) fn invite_room(invite_id: &str) -> String {
    format!("invite:{invite_id}")
}

impl AppState {
    // ------------------------------------------------------------------------------------------ routes

    fn carry_take_offer<Rg: RngCore + CryptoRng>(
        env: &mut CarryEnv<'_, Rg>,
        min_expiry: u64,
    ) -> R<([u8; 16], RelayEntry, String, u64)> {
        let at = env
            .offers
            .iter()
            .enumerate()
            // An offer kept since long ago would give a route that ends soon after it is minted (and is due for
            // renewal at once, ADR-0346): take only one that outlives half a route's life.
            .filter(|(_, o)| {
                o.expires_at
                    > env
                        .now_s
                        .saturating_add(cg::ROUTE_TTL_S / 2)
                        .max(min_expiry)
            })
            .min_by_key(|(i, o)| (o.route.priority, core::cmp::Reverse(o.expires_at), *i))
            .map(|(i, _)| i)
            .ok_or(GroupError("no_route_offer"))?;
        let offer = env.offers.remove(at);
        let o = offer.route;
        let mailbox =
            <[u8; 16]>::try_from(o.mailbox.as_slice()).map_err(|_| GroupError("no_route_offer"))?;
        let expiry = (env.now_s + cg::ROUTE_TTL_S).max(min_expiry.saturating_add(1));
        let mut e = RelayEntry::new(&o.relay_uri, &o.capability, expiry.min(offer.expires_at))
            .ok_or(GroupError("no_route_offer"))?;
        e.priority = o.priority;
        Ok((mailbox, e, hex(&offer.id), offer.expires_at))
    }

    /// Mint this device's route for `room`: a fresh delivery key bound to a fresh deposit capability from the host's
    /// offers, signed by this device (role `device`). Older routes of the room stay until retired. Returns the signed
    /// `GroupRouteRecord` to release.
    pub fn carry_route_mint<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        room: &str,
    ) -> R<Vec<u8>> {
        self.group_carriage.prune_retired(env.now_s);
        let routes = self.group_carriage.mine.get(room);
        if !self.group_carriage.can_mint_queue()
            || routes.is_some_and(|r| r.len() >= cg::MAX_MINE_PER_ROOM)
        {
            return err("route_slots_full");
        }
        let min_expiry = routes.and_then(|v| v.last()).map_or(0, |r| r.expires_at);
        let (mailbox, entry, grant_id, grant_expires_at) = Self::carry_take_offer(env, min_expiry)?;
        let (seed, km) = delivery::new_key(entry.binding(), entry.expires_at, env.rng);
        let seed = zeroize::Zeroizing::new(seed);
        let rec = RouteRecord {
            device_id: env.device_id,
            delivery: km.clone(),
            relays: vec![entry.clone()],
        };
        let mut rnd = [0u8; 32];
        env.rng.fill_bytes(&mut rnd);
        let signed = rec.sign(env.signer, rnd)?;
        self.group_carriage.add_mine(
            room,
            MyRoute {
                key_id: hex(&km.key_id),
                seed: hex(&*seed).into(),
                mailbox: hex(&mailbox),
                entries: vec![entry],
                record: hex(&signed),
                expires_at: km.expires_at,
                minted_at: env.now_s,
                retired_at: None,
                grant_id: Some(grant_id),
                grant_expires_at,
            },
        );
        Ok(signed)
    }

    /// The route to release for `room`: the newest one not retired, or a freshly minted one.
    fn carry_route_for<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        room: &str,
    ) -> R<Vec<u8>> {
        let cur = self
            .group_carriage
            .mine
            .get(room)
            .and_then(|v| {
                v.iter()
                    .rev()
                    .find(|r| r.retired_at.is_none() && r.expires_at > env.now_s)
            })
            .map(|r| r.record.clone());
        match cur {
            Some(r) => un(&r),
            None => self.carry_route_mint(env, room),
        }
    }

    /// Replace every route of `room` after a removal (ADR-0189 1.3): mint a fresh one, retire the older ones (they keep
    /// receiving for [`cg::ROUTE_OVERLAP_S`]) and return the fresh signed record to send as a `route_update` to the new
    /// roster. [`Self::carry_routes_expire`] later returns the capabilities to revoke.
    pub fn carry_route_replace<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        room: &str,
    ) -> R<Vec<u8>> {
        let fresh = self.carry_route_mint(env, room)?;
        self.group_carriage.retire_older(room, env.now_s);
        Ok(fresh)
    }

    /// Return durable revocation debt for routes whose overlap has ended.
    pub fn carry_routes_expire(&mut self, now_s: u64) -> Vec<DepositRevocation> {
        self.group_carriage.expire_retired(now_s)
    }

    /// Dedicated queues now due for retirement at their Home (ADR-0229 section 3), each with its durable request id.
    pub fn carry_queue_retires<Rg: RngCore>(
        &mut self,
        now_s: u64,
        rng: &mut Rg,
    ) -> Vec<QueueRetirement> {
        self.group_carriage.due_queue_retires(now_s, rng)
    }

    /// Mark that a removal happened in `conv`: this device owes a fresh route (set by the Core group steps).
    pub fn carry_note_removal(&mut self, conv: &[u8]) {
        let k = hex(conv);
        if !self.group_carriage.replace_owed.contains(&k) {
            self.group_carriage.replace_owed.push(k);
        }
    }

    // ------------------------------------------------------------------------------------------ evidence

    fn carry_own_credential_body(&self, device_id: &[u8; 16]) -> R<Vec<u8>> {
        self.acs_credentials
            .iter()
            .filter_map(|h| unhex(h).ok())
            .find(|b| Credential::from_body(b).is_ok_and(|c| &c.device_id == device_id))
            .ok_or(GroupError("no_own_credential"))
    }

    fn carry_own_credential<Rg: RngCore + CryptoRng>(
        &self,
        env: &mut CarryEnv<'_, Rg>,
    ) -> R<Vec<u8>> {
        let body = self.carry_own_credential_body(&env.device_id)?;
        let mut rnd = [0u8; 32];
        env.rng.fill_bytes(&mut rnd);
        Ok(cg::sign_device_credential(
            env.signer,
            &env.device_id,
            &body,
            rnd,
        ))
    }

    /// A credential is trusted when its body is one the validated head of `account` commits to: for the person on a
    /// relationship, the credentials held for that relationship; for ourselves, our own. A self-signature proves
    /// nothing and is not consulted. Returns the credential.
    fn carry_trusted_credential(&self, signed: &[u8], rel: Option<&str>) -> R<Credential> {
        let body = cg::envelope_body(signed)?;
        let cred = Credential::from_body(&body).map_err(|_| GroupError("malformed"))?;
        let hb = hex(&body);
        let mine = self.acs_credentials.contains(&hb)
            && self
                .carry_own_tip()
                .is_ok_and(|t| super::endpoint::active_in(&t, &cred));
        let theirs = rel
            .and_then(|r| self.relationships.get(r))
            .is_some_and(|r| {
                r.peer_credentials.contains(&hb)
                    && hex(&cred.account_id) == r.peer_account_id
                    && Self::rel_active(r, &cred)
            });
        if mine || theirs {
            Ok(cred)
        } else {
            err("credential_not_committed")
        }
    }

    /// Whether the head pinned on `r` lists `cred` as an active device credential (not revoked, not
    /// quarantined, committed by hash).
    fn rel_active(r: &crate::state::Relationship, cred: &Credential) -> bool {
        unhex(&r.peer_acs_body)
            .ok()
            .and_then(|b| Acs::from_body(&b).ok())
            .is_some_and(|a| super::endpoint::active_in(&a, cred))
    }

    /// The tip of this account's own validated chain.
    pub(super) fn carry_own_tip(&self) -> R<Acs> {
        self.acs_chain
            .last()
            .and_then(|h| unhex(h).ok())
            .and_then(|b| crate::crypto::cbor::decode(&b).ok())
            .and_then(|v| Acs::from_body(v.get(1).ok()?.b().ok()?).ok())
            .ok_or(GroupError("no_own_head"))
    }

    /// Check a `signed-AccountControlHead` against this account's own validated chain tip: role `controller`, signed by
    /// a control device of the tip whose credential the tip commits to, naming this account, the tip's generation and
    /// hash. Nothing else is accepted, so a stale or foreign head is never cached or presented.
    fn carry_own_head_ok(&self, head: &[u8]) -> bool {
        let Ok(tip) = self.carry_own_tip() else {
            return false;
        };
        Self::carry_head_matches(
            &tip,
            self.acs_credentials.iter().filter_map(|h| unhex(h).ok()),
            head,
        )
    }

    /// Verify a controller head against an ACS already verified by the caller.
    pub(crate) fn carry_head_matches(
        tip: &Acs,
        creds: impl IntoIterator<Item = impl AsRef<[u8]>>,
        head: &[u8],
    ) -> bool {
        let creds: Vec<Credential> = creds
            .into_iter()
            .filter_map(|c| Credential::from_body(c.as_ref()).ok())
            .collect();
        let Ok((account, generation, state_hash)) = cg::open_account_head(head, |d| {
            if !tip.control.contains(d) {
                return None;
            }
            creds
                .iter()
                .find(|c| &c.device_id == d && super::endpoint::active_in(tip, c))
                .map(|c| c.signing_pk.clone())
        }) else {
            return false;
        };
        account == tip.account_id && generation == tip.generation && state_hash == tip.hash()
    }

    /// A control device signs the head of its chain tip (role `controller`) to hand to the account's messaging devices
    /// with the enrollment notice. `None` for a device that is not in the tip's active control set.
    pub fn carry_sign_head_for_peers<Rg: RngCore + CryptoRng>(
        &self,
        signer: &DeviceSigner,
        device_id: &[u8; 16],
        tip: &Acs,
        rng: &mut Rg,
    ) -> Option<Vec<u8>> {
        if !tip.control.contains(device_id) || tip.quarantined.contains(device_id) {
            return None;
        }
        let mut rnd = [0u8; 32];
        rng.fill_bytes(&mut rnd);
        Some(cg::sign_account_head(
            signer,
            device_id,
            &tip.account_id,
            tip.generation,
            &tip.hash(),
            rnd,
        ))
    }

    /// A messaging device keeps the newest head a control device gave it (D36). Only a head that passes
    /// [`Self::carry_own_head_ok`] against the current own tip is kept; anything else is ignored.
    pub fn carry_head_adopt(&mut self, head: &[u8]) -> bool {
        if !self.carry_own_head_ok(head) {
            return false;
        }
        self.group_carriage.head_cache = Some(hex(head));
        true
    }

    pub(crate) fn carry_cached_own_head(&self) -> Option<Vec<u8>> {
        let head = unhex(self.group_carriage.head_cache.as_deref()?).ok()?;
        self.carry_own_head_ok(&head).then_some(head)
    }

    /// This account's current head as a `signed-AccountControlHead`. A control device signs one (role `controller`). A
    /// messaging-only device has no controller key: it presents the head a control device gave it, but only while that
    /// head is still the tip of its own chain, and otherwise fails closed (`no_controller_head`; it joins once the next
    /// enrollment notice or chain advance brings a fresh head). No new authority: the signer is always a control
    /// device of the account (object type 2 allows only the role `controller`).
    fn carry_own_head<Rg: RngCore + CryptoRng>(&self, env: &mut CarryEnv<'_, Rg>) -> R<Vec<u8>> {
        let state = self.carry_own_tip()?;
        self.carry_sign_head_for_peers(env.signer, &env.device_id, &state, env.rng)
            .or_else(|| self.carry_cached_own_head())
            .ok_or(GroupError("no_controller_head"))
    }

    // ------------------------------------------------------------------------------------------ lane: out

    /// The typed lane body for an Invite, Accept or Decline the flow produced for the relationship lane. An Accept
    /// releases this device only (releases of the person's other devices need own-device sync: Package 3). The invite
    /// no longer carries a ConversationID (ADR-0189 1.1).
    pub fn carry_lane_body<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        wire: &GroupWire,
    ) -> R<LaneBody> {
        match wire {
            GroupWire::Invite {
                invite_id,
                name,
                profile,
                offer,
                ..
            } => Ok(LaneBody::Invite {
                invite_id: un16(invite_id)?,
                room_name: name.clone(),
                member_count: None,
                group_profile: (*profile != super::migration::CLASSICAL_GROUP_PROFILE)
                    .then_some(*profile),
                offer: offer.as_deref().map(un).transpose()?,
            }),
            GroupWire::RejoinRequest {
                account,
                room_hint,
                device,
                head,
            } => {
                if account != &hex(&env.account_id)
                    || device != &hex(&env.device_id)
                    || self
                        .rejoin_own_head(&env.account_id, &env.device_id)
                        .as_deref()
                        != Some(head)
                {
                    return err("stale_rejoin");
                }
                Ok(LaneBody::RejoinRequest {
                    account: env.account_id,
                    room_hint: room_hint.clone(),
                })
            }
            GroupWire::Decline { invite_id } => Ok(LaneBody::Decline {
                invite_id: un16(invite_id)?,
            }),
            GroupWire::RouteRefresh {
                conversation_id,
                record,
            } => Ok(LaneBody::RouteRefresh {
                room: un(conversation_id)?
                    .try_into()
                    .map_err(|_| GroupError("malformed"))?,
                route: un(record)?,
            }),
            GroupWire::History {
                conversation_id,
                reference,
            } => Ok(LaneBody::History {
                room: un(conversation_id)?
                    .try_into()
                    .map_err(|_| GroupError("malformed"))?,
                reference: un(reference)?,
            }),
            GroupWire::Accept {
                invite_id,
                releases,
                consent,
            } => {
                let me = hex(&env.device_id);
                let own = releases
                    .iter()
                    .find(|r| r.device == me)
                    .ok_or(GroupError("no_own_release"))?;
                let route = self.carry_route_for(env, &invite_room(invite_id))?;
                let head = self.carry_own_head(env)?;
                let release = Release {
                    device: env.device_id,
                    key_package: un(&own.key_package)?,
                    credential: self.carry_own_credential(env)?,
                    route,
                };
                Ok(LaneBody::Accept {
                    invite_id: un16(invite_id)?,
                    releases: vec![release],
                    head,
                    consent: consent.as_deref().map(un).transpose()?,
                })
            }
            _ => err("wrong_channel"),
        }
    }

    // ------------------------------------------------------------------------------------------ lane: in

    /// A lane event that already passed the 1:1 authority checks (right conversation, authored by the pinned peer
    /// device). Verify it and queue what the flow should see. `Ok(())` always leaves a coherent state; a drop is an
    /// `Err` and changed nothing. Accept: the invite must be ours, outgoing and still offered on this relationship (an
    /// Accept for an unknown `invite_id` is dropped); every release's credential must be committed by the validated
    /// head, its route record must verify under that credential's key with role `device`, name the same device and be
    /// fresh (stale, wrong-device and wrong-role routes are dropped).
    pub fn carry_lane_in(
        &mut self,
        rel: &str,
        event_id: &[u8; 16],
        sender: &[u8; 16],
        body: LaneBody,
        now_s: u64,
    ) -> R<()> {
        let eid = hex(event_id);
        if self
            .group_carriage
            .lane_in
            .iter()
            .any(|x| x.event_id == eid)
        {
            return Ok(());
        }
        if let LaneBody::RouteRefresh { room, route } = body {
            return self.carry_route_refresh_in(rel, sender, &hex(&room), route, now_s);
        }
        cg::lane_has_room(&self.group_carriage.lane_in, rel)?;
        let wire = match &body {
            LaneBody::Invite {
                invite_id,
                room_name,
                group_profile,
                offer,
                ..
            } => GroupWire::Invite {
                invite_id: hex(invite_id),
                conversation_id: String::new(),
                name: room_name.clone(),
                profile: group_profile.unwrap_or(super::migration::CLASSICAL_GROUP_PROFILE),
                offer: (offer.as_deref()).and_then(|o| self.carry_offer_in(rel, invite_id, o)),
            },
            LaneBody::RejoinRequest { account, room_hint } => {
                let head = self.rejoin_peer_head(rel, account, sender)?;
                GroupWire::RejoinRequest {
                    account: hex(account),
                    room_hint: room_hint.clone(),
                    device: hex(sender),
                    head: hex(&head.hash()),
                }
            }
            LaneBody::Decline { invite_id } => GroupWire::Decline {
                invite_id: hex(invite_id),
            },
            LaneBody::RouteRefresh { .. } => return err("wrong_channel"),
            LaneBody::History { room, reference } => GroupWire::History {
                conversation_id: hex(room),
                reference: hex(reference).into(),
            },
            LaneBody::Accept {
                invite_id,
                releases,
                head,
                consent,
            } => {
                let id = hex(invite_id);
                let ok = self.group_invites.get(&id).is_some_and(|i| {
                    i.dir == InviteDir::Outgoing
                        && i.state == InviteState::Offered
                        && i.relationship_id == rel
                });
                if !ok {
                    return err("accept_unknown_invite");
                }
                self.carry_check_peer_head(rel, head)?;
                let account = self.relationships[rel].peer_account_id.clone();
                let mut out = vec![];
                let mut learned = vec![];
                for r in releases {
                    let cred = self.carry_trusted_credential(&r.credential, Some(rel))?;
                    if hex(&cred.account_id) != account {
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
                    learned.push((r, rec));
                }
                let room = invite_room(&id);
                for (r, rec) in learned {
                    self.group_carriage.learn_peer(
                        &room,
                        &r.device,
                        &rec,
                        &r.route,
                        &r.credential,
                    )?;
                }
                let offer = self.group_invites[&id].offer.as_deref();
                let consent = (consent.as_deref())
                    .and_then(|x| Self::carry_consent_in(offer, x, &account, &out));
                self.group_carriage.peer_heads.insert(account, hex(head));
                GroupWire::Accept {
                    invite_id: id,
                    releases: out,
                    consent,
                }
            }
        };
        self.group_carriage.lane_in.push(LaneIn {
            relationship_id: rel.to_string(),
            event_id: eid,
            wire,
            received_s: now_s,
        });
        Ok(())
    }

    /// Kind 21 (ADR-0351): a contact's device sent its own fresh route for a Room we share over the 1:1 lane, because it
    /// knew no live route of any member. The record must be signed by the lane's authenticated author device, which
    /// must be in this Room's roster under the contact's account; it is then treated exactly as that device's own
    /// `route_update` frame (ADR-0346): learned if newer, answered with this device's current route, and passed on to
    /// the rest of the roster. What that queues goes into the outbox in the same step. Anything else is a drop.
    fn carry_route_refresh_in(
        &mut self,
        rel: &str,
        sender: &[u8; 16],
        room: &str,
        route: Vec<u8>,
        now_s: u64,
    ) -> R<()> {
        if cg::envelope_signer(&route) != Some(*sender) {
            return err("route_for_another_device");
        }
        let peer = &self
            .relationships
            .get(rel)
            .ok_or(GroupError("unknown_relationship"))?
            .peer_account_id;
        let in_roster = self
            .group_devices
            .get(room)
            .and_then(|d| d.get(&hex(sender)))
            .is_some_and(|d| &d.account == peer);
        if !in_roster {
            return err("non_roster_sender");
        }
        let reply = self.carry_route_update_in(now_s, room, vec![route])?;
        self.carry_outbox_add(&reply, now_s)
    }

    /// The head an Accept carries must be signed (role `controller`) by a control device of the peer's account, name
    /// that account, and match the relationship pin. A newer claim can wait for K7 refresh, but cannot advance the pin.
    pub(crate) fn carry_check_peer_head(&self, rel: &str, head: &[u8]) -> R<()> {
        let r = self
            .relationships
            .get(rel)
            .ok_or(GroupError("unknown_relationship"))?;
        let pinned = unhex(&r.peer_acs_body)
            .ok()
            .and_then(|b| Acs::from_body(&b).ok())
            .ok_or(GroupError("no_peer_head"))?;
        let (account, generation, state_hash) = cg::account_head_ref(&cg::envelope_body(head)?)?;
        if account != pinned.account_id || hex(&account) != r.peer_account_id {
            return err("head_mismatch");
        }
        if generation > pinned.generation {
            return err("peer_head_stale");
        }
        if generation != pinned.generation || state_hash != pinned.hash() {
            return err("head_mismatch");
        }
        let creds: Vec<Credential> = r
            .peer_credentials
            .iter()
            .filter_map(|h| unhex(h).ok())
            .filter_map(|b| Credential::from_body(&b).ok())
            .collect();
        cg::open_account_head(head, |d| {
            if !pinned.control.contains(d) {
                return None;
            }
            creds
                .iter()
                .find(|c| &c.device_id == d && super::endpoint::active_in(&pinned, c))
                .map(|c| c.signing_pk.clone())
        })?;
        Ok(())
    }

    /// The held Invites, oldest first, as a person may be told of them without the group engine: who sent each (the
    /// relationship, which the client names as it names the chat), the Room name, and when it arrived. Nothing here is
    /// secret and nothing has touched group state. An Invite held twice (same relationship and `invite_id`) is listed once.
    pub fn carry_held_invitations(&self) -> Vec<cg::HeldInvitation> {
        let mut out: Vec<cg::HeldInvitation> = vec![];
        for x in &self.group_carriage.lane_in {
            let GroupWire::Invite {
                invite_id, name, ..
            } = &x.wire
            else {
                continue;
            };
            if out
                .iter()
                .any(|h| h.relationship_id == x.relationship_id && &h.invite_id == invite_id)
            {
                continue;
            }
            out.push(cg::HeldInvitation {
                relationship_id: x.relationship_id.clone(),
                invite_id: invite_id.clone(),
                group_name: name.clone(),
                received_s: x.received_s,
            });
        }
        out
    }

    /// Take what the lane has queued, oldest first. The host feeds each to `group_receive` as
    /// `Sender::Relationship(relationship_id)`.
    pub fn carry_lane_take(&mut self) -> Vec<LaneIn> {
        std::mem::take(&mut self.group_carriage.lane_in)
    }

    // ------------------------------------------------------------------------------------------ frames: out

    /// Seal a flow `Outbound` that travels on the device lane: Welcome (to the released devices of the invitee), App,
    /// Commit and LeaveRequest (each to one member device). A destination with no fresh route is
    /// `route_stale`/`route_missing`: the caller queues and refreshes, never falls back. `admit_request` is not wired
    /// (see the report, question Q5).
    pub fn carry_frame_out<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        out: &Outbound,
    ) -> R<Vec<Sealed>> {
        match &*out.wire {
            GroupWire::Welcome {
                invite_id,
                welcome,
                state,
                directory,
                ..
            } => self.carry_welcome_out(env, invite_id, welcome, state, directory),
            GroupWire::ScopeWelcome {
                conversation_id, ..
            } => {
                let Target::Device { device, .. } = &out.to else {
                    return err("frame_kind_not_wired");
                };
                let body = self.carry_scope_welcome_body(env, &out.wire)?;
                let frame = cg::encode_frame(&body).map_err(large)?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            // these two may mint this device's route for the Room
            GroupWire::ReaddRequest {
                conversation_id, ..
            } => {
                let Target::Device { device, .. } = &out.to else {
                    return err("frame_kind_not_wired");
                };
                let frame = cg::encode_frame(&self.carry_readd_request_out(env, &out.wire)?)?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            GroupWire::ReaddWelcome {
                conversation_id, ..
            } => {
                let Target::Device { device, .. } = &out.to else {
                    return err("frame_kind_not_wired");
                };
                let body = self.carry_readd_welcome_body(env, &out.wire)?;
                let frame = cg::encode_frame(&body).map_err(large)?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            _ => self.carry_device_frame_out(env, out),
        }
    }

    /// Whether sealing `wire` for one device changes nothing in the profile, so [`Self::carry_device_frame_out`] does it.
    pub(crate) fn carry_frame_changes_nothing(wire: &GroupWire) -> bool {
        !matches!(
            wire,
            GroupWire::Welcome { .. }
                | GroupWire::ScopeWelcome { .. }
                | GroupWire::ReaddRequest { .. }
                | GroupWire::ReaddWelcome { .. }
        )
    }

    /// [`Self::carry_frame_out`] for the frames that change nothing in the profile (one device's copy of anything but a
    /// Welcome or a re-adding frame), so Core seals them without a transaction (ADR-0369 "Size").
    /// The frame `wire` becomes, the same for a direct send and for the group's queue (ADR-0420). Only the kinds that
    /// every member gets alike have one here.
    pub(crate) fn carry_inner_frame<Rg: RngCore + CryptoRng>(
        &self,
        env: &mut CarryEnv<'_, Rg>,
        wire: &GroupWire,
    ) -> R<Vec<u8>> {
        match wire {
            GroupWire::App { ciphertext, .. } => cg::encode_frame(&FrameBody::App(un(ciphertext)?)),
            GroupWire::Commit { .. } => {
                let mut body = self.carry_commit_body(env, wire)?;
                // A Commit whose heads would not fit one frame goes without them: the receiver then holds it for the
                // missing head (fail closed), exactly as before D93, and nothing is dropped silently on the wire.
                match cg::encode_frame(&body) {
                    Ok(f) => Ok(f),
                    Err(GroupError("room_too_large")) => {
                        if let FrameBody::Commit { heads, .. } = &mut body {
                            heads.clear();
                        }
                        // Still too large: it goes through a BlobStore (ADR-0317, `Core::group_large_prepare`).
                        cg::encode_frame(&body).map_err(large)
                    }
                    Err(e) => Err(e),
                }
            }
            // ADR-0330: the in-place move as a `migration` frame (kind 7); too large for one bucket, it goes through a
            // BlobStore like a Commit (ADR-0322, `Core::group_large_prepare`).
            GroupWire::Migration { .. } => cg::encode_frame(&migration_body(wire)?).map_err(large),
            // ADR-0331: an own-leaf refresh (kind 11) always fits one frame; it never goes large.
            GroupWire::KeyUpdate {
                signed_binding,
                commit,
                ..
            } => cg::encode_frame(&FrameBody::KeyUpdate {
                binding: un(signed_binding)?,
                commit: un(commit)?,
            }),
            GroupWire::Recovery { .. } => cg::encode_frame(&recovery_body(wire)?).map_err(large),
            _ => err("frame_kind_not_wired"),
        }
    }

    pub(crate) fn carry_device_frame_out<Rg: RngCore + CryptoRng>(
        &self,
        env: &mut CarryEnv<'_, Rg>,
        out: &Outbound,
    ) -> R<Vec<Sealed>> {
        match (&out.to, &*out.wire) {
            (
                Target::Device { device, .. },
                GroupWire::App {
                    conversation_id, ..
                },
            ) => {
                let endpoint = self
                    .group_scope_members
                    .get(conversation_id)
                    .is_some_and(|d| d.contains_key(&hex(device)));
                if !endpoint
                    && !self
                        .group_devices
                        .get(conversation_id)
                        .is_some_and(|d| d.contains_key(&hex(device)))
                {
                    return err("not_a_member");
                }
                // Never a message to a paused bot, whatever put it here (ADR-0463).
                if endpoint
                    && self
                        .group_paused_endpoints(conversation_id)
                        .contains(&hex(device))
                {
                    return err("bot_paused");
                }
                if self.group_has_revoked_leaf(&un(conversation_id)?) {
                    return err("revoked_leaf_pending");
                }
                let frame = self.carry_inner_frame(env, &out.wire)?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            (
                Target::Device { device, .. },
                GroupWire::Commit {
                    conversation_id, ..
                }
                | GroupWire::Migration {
                    conversation_id, ..
                }
                | GroupWire::KeyUpdate {
                    conversation_id, ..
                }
                | GroupWire::Recovery {
                    conversation_id, ..
                },
            ) => {
                let frame = self.carry_inner_frame(env, &out.wire)?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            (
                Target::Device { device, .. },
                GroupWire::LeaveRequest {
                    conversation_id,
                    signed,
                    ..
                },
            ) => {
                let intent = un(signed.as_deref().ok_or(GroupError("intent_unsigned"))?)?;
                let frame = cg::encode_frame(&FrameBody::LeaveRequest { intent })?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            (
                Target::Device { device, .. },
                GroupWire::RouteUpdate {
                    conversation_id,
                    routes,
                },
            ) => {
                let routes = routes.iter().map(|r| un(r)).collect::<R<Vec<_>>>()?;
                let frame = cg::encode_frame(&FrameBody::RouteUpdate { routes })?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            (
                Target::Device { device, .. },
                GroupWire::MemberInvite {
                    conversation_id,
                    frame,
                    ..
                },
            ) => self.carry_seal_to(env, conversation_id, device, &un(frame)?),
            (
                Target::Device { device, .. },
                GroupWire::LinkShare {
                    conversation_id,
                    share,
                    ..
                },
            ) => {
                let frame = cg::encode_frame(&FrameBody::LinkShare { share: un(share)? })?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            (
                Target::Device { device, .. },
                GroupWire::SpaceObject {
                    conversation_id,
                    signed,
                    ..
                },
            ) => {
                let frame = cg::encode_frame(&FrameBody::SpaceObject {
                    signed: un(signed)?,
                })?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            (
                Target::Device { device, .. },
                GroupWire::QueueAccess {
                    conversation_id,
                    sealed,
                },
            ) => {
                let frame = cg::encode_frame(&FrameBody::QueueAccess {
                    sealed: un(sealed)?,
                })?;
                self.carry_seal_to(env, conversation_id, device, &frame)
            }
            _ => err("frame_kind_not_wired"),
        }
    }

    /// The `frame-body-commit` of an outbound Commit, with every added device's evidence and head (D93).
    fn carry_commit_body<Rg: RngCore + CryptoRng>(
        &self,
        env: &mut CarryEnv<'_, Rg>,
        wire: &GroupWire,
    ) -> R<FrameBody> {
        let GroupWire::Commit {
            conversation_id,
            signed_binding,
            commit,
            added,
            signed_intent,
            ..
        } = wire
        else {
            return err("frame_kind_not_wired");
        };
        let intent = un(signed_intent
            .as_deref()
            .ok_or(GroupError("intent_unsigned"))?)?;
        let mut evidence = vec![];
        for (d, _, _) in added {
            let d = un(d)?;
            let pr = self
                .carry_invite_peer(conversation_id, &d)
                .ok_or(GroupError("member_evidence_missing"))?;
            evidence.push(DeviceEvidence {
                device: d
                    .as_slice()
                    .try_into()
                    .map_err(|_| GroupError("record_corrupt"))?,
                credential: un(&pr.credential)?,
                route: un(&pr.record)?,
            });
        }
        // D93: the signed head of each added account this device can evidence goes with the Commit, as it goes
        // with a Welcome, so a member that never met the new person can still prove the new leaves. The
        // committer's own account is left out: every receiver already holds a head for it, or it could not
        // verify the committer at all. A change to a member's devices brings that member's newest state, which
        // a receiver may not hold yet (ADR-0380).
        let me = hex(&env.account_id);
        let changed = self.carry_device_change_account(&intent);
        let mut others: Vec<(String, String, String)> =
            added.iter().filter(|(_, a, _)| *a != me).cloned().collect();
        if let Some(a) = changed.filter(|a| !others.iter().any(|(_, x, _)| x == a)) {
            others.push((String::new(), a, String::new()));
        }
        let heads = self.carry_heads_for(env, conversation_id, &others, true)?;
        let body = FrameBody::Commit {
            intent,
            binding: un(signed_binding)?,
            commit: un(commit)?,
            added: evidence,
            heads,
        };
        Ok(body)
    }

    /// Seal `frame` to the stored per-Room route of `device`.
    fn carry_seal_to<Rg: RngCore + CryptoRng>(
        &self,
        env: &mut CarryEnv<'_, Rg>,
        room: &str,
        device: &[u8],
        frame: &[u8],
    ) -> R<Vec<Sealed>> {
        let pr = self
            .group_carriage
            .peer(room, device)
            .ok_or(GroupError("route_missing"))?
            .clone();
        let rec = self.carry_open_peer(room, device, &pr.record, env.now_s)?;
        let (wrapper, entry) = cg::seal_frame(frame, &rec, env.now_s, env.rng)?;
        Ok(vec![Sealed {
            device: device.to_vec(),
            wrapper,
            entry,
            own: false,
        }])
    }

    /// The route the invitee released for a device, kept under the invite's room until the Welcome gives the Room. A
    /// device invited to several groups released another route for each.
    fn carry_invite_peer(&self, conv: &str, device: &[u8]) -> Option<&cg::PeerRoute> {
        let d = hex(device);
        let of_group = (self.group_invites.values())
            .filter(|i| {
                i.dir == InviteDir::Outgoing
                    && i.conversation_id == conv
                    && i.releases.iter().any(|r| r.device == d)
            })
            .max_by_key(|i| (i.intent_id.is_some(), i.created_ms))
            .and_then(|i| self.group_carriage.peer(&invite_room(&i.id), device));
        if of_group.is_some() {
            return of_group;
        }
        self.group_carriage
            .peers
            .iter()
            .filter(|(room, _)| room.starts_with("invite:"))
            .find_map(|(room, _)| self.group_carriage.peer(room, device))
    }

    /// Mint a fresh route for `conv` and return one `route_update` outbound per other roster device (ADR-0189 1.3:
    /// after a removal, each remaining device mints a fresh route and tells the new roster). Seal each with
    /// [`Self::carry_frame_out`]. With no removal owed this is a renewal (ADR-0346): the older routes are not retired
    /// early, so a sender that has not yet learned the fresh one keeps delivering to the old one until its own end.
    pub fn carry_route_update_out<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        conv: &str,
    ) -> R<Vec<Outbound>> {
        let fresh = if self.group_carriage.replace_owed.iter().any(|r| r == conv) {
            self.carry_route_replace(env, conv)?
        } else {
            self.carry_route_mint(env, conv)?
        };
        let me = hex(&env.device_id);
        let targets = self.group_leaf_targets(conv, env.now_s);
        Ok(Some(&targets)
            .map(|d| {
                d.iter()
                    .filter(|(dev, _)| **dev != me)
                    .filter_map(|(dev, r)| {
                        Some(Outbound {
                            to: Target::Device {
                                account: unhex(&r.account).ok()?,
                                device: unhex(dev).ok()?,
                            },
                            wire: std::sync::Arc::new(GroupWire::RouteUpdate {
                                conversation_id: conv.to_string(),
                                routes: vec![hex(&fresh)],
                            }),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    /// Re-open a stored peer route against the credential it was verified with (freshness is re-checked at `now_s`).
    fn carry_open_peer(
        &self,
        room: &str,
        device: &[u8],
        record: &str,
        now_s: u64,
    ) -> R<RouteRecord> {
        let pr = self
            .group_carriage
            .peer(room, device)
            .ok_or(GroupError("route_missing"))?;
        let pk = if pr.endpoint_pk.is_empty() {
            Credential::from_body(&cg::envelope_body(&un(&pr.credential)?)?)
                .map_err(|_| GroupError("malformed"))?
                .signing_pk
        } else {
            un(&pr.endpoint_pk)?
        };
        RouteRecord::open(&un(record)?, device, &pk, now_s)
    }

    fn carry_welcome_out<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        invite_id: &str,
        welcome: &str,
        state: &str,
        directory: &[(String, String, String)],
    ) -> R<Vec<Sealed>> {
        let (body, conv) = self.carry_welcome_body(env, invite_id, welcome, state, directory)?;
        // Too large for one bucket: it goes through a BlobStore (ADR-0317, `Core::group_large_prepare`).
        let frame = cg::encode_frame(&body).map_err(large)?;
        self.carry_welcome_deliver(env, invite_id, &conv, &frame)
    }

    /// The `frame-body-welcome` of an outbound Welcome and its Room, minting this device's route for the Room.
    fn carry_welcome_body<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        invite_id: &str,
        welcome: &str,
        state: &str,
        directory: &[(String, String, String)],
    ) -> R<(FrameBody, String)> {
        let inv = self
            .group_invites
            .get(invite_id)
            .filter(|i| i.dir == InviteDir::Outgoing)
            .cloned()
            .ok_or(GroupError("unknown_invite"))?;
        let st = GroupState::decode(&un(state)?)?;
        let conv = hex(&st.conversation_id);
        if inv.rejoin.is_some() && self.group_carriage.replace_owed.contains(&conv) {
            return err("room_route_rotation_pending");
        }
        let iroom = invite_room(invite_id);
        // evidence for every directory device: ours, one the invitee released, or one a member released earlier
        let mut routes = vec![];
        for (dev, _acct, _pk) in directory {
            let d = un16(dev)?;
            if d == env.device_id {
                let route = self.carry_route_for(env, &conv)?;
                routes.push(DeviceEvidence {
                    device: d,
                    credential: self.carry_own_credential(env)?,
                    route,
                });
            } else if let Some(pr) = self
                .group_carriage
                .peer(&iroom, &d)
                .or_else(|| self.group_carriage.peer(&conv, &d))
            {
                routes.push(DeviceEvidence {
                    device: d,
                    credential: un(&pr.credential)?,
                    route: un(&pr.record)?,
                });
            } else {
                return err("member_evidence_missing");
            }
        }
        // The receiver already holds its own account and the inviter's relationship pin; an admin who completes a
        // member's invitation (ADR-0372) is not that inviter, and proves their own account too.
        let own = hex(&env.account_id);
        let mut other_accounts: Vec<_> = directory
            .iter()
            .filter(|(_, account, _)| {
                (*account != own || inv.invited_by.is_some()) && *account != inv.peer_account
            })
            .cloned()
            .collect();
        // Whoever added a bot signed its head, in the group still or not (ADR-0447).
        let bots = self.group_bot_evidence(&st);
        for account in bots.iter().flat_map(cg::BotEvidence::controllers) {
            other_accounts.push((String::new(), hex(&account), String::new()));
        }
        let heads = self.carry_heads_for(env, &conv, &other_accounts, false)?;
        let mut rnd = [0u8; 32];
        env.rng.fill_bytes(&mut rnd);
        let signed_state = cg::sign_state(env.signer, &env.device_id, &st.encode(), rnd);
        let body = FrameBody::Welcome {
            invite_id: un16(invite_id)?,
            welcome: un(welcome)?,
            state: signed_state,
            routes,
            heads,
            bots,
        };
        Ok((body, conv))
    }

    /// The `frame-body-welcome` for a service endpoint just added (ADR-0445): the Welcome, the head state this device
    /// signs, and the route of each person's device it holds one for. No account heads: a bot keeps no contacts to check
    /// them against, and takes the group from the device that added it.
    fn carry_scope_welcome_body<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        wire: &GroupWire,
    ) -> R<FrameBody> {
        let GroupWire::ScopeWelcome {
            welcome,
            state,
            directory,
            ..
        } = wire
        else {
            return err("frame_kind_not_wired");
        };
        let st = GroupState::decode(&un(state)?)?;
        let conv = hex(&st.conversation_id);
        let welcome = un(welcome)?;
        let mut routes = vec![];
        for (dev, _, _) in directory {
            let d = un16(dev)?;
            if d == env.device_id {
                let route = self.carry_route_for(env, &conv)?;
                routes.push(DeviceEvidence {
                    device: d,
                    credential: self.carry_own_credential(env)?,
                    route,
                });
            } else if let Some(pr) = self.group_carriage.peer(&conv, &d) {
                routes.push(DeviceEvidence {
                    device: d,
                    credential: un(&pr.credential)?,
                    route: un(&pr.record)?,
                });
            }
        }
        let mut rnd = [0u8; 32];
        env.rng.fill_bytes(&mut rnd);
        let signed_state = cg::sign_state(env.signer, &env.device_id, &st.encode(), rnd);
        let digest = crate::crypto::sha256(&[&welcome]);
        Ok(FrameBody::Welcome {
            invite_id: digest[..16]
                .try_into()
                .map_err(|_| GroupError("malformed"))?,
            welcome,
            state: signed_state,
            routes,
            heads: vec![],
            bots: None,
        })
    }

    /// Seal a Welcome frame (direct, or a large frame's pointer) to every device the invitee released, and make those
    /// devices' routes the Room's.
    fn carry_welcome_deliver<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        invite_id: &str,
        conv: &str,
        frame: &[u8],
    ) -> R<Vec<Sealed>> {
        let inv = self
            .group_invites
            .get(invite_id)
            .filter(|i| i.dir == InviteDir::Outgoing)
            .cloned()
            .ok_or(GroupError("unknown_invite"))?;
        let iroom = invite_room(invite_id);
        let mut sealed = vec![];
        for r in &inv.releases {
            let d = un(&r.device)?;
            let pr = self
                .group_carriage
                .peer(&iroom, &d)
                .ok_or(GroupError("route_missing"))?
                .clone();
            let rec = self.carry_open_peer(&iroom, &d, &pr.record, env.now_s)?;
            let (wrapper, entry) = cg::seal_frame(frame, &rec, env.now_s, env.rng)?;
            sealed.push(Sealed {
                device: d,
                wrapper,
                entry,
                own: false,
            });
        }
        // the invitee's devices are Room members now: later frames to them use the same routes
        if let Some(m) = self.group_carriage.peers.get(&iroom).cloned() {
            self.group_carriage
                .peers
                .entry(conv.to_string())
                .or_default()
                .extend(m);
        }
        Ok(sealed)
    }

    // ------------------------------------------------------------------------------------------ large frames (ADR-0317)

    /// Seal the body of a Welcome or Commit that [`Self::carry_frame_out`] refused as `large_frame`, once, for a
    /// BlobStore, as pieces (ADR-0336). Returns the first piece's BlobID and every piece's BlobID and ciphertext to
    /// upload in order, or no pieces when this body is already stored (every receipt is held): every destination of one
    /// Commit then reuses that upload. The body is rebuilt only when not every receipt is held; a body sealed earlier and
    /// not fully uploaded is simply replaced (pieces already put expire with the spool's retention).
    pub fn carry_large_prepare<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        out: &Outbound,
    ) -> R<crate::engine::LargePrepared> {
        let key = large_wire_key(&out.wire)?;
        let now_s = env.now_s;
        self.group_carriage
            .large_out
            .retain(|l| l.since_s.saturating_add(cg::FRAME_WRAPPER_TTL_S) > now_s);
        if let Some(l) = self
            .group_carriage
            .large_out
            .iter()
            .find(|l| l.wire == key && l.uploaded())
        {
            return Ok((
                un(&l.blob_id)?
                    .try_into()
                    .map_err(|_| GroupError("record_corrupt"))?,
                vec![],
            ));
        }
        let body = match (&out.to, &*out.wire) {
            (
                _,
                GroupWire::Welcome {
                    invite_id,
                    welcome,
                    state,
                    directory,
                    ..
                },
            ) => {
                self.carry_welcome_body(env, invite_id, welcome, state, directory)?
                    .0
            }
            (Target::Device { .. }, GroupWire::Commit { .. }) => {
                self.carry_commit_body(env, &out.wire)?
            }
            (Target::Device { .. }, GroupWire::Migration { .. }) => migration_body(&out.wire)?,
            (Target::Device { .. }, GroupWire::ReaddWelcome { .. }) => {
                self.carry_readd_welcome_body(env, &out.wire)?
            }
            (Target::Device { .. }, GroupWire::Recovery { .. }) => recovery_body(&out.wire)?,
            (Target::Device { .. }, GroupWire::ScopeWelcome { .. }) => {
                self.carry_scope_welcome_body(env, &out.wire)?
            }
            _ => return err("frame_kind_not_large"),
        };
        let sealed = cg::seal_large(&body, env.rng)?;
        self.group_carriage.large_out.retain(|l| l.wire != key);
        if self.group_carriage.large_out.len() >= cg::MAX_LARGE_OUT {
            // The record is a reuse cache (ADR-0317 rule 4, amended): the oldest uploaded body gives way, costing at
            // most a second upload. Only bodies still waiting for their upload hold the bound.
            let oldest = self
                .group_carriage
                .large_out
                .iter()
                .enumerate()
                .filter(|(_, l)| !l.locations.is_empty())
                .min_by_key(|(_, l)| l.since_s)
                .map(|(i, _)| i);
            match oldest {
                Some(i) => {
                    self.group_carriage.large_out.remove(i);
                }
                None => return err("large_out_full"),
            }
        }
        let first = &sealed.pieces[0];
        self.group_carriage.large_out.push(cg::LargeOut {
            wire: key,
            inner_kind: sealed.inner_kind,
            blob_id: hex(&first.blob_id),
            size: sealed.size,
            digest: hex(&first.digest),
            key: hex(&first.key).into(),
            locations: vec![],
            read_cap: String::new(),
            since_s: now_s,
            more: sealed.pieces[1..]
                .iter()
                .map(|p| cg::LargePieceOut {
                    blob_id: hex(&p.blob_id),
                    size: p.size,
                    digest: hex(&p.digest),
                    key: hex(&p.key).into(),
                    locations: vec![],
                    read_cap: String::new(),
                })
                .collect(),
        });
        let first_id = first.blob_id;
        Ok((
            first_id,
            sealed
                .pieces
                .into_iter()
                .map(|p| (p.blob_id, p.ciphertext))
                .collect(),
        ))
    }

    /// Record the BlobStore receipt for a prepared large body (the host uploaded it).
    pub fn carry_large_receipt(
        &mut self,
        blob_id: &[u8],
        receipt: &crate::host::BlobReceipt,
    ) -> R<()> {
        if receipt.locations.is_empty()
            || receipt.locations.len() > 8
            || receipt
                .locations
                .iter()
                .any(|l| l.is_empty() || l.len() > 2048)
            || !(16..=64).contains(&receipt.read_cap.len())
        {
            return err("large_receipt_invalid");
        }
        let id = hex(blob_id);
        // ADR-0336: the receipt may be for the first piece or any later one.
        let (digest, locations, read_cap) = self
            .group_carriage
            .large_out
            .iter_mut()
            .find_map(|l| {
                if l.blob_id == id {
                    return Some((&l.digest, &mut l.locations, &mut l.read_cap));
                }
                l.more
                    .iter_mut()
                    .find(|p| p.blob_id == id)
                    .map(|p| (&p.digest, &mut p.locations, &mut p.read_cap))
            })
            .ok_or(GroupError("large_unknown"))?;
        if receipt.digest
            != <[u8; 32]>::try_from(un(digest)?.as_slice())
                .map_err(|_| GroupError("record_corrupt"))?
        {
            return err("large_receipt_invalid");
        }
        *locations = receipt.locations.clone();
        *read_cap = hex(&receipt.read_cap);
        Ok(())
    }

    /// The BlobID of this body if it is already sealed and uploaded, which [`Self::carry_large_prepare`] would answer
    /// again without a change to the profile.
    pub(crate) fn carry_large_uploaded(&self, now_s: u64, out: &Outbound) -> R<Option<[u8; 32]>> {
        let key = large_wire_key(&out.wire)?;
        let found = self.group_carriage.large_out.iter().find(|l| {
            l.wire == key
                && l.uploaded()
                && l.since_s.saturating_add(cg::FRAME_WRAPPER_TTL_S) > now_s
        });
        found
            .map(|l| {
                un(&l.blob_id)?
                    .try_into()
                    .map_err(|_| GroupError("record_corrupt"))
            })
            .transpose()
    }

    /// The pointer frame to the uploaded body of `out`.
    fn carry_large_pointer(&self, out: &Outbound) -> R<Vec<u8>> {
        let key = large_wire_key(&out.wire)?;
        let l = self
            .group_carriage
            .large_out
            .iter()
            .find(|l| l.wire == key && l.uploaded())
            .cloned()
            .ok_or(GroupError("large_not_uploaded"))?;
        let b32 = |x: &str| -> R<[u8; 32]> {
            un(x)?.try_into().map_err(|_| GroupError("record_corrupt"))
        };
        cg::encode_frame(&FrameBody::Large(cg::LargeRef {
            inner_kind: l.inner_kind,
            blob_id: b32(&l.blob_id)?,
            size: l.size,
            digest: b32(&l.digest)?,
            key: b32(&l.key)?,
            locations: l.locations.clone(),
            read_cap: un(&l.read_cap)?,
            more: l
                .more
                .iter()
                .map(|p| {
                    Ok(cg::LargePiece {
                        blob_id: b32(&p.blob_id)?,
                        size: p.size,
                        digest: b32(&p.digest)?,
                        key: b32(&p.key)?,
                        locations: p.locations.clone(),
                        read_cap: un(&p.read_cap)?,
                    })
                })
                .collect::<R<_>>()?,
        }))
    }

    /// [`Self::carry_large_send`] for every body but a Welcome: the pointer to one device, which changes nothing in the
    /// profile.
    pub(crate) fn carry_device_large_send<Rg: RngCore + CryptoRng>(
        &self,
        env: &mut CarryEnv<'_, Rg>,
        out: &Outbound,
    ) -> R<Vec<Sealed>> {
        let frame = self.carry_large_pointer(out)?;
        match (&out.to, &*out.wire) {
            (
                Target::Device { device, .. },
                GroupWire::Commit {
                    conversation_id, ..
                }
                | GroupWire::Migration {
                    conversation_id, ..
                }
                | GroupWire::ReaddWelcome {
                    conversation_id, ..
                }
                | GroupWire::Recovery {
                    conversation_id, ..
                }
                | GroupWire::ScopeWelcome {
                    conversation_id, ..
                },
            ) => self.carry_seal_to(env, conversation_id, device, &frame),
            _ => err("frame_kind_not_large"),
        }
    }

    /// Seal the pointer to an uploaded large body to `out`'s destinations: every released invitee device for a Welcome,
    /// the one device for a Commit. Each gets its own sealed frame on its own route, as for any frame.
    pub fn carry_large_send<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        out: &Outbound,
    ) -> R<Vec<Sealed>> {
        match &*out.wire {
            GroupWire::Welcome {
                invite_id, state, ..
            } => {
                let frame = self.carry_large_pointer(out)?;
                let st = GroupState::decode(&un(state)?)?;
                self.carry_welcome_deliver(env, invite_id, &hex(&st.conversation_id), &frame)
            }
            _ => self.carry_device_large_send(env, out),
        }
    }

    /// The held large frames' wrappers: a retry needs their blob, so the host fetches it and calls
    /// [`Self::carry_frame_in_large`] with each.
    pub fn carry_pending_large(&self) -> Vec<Vec<u8>> {
        self.group_carriage
            .pending
            .iter()
            .filter(|p| p.large)
            .filter_map(|p| unhex(&p.wrapper).ok())
            .collect()
    }

    /// Read a received large frame's pointer without changing anything, so the host can fetch the blob. `None` for a
    /// wrapper that is not a large frame on one of this device's routes.
    pub fn carry_large_ref(&self, now_s: u64, wrapper: &[u8]) -> Option<cg::LargeRef> {
        cg::decode_frame(&self.carry_open_wrapper(now_s, wrapper).ok()?.1)
            .ok()?
            .blob_ref()
    }

    /// Handle a received large frame with the blobs the host fetched for it, one per piece in order (ADR-0336; each
    /// verified before decryption). A held pointer keeps its age; once it is applied it leaves the held list.
    pub fn carry_frame_in_large(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        now_s: u64,
        wrapper: &[u8],
        blob: &[&[u8]],
    ) -> R<GroupReply> {
        let w = hex(wrapper);
        let since = self
            .group_carriage
            .pending
            .iter()
            .find(|p| p.wrapper == w)
            .map(|p| p.since_s);
        let rep = self.carry_frame_in_at(gctx, now_s, wrapper, since, Some(blob))?;
        if !rep.events.iter().any(|e| matches!(e, GroupEvent::Held(_))) {
            self.group_carriage.pending.retain(|p| p.wrapper != w);
        }
        Ok(rep)
    }

    /// Carry evidence for named accounts whose current controller head and ACS lineage are available.
    fn carry_heads_for<Rg: RngCore + CryptoRng>(
        &self,
        env: &mut CarryEnv<'_, Rg>,
        room: &str,
        directory: &[(String, String, String)],
        for_commit: bool,
    ) -> R<Vec<cg::AccountHead>> {
        let mut accounts: Vec<String> = directory.iter().map(|(_, a, _)| a.clone()).collect();
        accounts.sort();
        accounts.dedup();
        let mut out = vec![];
        for a in accounts {
            let account: [u8; 32] = un(&a)?.try_into().map_err(|_| GroupError("malformed"))?;
            if account == env.account_id {
                let tip = self.carry_own_tip()?;
                let Ok(head) = self.carry_own_head(env) else {
                    continue;
                };
                out.push(cg::AccountHead {
                    account,
                    head,
                    state: tip.body(),
                    credentials: self
                        .acs_credentials
                        .iter()
                        .filter_map(|h| unhex(h).ok())
                        .collect(),
                    chain: self
                        .acs_chain
                        .iter()
                        .filter_map(|h| unhex(h).ok())
                        .collect(),
                });
                continue;
            }
            out.extend(
                self.carry_contact_head(&a)
                    .or_else(|| self.carry_pinned_head(room, &a)),
            );
        }
        #[cfg(feature = "test-loopback")]
        {
            let mode = crate::runtime::TEST_ROOM_HEADS.with(|m| m.get());
            if mode == 1 || (mode == 3 && for_commit) {
                out.clear();
            }
            if mode == 2 || (mode == 4 && for_commit) {
                for h in &mut out {
                    if let Some(b) = h.head.last_mut() {
                        *b ^= 1;
                    }
                }
            }
            if mode == 7 {
                for h in &mut out {
                    // Keep the signed head and the tip intact, but make its preceding proof unverifiable.
                    if let Some(b) = h.chain.first_mut().and_then(|s| s.last_mut()) {
                        *b ^= 1;
                    }
                }
            }
            // 5: the Commit also carries the genuine head of every other account this device has a relationship with,
            // although no added device belongs to them (D93: such a head must be ignored by the receiver).
            if mode == 5 && for_commit {
                let named: BTreeSet<String> = directory.iter().map(|(_, a, _)| a.clone()).collect();
                let strangers: Vec<(String, String, String)> = self
                    .relationships
                    .values()
                    .filter(|r| {
                        r.state == RelState::Active
                            && !r.blocked
                            && !named.contains(&r.peer_account_id)
                    })
                    .map(|r| (String::new(), r.peer_account_id.clone(), String::new()))
                    .collect();
                if let Ok(extra) = self.carry_heads_for(env, room, &strangers, false) {
                    out.extend(extra);
                }
            }
            // 6: the heads are padded so that the Commit no longer fits one frame (D95: it then goes without them).
            if mode == 6 && for_commit {
                for h in &mut out {
                    h.state.extend(std::iter::repeat_n(0u8, 140_000));
                }
            }
        }
        #[cfg(not(feature = "test-loopback"))]
        let _ = for_commit;
        Ok(out)
    }

    /// Whether the kept proof of a contact's account ends at the state pinned for it. It ends earlier after a recovery,
    /// whose link no kept proof crosses (ADR-0374); every receiver ignores such a proof (`carry_room_head`).
    pub(crate) fn carry_proof_current(&self, rel: &crate::state::Relationship) -> bool {
        (self.group_carriage.peer_chains.get(&rel.peer_account_id))
            .and_then(|p| p.states.last())
            .and_then(|s| crate::crypto::cbor::decode(&unhex(s).ok()?).ok())
            .and_then(|v| Some(hex(v.get(1).ok()?.b().ok()?)))
            .is_some_and(|body| body == rel.peer_acs_body)
    }

    /// The proof of a contact's account, as their device gave it to this one.
    fn carry_contact_head(&self, account: &str) -> Option<cg::AccountHead> {
        let rel = (self.relationships.values())
            .find(|r| r.peer_account_id == account && r.state == RelState::Active && !r.blocked)?;
        let head = unhex(self.group_carriage.peer_heads.get(account)?).ok()?;
        // only a head that still names the pinned state is evidence of it
        self.carry_check_peer_head(&rel.id, &head).ok()?;
        if !self.carry_proof_current(rel) {
            return None;
        }
        let proof = self.group_carriage.peer_chains.get(account)?;
        Some(cg::AccountHead {
            account: unhex(account).ok()?.try_into().ok()?,
            head,
            state: unhex(&rel.peer_acs_body).ok()?,
            credentials: all_bytes(&proof.credentials),
            chain: all_bytes(&proof.states),
        })
    }

    /// The proof this device pinned an account in `room` with, for someone it is no contact of (ADR-0372).
    fn carry_pinned_head(&self, room: &str, account: &str) -> Option<cg::AccountHead> {
        let rh = (self.group_carriage.room_head(room, account)).filter(|rh| !rh.head.is_empty())?;
        Some(cg::AccountHead {
            account: unhex(account).ok()?.try_into().ok()?,
            head: unhex(&rh.head).ok()?,
            state: unhex(&rh.state).ok()?,
            credentials: all_bytes(&rh.credentials),
            chain: all_bytes(&rh.chain),
        })
    }

    /// Verify a carried account proof for `room` (ADR-0229 section 1). With no pin for the account in this Room, an initial
    /// Room-only pin: the authenticated member vouches for the association with this Room; the ACS chain, the current
    /// controller signature and each released credential prove the device authorization. With a Room-only pin already
    /// held for the account in this Room, a verified extension of exactly that pin: the chain contains the pinned state
    /// (generation and digest), every later transition verifies under the ordinary verifier, and the tip is the current
    /// verified state. A different state at the pinned generation is a conflict. A chain that does not contain the pin,
    /// or whose tip is not higher, changes nothing. A direct relationship pin is advanced only by the relationship path,
    /// and a chain that crosses a recovery link does not verify here (`verify_chain` takes no recovery evidence).
    fn carry_room_head(&self, room: &str, h: &cg::AccountHead) -> RoomHeadVerdict {
        let account = hex(&h.account);
        if self
            .carry_own_tip()
            .is_ok_and(|a| a.account_id == h.account)
            || self
                .relationships
                .values()
                .any(|r| r.peer_account_id == account && !r.peer_acs_body.is_empty())
        {
            return RoomHeadVerdict::Ignore;
        }
        let held = self
            .group_carriage
            .room_heads
            .get(&cg::room_head_key(room, &account));
        let Ok(acs) = control::verify_chain(&h.chain, &h.credentials) else {
            return RoomHeadVerdict::Ignore;
        };
        if acs.account_id != h.account
            || acs.body() != h.state
            || control::safety_frozen(&acs)
            || !Self::carry_head_matches(&acs, &h.credentials, &h.head)
        {
            return RoomHeadVerdict::Ignore;
        }
        let states: Vec<Acs> = (h.chain.iter())
            .filter_map(|s| {
                Acs::from_body(crate::crypto::cbor::decode(s).ok()?.get(1).ok()?.b().ok()?).ok()
            })
            .collect();
        let creds: Vec<Credential> = h
            .credentials
            .iter()
            .filter_map(|b| Credential::from_body(b).ok())
            .filter(|c| {
                // Those of devices taken out since are kept: the chain does not verify without them.
                c.account_id == acs.account_id
                    && (states.iter()).any(|a| a.credentials.contains(&(c.device_id, c.hash())))
            })
            .collect();
        let rh = super::carriage::RoomHead {
            state: hex(&h.state),
            credentials: creds.iter().map(|c| hex(&c.body())).collect(),
            conflict: false,
            head: hex(&h.head),
            chain: h.chain.iter().map(|s| hex(s)).collect(),
        };
        let Some(held) = held else {
            return RoomHeadVerdict::Initial(rh);
        };
        let Some(pinned) = unhex(&held.state)
            .ok()
            .and_then(|b| Acs::from_body(&b).ok())
        else {
            return RoomHeadVerdict::Ignore;
        };
        let at_generation = states.iter().find(|a| a.generation == pinned.generation);
        match at_generation {
            Some(a) if a.hash() != pinned.hash() => RoomHeadVerdict::Conflict,
            Some(_) if !held.conflict && acs.generation > pinned.generation => {
                RoomHeadVerdict::Advance(rh)
            }
            _ => RoomHeadVerdict::Ignore,
        }
    }

    // ------------------------------------------------------------------------------------------ outbox and G10

    /// Put the device-lane frames of a step's reply into the Core outbox, in order, in the same transaction as the
    /// step. When the reply prepared a Commit, its journal entry records how many frames were queued
    /// (`queued`, G10 condition 1). The relationship lane (Invite, Accept, Decline) is not here: it rides the 1:1
    /// queue, which is already durable. A full outbox refuses the step (fail closed).
    pub fn carry_outbox_add(&mut self, rep: &GroupReply, now_s: u64) -> R<()> {
        let intent = rep.events.iter().find_map(|e| match e {
            GroupEvent::CommitPrepared { intent_id } => Some(intent_id.clone()),
            _ => None,
        });
        let mut n = 0u32;
        for o in &rep.out {
            let is_commit = matches!(
                *o.wire,
                GroupWire::Commit { .. }
                    | GroupWire::Migration { .. }
                    | GroupWire::KeyUpdate { .. }
                    | GroupWire::Recovery { .. }
            );
            if let (
                Target::Relationship(rel),
                GroupWire::Invite { .. }
                | GroupWire::Accept { .. }
                | GroupWire::Decline { .. }
                | GroupWire::RejoinRequest { .. }
                | GroupWire::RouteRefresh { .. }
                | GroupWire::History { .. },
            ) = (&o.to, &*o.wire)
            {
                // The relationship lane (ADR-0189 1.1): kept here, durably with the step, until the 1:1 queue takes it.
                let c = &mut self.group_carriage;
                if c.lane_out
                    .iter()
                    .any(|l| &l.relationship == rel && l.wire == *o.wire)
                {
                    continue; // the same step repeated: idempotent
                }
                if c.lane_out.len() >= cg::MAX_LANE_OUT {
                    return err("lane_out_full");
                }
                let id = c.next_out;
                c.next_out += 1;
                c.lane_out.push(cg::LaneOut {
                    id,
                    relationship: rel.clone(),
                    wire: (*o.wire).clone(),
                    since_s: now_s,
                });
                continue;
            }
            if !matches!(
                *o.wire,
                GroupWire::Commit { .. }
                    | GroupWire::Migration { .. }
                    | GroupWire::KeyUpdate { .. }
                    | GroupWire::Recovery { .. }
                    | GroupWire::ReaddRequest { .. }
                    | GroupWire::ReaddWelcome { .. }
                    | GroupWire::MemberInvite { .. }
                    | GroupWire::LinkShare { .. }
                    | GroupWire::SpaceObject { .. }
                    | GroupWire::LeaveRequest { .. }
                    | GroupWire::App { .. }
                    | GroupWire::Welcome { .. }
                    | GroupWire::ScopeWelcome { .. }
                    | GroupWire::RouteUpdate { .. }
                    | GroupWire::QueueAccess { .. }
            ) {
                continue;
            }
            let to = match &o.to {
                Target::Relationship(r) => cg::OutTarget::Relationship(r.clone()),
                Target::Device { account, device } => cg::OutTarget::Device {
                    account: hex(account),
                    device: hex(device),
                },
            };
            if let GroupWire::RouteUpdate {
                conversation_id, ..
            } = &*o.wire
            {
                let debt = cg::RouteDebt {
                    room: conversation_id.clone(),
                    to: to.clone(),
                };
                if !self.group_carriage.route_debt.contains(&debt) {
                    if self.group_carriage.route_debt.len() >= cg::MAX_OUTBOX {
                        return err("route_debt_full");
                    }
                    self.group_carriage.route_debt.push(debt);
                }
                // A newer route supersedes a queued older one for the same Room and device: only the latest is worth sending.
                self.group_carriage.outbox.retain(|q| {
                    !(q.to == to
                        && matches!(&*q.wire, GroupWire::RouteUpdate { conversation_id: c, .. } if c == conversation_id))
                });
            }
            // One request per invitation waits at a time, to the device that is asked last.
            if let GroupWire::MemberInvite { invite_id, .. } = &*o.wire {
                self.group_carriage.outbox.retain(|q| {
                    !matches!(&*q.wire, GroupWire::MemberInvite { invite_id: i, .. } if i == invite_id)
                });
            }
            // What one device is told about a link: only the latest is worth sending.
            if let GroupWire::LinkShare { join_ref, .. } = &*o.wire {
                self.group_carriage.outbox.retain(|q| {
                    !(q.to == to
                        && matches!(&*q.wire, GroupWire::LinkShare { join_ref: r, .. } if r == join_ref))
                });
            }
            // Of what one device is owed about a community, only the newest is worth sending.
            if let GroupWire::SpaceObject { space_id, .. } = &*o.wire {
                self.group_carriage.outbox.retain(|q| {
                    !(q.to == to
                        && matches!(&*q.wire, GroupWire::SpaceObject { space_id: s, .. } if s == space_id))
                });
            }
            if self.group_carriage.outbox.len() >= cg::MAX_OUTBOX {
                return err("outbox_full");
            }
            let id = self.group_carriage.next_out;
            self.group_carriage.next_out += 1;
            self.group_carriage.outbox.push(cg::OutItem {
                id,
                intent_id: if is_commit { intent.clone() } else { None },
                to,
                wire: o.wire.clone(),
                since_s: now_s,
            });
            if is_commit {
                n += 1;
            }
        }
        if let Some(id) = intent
            && let Some(e) = self.group_journal.get_mut(&id)
        {
            e.queued = Some(n);
        }
        Ok(())
    }

    /// Mint this device's fresh route for `room` and queue one `route_update` per other roster device in the Core
    /// outbox, in one transaction with clearing the owed mark (ADR-0189 1.3, ADR-0120 K1; report D57 closed). Returns
    /// how many frames were queued. The host seals and deposits them like any outbox item.
    pub fn carry_route_update_queue<Rg: RngCore + CryptoRng>(
        &mut self,
        env: &mut CarryEnv<'_, Rg>,
        room: &str,
    ) -> R<usize> {
        let mut outs = self.carry_route_update_out(env, room)?;
        let n = outs.len();
        let lane = self.carry_route_refresh_out(env, room, &outs);
        outs.extend(lane);
        self.carry_outbox_add(
            &GroupReply {
                out: outs,
                ..GroupReply::default()
            },
            env.now_s,
        )?;
        Ok(n)
    }

    /// ADR-0351: when this device has just minted a fresh route for `room` and knows no live route of any other roster
    /// device (it was away about four weeks or more), its `route_update` frames can reach nobody and nobody can reach
    /// it. Send the fresh record, once, over the 1:1 lane to up to [`cg::MAX_ROUTE_REFRESH_CONTACTS`] contacts in the
    /// Room; a contact that receives it passes it on and answers (ADR-0346 decisions 3 and 4). `outs` are the
    /// `route_update`s just made (their first route is the fresh record).
    fn carry_route_refresh_out<Rg: RngCore + CryptoRng>(
        &self,
        env: &CarryEnv<'_, Rg>,
        room: &str,
        outs: &[Outbound],
    ) -> Vec<Outbound> {
        let Some(GroupWire::RouteUpdate { routes, .. }) = outs.first().map(|o| &*o.wire) else {
            return vec![];
        };
        let Some(record) = routes.first() else {
            return vec![];
        };
        let me = hex(&env.device_id);
        let mine = hex(&env.account_id);
        let Some(roster) = self.group_devices.get(room) else {
            return vec![];
        };
        let reachable = roster.keys().filter(|d| **d != me).any(|d| {
            unhex(d)
                .ok()
                .and_then(|d| self.group_carriage.peer(room, &d))
                .is_some_and(|p| p.expires_at > env.now_s)
        });
        if reachable {
            return vec![];
        }
        let accounts: BTreeSet<&str> = roster
            .values()
            .map(|r| r.account.as_str())
            .filter(|a| *a != mine)
            .collect();
        let mut rels: Vec<(&String, &str)> = self
            .relationships
            .iter()
            .filter(|(_, r)| {
                r.state == RelState::Active
                    && !r.blocked
                    && accounts.contains(r.peer_account_id.as_str())
            })
            .map(|(id, r)| (id, r.peer_account_id.as_str()))
            .collect();
        rels.sort();
        let mut seen = BTreeSet::new();
        rels.retain(|(_, a)| seen.insert(*a));
        rels.into_iter()
            .take(cg::MAX_ROUTE_REFRESH_CONTACTS)
            .map(|(rel, _)| Outbound {
                to: Target::Relationship(rel.clone()),
                wire: std::sync::Arc::new(GroupWire::RouteRefresh {
                    conversation_id: room.to_string(),
                    record: record.clone(),
                }),
            })
            .collect()
    }

    /// Expire transport frames without forgetting their destinations, then advertise the current valid route.
    /// Old receive capabilities still expire on their original overlap schedule.
    pub fn carry_outbox_expire(&mut self, now_s: u64) {
        // Additive migration for queued advertisements from records written before independent debt existed.
        for o in &self.group_carriage.outbox {
            if let GroupWire::RouteUpdate {
                conversation_id, ..
            } = &*o.wire
            {
                let debt = cg::RouteDebt {
                    room: conversation_id.clone(),
                    to: o.to.clone(),
                };
                if !self.group_carriage.route_debt.contains(&debt)
                    && self.group_carriage.route_debt.len() < cg::MAX_OUTBOX
                {
                    self.group_carriage.route_debt.push(debt);
                }
            }
        }
        self.group_carriage.outbox.retain(|o| {
            !(matches!(*o.wire, GroupWire::RouteUpdate { .. })
                && now_s >= o.since_s.saturating_add(cg::ROUTE_UPDATE_TTL_S))
        });
        self.group_carriage.route_debt.retain(|d| match &d.to {
            cg::OutTarget::Device { account, device } => self
                .group_devices
                .get(&d.room)
                .and_then(|roster| roster.get(device))
                .is_some_and(|r| &r.account == account),
            cg::OutTarget::Relationship(_) | cg::OutTarget::Queue { .. } => false,
        });
        for d in self.group_carriage.route_debt.clone() {
            if self.group_carriage.outbox.iter().any(|o| o.to == d.to
                && matches!(&*o.wire, GroupWire::RouteUpdate { conversation_id, .. } if conversation_id == &d.room))
            { continue; }
            let current = self.group_carriage.mine.get(&d.room).and_then(|v| {
                v.iter()
                    .rev()
                    .find(|r| r.retired_at.is_none() && r.expires_at > now_s)
            });
            let Some(route) = current else {
                if !self.group_carriage.replace_owed.contains(&d.room) {
                    self.group_carriage.replace_owed.push(d.room);
                }
                continue;
            };
            if self.group_carriage.outbox.len() >= cg::MAX_OUTBOX {
                break;
            }
            let id = self.group_carriage.next_out;
            self.group_carriage.next_out += 1;
            self.group_carriage.outbox.push(cg::OutItem {
                id,
                intent_id: None,
                to: d.to,
                wire: std::sync::Arc::new(GroupWire::RouteUpdate {
                    conversation_id: d.room,
                    routes: vec![route.record.clone()],
                }),
                since_s: now_s,
            });
        }
    }

    /// The lane item the 1:1 queue just took (or that a caller sent directly): drop its keeper.
    pub fn carry_lane_out_take(&mut self, relationship: &str, wire: &GroupWire) {
        let c = &mut self.group_carriage;
        if let Some(i) = c
            .lane_out
            .iter()
            .position(|l| l.relationship == relationship && &l.wire == wire)
        {
            c.lane_out.remove(i);
        }
    }

    /// The host deposited these outbox frames: drop them (transport progress, never acceptance).
    pub fn carry_outbox_done(&mut self, ids: &[u64]) {
        let completed: Vec<cg::RouteDebt> = self
            .group_carriage
            .outbox
            .iter()
            .filter(|o| ids.contains(&o.id))
            .filter_map(|o| match &*o.wire {
                GroupWire::RouteUpdate {
                    conversation_id, ..
                } => Some(cg::RouteDebt {
                    room: conversation_id.clone(),
                    to: o.to.clone(),
                }),
                _ => None,
            })
            .collect();
        self.group_carriage
            .route_debt
            .retain(|d| !completed.contains(d));
        self.group_carriage.outbox.retain(|o| !ids.contains(&o.id));
        self.group_carriage.forget_sent_apps();
    }

    /// G10 (ADR-0189 section 2): accept this device's own Commit at once when (1) the exact Commit bytes, binding and
    /// intent are in the journal and every destination's frames are queued in the outbox, in order (`queued`, set by
    /// the step that prepared it, which the host has made durable before calling this); (2) the parent is still
    /// canonical (checked by the accept itself); (3) no valid Commit with the same parent that sorts before it was
    /// received (such a Commit already superseded this entry, so it is no longer open). No timer, no relay or
    /// recipient acknowledgement, no relay order. A candidate whose parent moved is `SUPERSEDED`
    /// ([`GroupEvent::CommitSuperseded`]); its tentative state is never merged. Returns one reply per Commit finished.
    pub fn group_settle(&mut self, gctx: &mut GroupCtx<'_>) -> R<Vec<GroupReply>> {
        let open: Vec<String> = self
            .group_journal
            .values()
            .filter(|e| {
                e.queued.is_some()
                    && e.candidate.is_some()
                    && matches!(
                        e.state,
                        super::journal::JournalState::CandidatePrepared
                            | super::journal::JournalState::PublishedUnconfirmed
                    )
            })
            .map(|e| e.intent_id.clone())
            .collect();
        let mut all = self.group_converge(gctx)?;
        for id in open {
            let device_change = self
                .group_journal
                .get(&id)
                .and_then(|e| un(&e.intent_body).ok())
                .and_then(|b| super::Intent::decode(&b).ok())
                .is_some_and(|i| {
                    matches!(
                        i.operation,
                        super::op::DEVICE_ADD | super::op::DEVICE_REMOVE_REVOKED
                    )
                });
            let rep = match self.group_do(
                gctx,
                super::flow::GroupIntent::CommitAccepted {
                    intent_id: id.clone(),
                },
            ) {
                Ok(r) => r,
                Err(GroupError(reason))
                    if reason == "stale_parent"
                        || (device_change
                            && matches!(
                                reason,
                                "stale_account_head" | "not_authorized" | "waiting_for_coordinator"
                            )) =>
                {
                    self.group_journal_supersede(&id, &mut *gctx.engine, reason)?;
                    if device_change {
                        self.group_carriage
                            .outbox
                            .retain(|o| o.intent_id.as_deref() != Some(&id));
                        for invite in self.group_invites.values_mut() {
                            if invite.intent_id.as_deref() == Some(&id) {
                                invite.intent_id = None;
                                invite.state = InviteState::Accepted;
                                self.group_own.look_again();
                            }
                        }
                    }
                    GroupReply {
                        events: vec![GroupEvent::CommitSuperseded { intent_id: id }],
                        out: vec![],
                    }
                }
                Err(e) => return Err(e),
            };
            self.carry_outbox_add(&rep, gctx.now_ms / 1000)?;
            all.push(rep);
        }
        // What was just settled may be what a group waited for.
        if self.group_own_due(gctx.now_ms) {
            all.extend(self.group_own_step(gctx)?);
        }
        all.extend(self.group_scope_step(gctx)?);
        Ok(all)
    }

    // ------------------------------------------------------------------------------------------ trust and pending

    /// What the validated heads this device holds say about a signed `DeviceCredential`. A credential is trusted only
    /// when its body is one a validated head commits to: this account's own chain, or the pinned head of a relationship
    /// with that account. A self-signature proves nothing and is never consulted. `Hold` is not a refusal: the head
    /// that would commit it may be stale (a relationship exists, so the existing K7 refresh can supply it) or unknown
    /// (no relationship: nothing in the design says where to anchor it, report question Q5).
    fn carry_trust(&self, room: &str, signed: &[u8]) -> R<Trust> {
        self.carry_trust_of(room, signed, false)
    }

    /// [`Self::carry_trust`] for a device a Commit adds, whether its person is blocked here or not
    /// ([`Self::group_commit_heads`]).
    fn carry_trust_commit(&self, room: &str, signed: &[u8]) -> R<Trust> {
        self.carry_trust_of(room, signed, true)
    }

    fn carry_trust_of(&self, room: &str, signed: &[u8], blocked_too: bool) -> R<Trust> {
        let body = cg::envelope_body(signed)?;
        let cred = Credential::from_body(&body).map_err(|_| GroupError("malformed"))?;
        let hb = hex(&body);
        if self.acs_credentials.contains(&hb) {
            return if self
                .carry_own_tip()
                .is_ok_and(|t| super::endpoint::active_in(&t, &cred))
            {
                Ok(Trust::Ok(cred))
            } else {
                err("credential_not_committed")
            };
        }
        let own = self
            .acs_credentials
            .iter()
            .filter_map(|h| unhex(h).ok())
            .find_map(|b| Credential::from_body(&b).ok())
            .map(|c| c.account_id);
        if own == Some(cred.account_id) {
            // Perhaps a device linked since: this account's own newer state, on its way here, tells (ADR-0380).
            return Ok(Trust::Hold {
                refresh: vec![],
                unanchored: vec![hex(&cred.account_id)],
            });
        }
        let acct = hex(&cred.account_id);
        let rels: Vec<&crate::state::Relationship> = self
            .relationships
            .values()
            .filter(|r| {
                r.peer_account_id == acct
                    && r.state == RelState::Active
                    && (blocked_too || !r.blocked)
            })
            .collect();
        if rels
            .iter()
            .any(|r| r.peer_credentials.contains(&hb) && Self::rel_active(r, &cred))
        {
            return Ok(Trust::Ok(cred));
        }
        // The head commits the body but lists the device as revoked or quarantined: refused for good, not held.
        if rels.iter().any(|r| r.peer_credentials.contains(&hb)) {
            return err("credential_not_active");
        }
        if rels.iter().all(|r| r.blocked) {
            // no head of ours for this account: a head the Welcome carried and this device verified may prove it
            if self
                .group_carriage
                .room_head(room, &acct)
                .is_some_and(|rh| {
                    rh.credentials.contains(&hb)
                        && unhex(&rh.state)
                            .ok()
                            .and_then(|b| Acs::from_body(&b).ok())
                            .is_some_and(|a| super::endpoint::active_in(&a, &cred))
                })
            {
                return Ok(Trust::Ok(cred));
            }
            Ok(Trust::Hold {
                refresh: vec![],
                unanchored: vec![acct],
            })
        } else {
            Ok(Trust::Hold {
                refresh: rels.iter().map(|r| r.id.clone()).collect(),
                unanchored: vec![],
            })
        }
    }

    /// Keep `wrapper` until its prerequisite arrives. Bounded ([`cg::MAX_PENDING`]) and expiring ([`cg::PENDING_TTL_S`]); the
    /// same wrapper again is one entry. `since` keeps the original age across a retry that holds again.
    fn carry_hold(
        &mut self,
        held: &Held<'_>,
        reason: &'static str,
        refresh: Vec<String>,
        unanchored: Vec<String>,
    ) -> R<GroupReply> {
        let w = hex(held.wrapper);
        let list = &mut self.group_carriage.pending;
        list.retain(|p| p.since_s.saturating_add(cg::PENDING_TTL_S) > held.now_s);
        let before_welcome = reason == "welcome_missing";
        match list.iter_mut().find(|p| p.wrapper == w) {
            Some(p) => {
                p.refresh = refresh;
                p.unanchored = unanchored;
            }
            None => {
                let same_room = list.iter().filter(|p| p.room == held.room);
                if list.len() >= cg::MAX_PENDING
                    || same_room.clone().count() >= cg::MAX_PENDING / 2
                    || (before_welcome
                        && (same_room.filter(|p| p.before_welcome).count() >= cg::MAX_PENDING / 4
                            || list.iter().filter(|p| p.before_welcome).count()
                                >= cg::MAX_PENDING / 2))
                {
                    return err("pending_full");
                }
                list.push(cg::PendingFrame {
                    wrapper: w,
                    since_s: held.since.unwrap_or(held.now_s),
                    room: held.room.to_string(),
                    before_welcome,
                    refresh,
                    unanchored,
                    large: held.large,
                });
            }
        }
        Ok(GroupReply {
            events: vec![GroupEvent::Held(reason)],
            out: vec![],
        })
    }

    /// The relationships whose head refresh would help a held frame: the host sends the existing K7 head request for
    /// each (`Core::group_pending_refresh`).
    pub fn carry_pending_wants(&self) -> Vec<String> {
        let mut v: Vec<String> = self
            .group_carriage
            .pending
            .iter()
            .flat_map(|p| p.refresh.iter().cloned())
            .collect();
        v.extend(
            self.relationships
                .values()
                .filter(|r| {
                    r.state == RelState::Active
                        && !r.blocked
                        && self
                            .group_carriage
                            .pending
                            .iter()
                            .any(|p| p.unanchored.contains(&r.peer_account_id))
                })
                .map(|r| r.id.clone()),
        );
        v.extend(self.group_link_in.iter().flat_map(|a| a.wants.clone()));
        v.sort();
        v.dedup();
        v
    }

    /// Retry every held frame after dropping the expired ones. Missing prerequisites preserve the original age.
    pub fn carry_pending_retry(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        now_s: u64,
    ) -> R<Vec<GroupReply>> {
        self.group_carriage
            .pending
            .retain(|p| p.since_s.saturating_add(cg::PENDING_TTL_S) > now_s);
        let held = std::mem::take(&mut self.group_carriage.pending);
        let mut out = vec![];
        for p in held {
            let Ok(w) = unhex(&p.wrapper) else { continue };
            // A held large frame needs its blob again: it stays held until the host refetches it.
            if p.large {
                self.group_carriage.pending.push(p);
                continue;
            }
            // An invalid frame can fail after MLS stages or installs state. Roll back both stores together.
            let mut trial = self.clone();
            let snapshot = zeroize::Zeroizing::new(gctx.engine.snapshot());
            match trial.carry_frame_in_at(gctx, now_s, &w, Some(p.since_s), None) {
                Ok(rep) => {
                    trial.carry_outbox_add(&rep, now_s)?;
                    *self = trial;
                    if !rep.events.iter().any(|e| matches!(e, GroupEvent::Held(_))) {
                        out.push(rep);
                    }
                }
                Err(_) => gctx
                    .engine
                    .restore_snapshot(&snapshot)
                    .map_err(|e| GroupError(e.0))?,
            }
        }
        Ok(out)
    }

    // ------------------------------------------------------------------------------------------ frames: in

    /// Open and handle one sealed wrapper that arrived at one of this device's per-Room routes. Everything is checked
    /// before any group or MLS state is touched; any failure is `Err` (the Core step then discards the whole
    /// transaction, so nothing changed). A frame that names a device of an account whose head is missing or stale is
    /// held ([`GroupEvent::Held`]), never accepted unverified.
    pub fn carry_frame_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        now_s: u64,
        wrapper: &[u8],
    ) -> R<GroupReply> {
        self.carry_frame_in_at(gctx, now_s, wrapper, None, None)
    }

    /// Open a wrapper with the per-Room route it names: the Room and the inner frame bytes.
    pub(super) fn carry_open_wrapper(&self, now_s: u64, wrapper: &[u8]) -> R<(String, Vec<u8>)> {
        // An item read from a group's queue (ADR-0420): the ConversationID, then the item.
        if let Some(rest) = wrapper.strip_prefix(super::queue::LOCAL_MAGIC) {
            return self.group_queue_open(rest);
        }
        let key_id = cg::wrapper_key_id(wrapper).ok_or(GroupError("frame_invalid"))?;
        let (room, route) = self
            .group_carriage
            .mine_by_key(&key_id)
            .filter(|(_, route)| route.receiving(now_s))
            .map(|(r, m)| (r.to_string(), m.clone()))
            .ok_or(GroupError("unknown_route"))?;
        let entry = route.entries.first().ok_or(GroupError("record_corrupt"))?;
        let seed: [u8; 32] = un(&route.seed)?
            .try_into()
            .map_err(|_| GroupError("record_corrupt"))?;
        let seed = zeroize::Zeroizing::new(seed);
        let opened = delivery::open(
            wrapper,
            &seed,
            &key_id,
            &entry.relay_uri,
            &entry.capability,
            now_s,
        )
        .map_err(|_| GroupError("frame_invalid"))?;
        Ok((room, opened.inner_envelope.clone()))
    }

    fn carry_frame_in_at(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        now_s: u64,
        wrapper: &[u8],
        since: Option<u64>,
        blob: Option<&[&[u8]]>,
    ) -> R<GroupReply> {
        let (room, inner) = self.carry_open_wrapper(now_s, wrapper)?;
        let mut body = cg::decode_frame(&inner)?;
        let large = body.blob_ref().is_some();
        if let FrameBody::Large(r) = &body {
            // The host fetches the blob first (`Core::group_frame_large_ref`); nothing changes without it.
            body = r.open(blob.ok_or(GroupError("large_frame_fetch"))?)?;
        }
        if let FrameBody::MigrationWelcome {
            tree: cg::MigrationTree::Blob(a),
            ..
        } = &body
        {
            // ADR-0322: the successor tree's blob, fetched by the same host steps and verified before anything else.
            let tree = match blob.ok_or(GroupError("large_frame_fetch"))? {
                [one] => cg::open_migration_tree(a, one)?,
                _ => return err("large_frame_integrity"),
            };
            if let FrameBody::MigrationWelcome { tree: t, .. } = &mut body {
                *t = cg::MigrationTree::Inline(tree);
            }
        }
        let held = Held {
            wrapper,
            since,
            now_s,
            room: &room,
            large,
        };
        match body {
            FrameBody::Welcome {
                invite_id,
                welcome,
                state,
                routes,
                heads,
                bots,
            } if room.starts_with("invite:") => self.carry_welcome_in(
                gctx, &held, &room, invite_id, welcome, state, routes, heads, bots,
            ),
            FrameBody::Welcome {
                invite_id,
                welcome,
                state,
                routes,
                heads,
                ..
            } => self.carry_readd_welcome_in(
                gctx, &held, &room, invite_id, welcome, state, routes, heads,
            ),
            FrameBody::MemberInvite {
                offer,
                consent,
                releases,
                head,
            } => self.carry_member_invite_in(gctx, &held, offer, consent, releases, head),
            FrameBody::LinkShare { share } => self.carry_link_share_in(gctx, &held, &share),
            FrameBody::QueueAccess { sealed } => self.carry_queue_access_in(&held, &room, &sealed),
            FrameBody::SpaceObject { signed } => {
                let mut rep = GroupReply::default();
                self.community_object_in(gctx, &un(&room)?, &signed, &mut rep)?;
                Ok(rep)
            }
            FrameBody::ReaddRequest { request } => {
                self.carry_readd_request_in(gctx, &held, &room, request)
            }
            FrameBody::Recovery {
                binding,
                commit,
                request,
            } => self.carry_recovery_in(gctx, &held, &room, binding, commit, request),
            FrameBody::App(ct) => {
                let wire = GroupWire::App {
                    conversation_id: room.clone(),
                    ciphertext: hex(&ct),
                };
                let coming_back = (self.group_past.get(held.room))
                    .is_some_and(|p| p.wanted.iter().any(|w| !w.asked.is_empty()));
                match self.group_receive(gctx, Sender::Device(vec![]), wire) {
                    // It may be from the branch whose Welcome is still on its way.
                    Err(GroupError("wrong_epoch")) if coming_back => {
                        self.carry_hold(&held, "welcome_missing", vec![], vec![])
                    }
                    r => r,
                }
            }
            FrameBody::Commit {
                intent,
                binding,
                commit,
                added,
                heads,
            } => self.carry_commit_in(gctx, &held, &room, intent, binding, commit, added, heads),
            FrameBody::LeaveRequest { intent } => {
                let dir = self.group_devices.get(&room).cloned().unwrap_or_default();
                let (signer, body) = cg::open_intent(&intent, |d| {
                    dir.get(&hex(d)).and_then(|r| unhex(&r.pk).ok())
                })
                .map_err(|_| GroupError("non_roster_sender"))?;
                let wire = GroupWire::LeaveRequest {
                    conversation_id: room,
                    intent: hex(&body),
                    signed: Some(hex(&intent)),
                };
                self.group_receive(gctx, Sender::Device(signer.to_vec()), wire)
            }
            FrameBody::RouteUpdate { routes } => self.carry_route_update_in(now_s, &room, routes),
            FrameBody::Migration {
                record,
                binding,
                commit,
            } => self.carry_migration_in(gctx, &held, &room, record, binding, commit),
            FrameBody::KeyUpdate { binding, commit } => {
                self.carry_key_update_in(gctx, &held, &room, binding, commit)
            }
            _ => err("frame_kind_not_wired"),
        }
    }

    /// `queue_access` (kind 17, ADR-0420): the registration capability of the group's queue. Only a current member can
    /// have sealed it; one that no kept key opens waits for the Commit that brings the key.
    fn carry_queue_access_in(
        &mut self,
        held: &Held<'_>,
        room: &str,
        sealed: &[u8],
    ) -> R<GroupReply> {
        if room.starts_with("invite:") {
            return err("welcome_missing");
        }
        let conv = un(room)?;
        let cap: Option<[u8; 32]> = self
            .group_carriage
            .queues
            .get(room)
            .and_then(|q| {
                q.newest_keys()
                    .find_map(|k| super::queue::open_item(&k, &conv, sealed))
            })
            .and_then(|c| c.try_into().ok());
        let Some(cap) = cap else {
            return self.carry_hold(held, "commit_parent_missing", vec![], vec![]);
        };
        self.group_carriage
            .queues
            .entry(room.to_string())
            .or_default()
            .cap = Some(hex(&cap));
        Ok(GroupReply::default())
    }

    /// `migration` (kind 7). Only the in-place limit-only move of ADR-0328 is wired (ADR-0330); a ReInit record stays
    /// `frame_kind_not_wired`. The committer is the record's signer, verified under the key this device's own directory
    /// holds; a move whose parent epoch this device has not reached yet is held, like a Commit.
    fn carry_migration_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        room: &str,
        record: Vec<u8>,
        binding: Vec<u8>,
        commit: Vec<u8>,
    ) -> R<GroupReply> {
        if room.starts_with("invite:") {
            return err("welcome_missing");
        }
        let conv = un(room)?;
        let claim = Claim {
            signed_binding: &binding,
            commit: &commit,
            signed_intent: None,
        };
        if let Some(rep) = self.carry_judge(gctx, held, &conv, &claim)? {
            return Ok(rep);
        }
        let signer = super::migration::migration_signer(&record).ok_or(GroupError("malformed"))?;
        let dir = self.group_devices.get(room).cloned().unwrap_or_default();
        let pk = dir
            .get(&hex(&signer))
            .and_then(|r| unhex(&r.pk).ok())
            .ok_or(GroupError("non_roster_sender"))?;
        let rec = super::migration::verify_migration(&record, &pk)?;
        if !rec.record.in_place() {
            return err("frame_kind_not_wired");
        }
        if rec.record.conversation_id != conv {
            return err("route_for_another_room");
        }
        let bound = super::binding::verify_binding(&binding, &pk)?.binding;
        if bound.conversation_id != conv {
            return err("route_for_another_room");
        }
        if bound.previous_mls_epoch > self.group_state(&conv)?.mls_epoch_ref {
            return self.carry_hold(held, "commit_parent_missing", vec![], vec![]);
        }
        let wire = GroupWire::Migration {
            conversation_id: hex(&conv),
            signed_record: hex(&record),
            signed_binding: hex(&binding),
            commit: hex(&commit),
        };
        self.group_receive(gctx, Sender::Device(signer), wire)
    }

    /// `key_update` (kind 11, ADR-0331). The committer is the binding's signer, verified under the key this device's
    /// own directory holds; an update whose parent epoch this device has not reached yet is held, like a Commit.
    fn carry_key_update_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        room: &str,
        binding: Vec<u8>,
        commit: Vec<u8>,
    ) -> R<GroupReply> {
        if room.starts_with("invite:") {
            return err("welcome_missing");
        }
        let conv = un(room)?;
        let claim = Claim {
            signed_binding: &binding,
            commit: &commit,
            signed_intent: None,
        };
        if let Some(rep) = self.carry_judge(gctx, held, &conv, &claim)? {
            return Ok(rep);
        }
        let signer = super::binding::claimed_signer(&binding).ok_or(GroupError("malformed"))?;
        let dir = self.group_devices.get(room).cloned().unwrap_or_default();
        let pk = dir
            .get(&hex(&signer))
            .and_then(|r| unhex(&r.pk).ok())
            .ok_or(GroupError("non_roster_sender"))?;
        let bound = super::binding::verify_binding(&binding, &pk)?.binding;
        if bound.conversation_id != conv {
            return err("route_for_another_room");
        }
        if bound.previous_mls_epoch > self.group_state(&conv)?.mls_epoch_ref {
            return self.carry_hold(held, "commit_parent_missing", vec![], vec![]);
        }
        let wire = GroupWire::KeyUpdate {
            conversation_id: hex(&conv),
            signed_binding: hex(&binding),
            commit: hex(&commit),
        };
        self.group_receive(gctx, Sender::Device(signer), wire)
    }

    /// `route_update`: each record must be signed (role `device`) by a device of this Room's roster, name that device
    /// and be fresh and newer than the stored one. Nothing applies unless every record verifies.
    fn carry_route_update_in(
        &mut self,
        now_s: u64,
        room: &str,
        routes: Vec<Vec<u8>>,
    ) -> R<GroupReply> {
        let dir = self.group_devices.get(room).cloned().unwrap_or_default();
        let mut learned = vec![];
        let mut endpoints = vec![];
        for r in &routes {
            let dev = cg::envelope_signer(r).ok_or(GroupError("malformed"))?;
            // A service endpoint of the Room signs its own routes with the key its control head lists (ADR-0445).
            if let Some(e) = self
                .group_scope_members
                .get(room)
                .and_then(|d| d.get(&hex(&dev)))
            {
                let pk = un(&e.pk)?;
                let rec = RouteRecord::open(r, &dev, &pk, now_s)?;
                endpoints.push((dev, rec, r.clone(), pk));
                continue;
            }
            let pk = dir
                .get(&hex(&dev))
                .and_then(|d| unhex(&d.pk).ok())
                .ok_or(GroupError("non_roster_sender"))?;
            let cred = self
                .group_carriage
                .peer(room, &dev)
                .map(|p| p.credential.clone())
                .ok_or(GroupError("route_missing"))?;
            let rec = RouteRecord::open(r, &dev, &pk, now_s)?;
            learned.push((dev, rec, r.clone(), un(&cred)?));
        }
        for (dev, rec, r, pk) in endpoints {
            match self
                .group_carriage
                .learn_endpoint(room, &dev, &rec, &r, &pk)
            {
                Ok(()) | Err(GroupError("route_not_newer")) => {}
                Err(e) => return Err(e),
            }
        }
        let mut reply = GroupReply::default();
        let direct = routes.len() == 1;
        for (dev, rec, r, cred) in learned {
            let old_expiry = self.group_carriage.peer(room, &dev).map(|p| p.expires_at);
            match self.group_carriage.learn_peer(room, &dev, &rec, &r, &cred) {
                Ok(()) => {}
                // An older record never rolls a route back; a relayed copy may arrive after the device's own newer one.
                Err(GroupError("route_not_newer")) => continue,
                Err(e) => return Err(e),
            }
            let Some(old) = old_expiry.filter(|e| *e != rec.delivery.expires_at) else {
                continue;
            };
            // ADR-0346: a device that renewed late (well past its old route's renewal point) was probably away, and
            // may have missed this device's own renewal (that route_update's wrapper ended a week after it was sent,
            // or with the old route it was sealed to). Answer it once with this device's current route. A device that
            // already had it learns nothing new and does not answer back, so this never loops.
            let minted = rec.delivery.expires_at.saturating_sub(cg::ROUTE_TTL_S);
            let late = minted
                > old.saturating_sub(cg::ROUTE_TTL_S / 2)
                    + cg::ROUTE_TTL_S / cg::ROUTE_RENEW_SPREAD_DIV
                    + 86_400;
            if late && let Some(o) = self.carry_route_answer(now_s, room, &dev, &dir, old) {
                reply.out.push(o);
            }
            // ADR-0346: a device that minted this route after its old one ended was away past that end, and may know
            // no live route of some members. Pass its signed record on, once (only from its own frame, never from a
            // relayed one), to the rest of the roster with this device's own current route beside it.
            if direct && minted >= old {
                reply
                    .out
                    .extend(self.carry_route_relay(now_s, room, &dev, &dir, &r));
            }
        }
        Ok(reply)
    }

    /// Whether this device may advertise its current route for `room` now: it owes no fresh one (a removal, or its own
    /// renewal is due, after which every roster device gets the fresh one anyway).
    fn carry_route_settled(&self, room: &str, now_s: u64) -> Option<&cg::MyRoute> {
        if self.group_carriage.replace_owed.iter().any(|r| r == room)
            || self.group_carriage.renewal_due(room, now_s)
        {
            return None;
        }
        self.group_carriage.current(room, now_s)
    }

    /// This device's current route for `room` as a `route_update` to `dev`, when `dev` may have missed it: the
    /// route_update that carried it could have ended unread (a week after this route was minted, or when `dev`'s old
    /// route, `old_expiry`, ended).
    fn carry_route_answer(
        &self,
        now_s: u64,
        room: &str,
        dev: &[u8],
        dir: &std::collections::BTreeMap<String, super::flow::GroupDeviceRec>,
        old_expiry: u64,
    ) -> Option<Outbound> {
        let cur = self.carry_route_settled(room, now_s)?;
        if now_s
            < cur
                .minted_at
                .saturating_add(cg::FRAME_WRAPPER_TTL_S)
                .min(old_expiry)
        {
            return None;
        }
        let account = unhex(&dir.get(&hex(dev))?.account).ok()?;
        Some(Outbound {
            to: Target::Device {
                account,
                device: dev.to_vec(),
            },
            wire: std::sync::Arc::new(GroupWire::RouteUpdate {
                conversation_id: room.to_string(),
                routes: vec![cur.record.clone()],
            }),
        })
    }

    /// `dev`'s signed record `record`, with this device's current route, as a `route_update` to every other roster
    /// device. This device's own route goes first and in every copy, so the copy may stand in for a queued
    /// `route_update` of its own to the same device (the outbox keeps one per Room and device).
    fn carry_route_relay(
        &self,
        now_s: u64,
        room: &str,
        dev: &[u8],
        dir: &std::collections::BTreeMap<String, super::flow::GroupDeviceRec>,
        record: &[u8],
    ) -> Vec<Outbound> {
        let Some(cur) = self.carry_route_settled(room, now_s) else {
            return vec![];
        };
        let me = unhex(&cur.record)
            .ok()
            .and_then(|r| cg::envelope_signer(&r))
            .map(|d| hex(&d));
        let subject = hex(dev);
        dir.iter()
            .filter(|(d, _)| **d != subject && Some(*d) != me.as_ref())
            .filter_map(|(d, rec)| {
                Some(Outbound {
                    to: Target::Device {
                        account: unhex(&rec.account).ok()?,
                        device: unhex(d).ok()?,
                    },
                    wire: std::sync::Arc::new(GroupWire::RouteUpdate {
                        conversation_id: room.to_string(),
                        routes: vec![cur.record.clone(), hex(record)],
                    }),
                })
            })
            .collect()
    }

    #[allow(clippy::too_many_arguments)]
    fn carry_commit_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        room: &str,
        intent: Vec<u8>,
        binding: Vec<u8>,
        commit: Vec<u8>,
        added: Vec<DeviceEvidence>,
        heads: Vec<cg::AccountHead>,
    ) -> R<GroupReply> {
        // The committer and the actor are named by the signatures inside, never by the frame: the intent must verify
        // under the key our own directory holds for a roster device.
        let committer = cg::envelope_signer(&binding).ok_or(GroupError("malformed"))?;
        if let Some(id) = room.strip_prefix("invite:") {
            let invite = self
                .group_invites
                .get(id)
                .filter(|i| i.dir == InviteDir::Incoming && i.state == InviteState::Accepted)
                .ok_or(GroupError("welcome_without_accepted_invite"))?;
            // After a request through a link nobody there is known yet (ADR-0373): the Welcome decides.
            // Another device of this account says nothing about others there either (ADR-0380).
            if invite.link.is_some() || invite.own_device.is_some() {
                return self.carry_hold(held, "welcome_missing", vec![], vec![]);
            }
            let rel = self
                .relationships
                .get(&invite.relationship_id)
                .filter(|rel| rel.state == RelState::Active && !rel.blocked)
                .ok_or(GroupError("relationship_missing"))?;
            let known: Vec<_> = rel
                .peer_credentials
                .iter()
                .filter_map(|h| Credential::from_body(&un(h).ok()?).ok())
                .collect();
            let binding_body = super::Binding::decode(&cg::envelope_body(&binding)?)?;
            if (!invite.conversation_id.is_empty()
                && binding_body.conversation_id != un(&invite.conversation_id)?)
                || binding_body.mls_commit_hash != super::binding::mls_commit_hash(&commit)
            {
                return err("commit_binding_mismatch");
            }
            if let Some(cred) = known.iter().find(|cred| cred.device_id == committer) {
                if !Self::rel_active(rel, cred) {
                    return err("credential_not_active");
                }
                super::binding::verify_binding(&binding, &cred.signing_pk)?;
            }
            let actor = cg::envelope_signer(&intent).ok_or(GroupError("malformed"))?;
            if let Some(cred) = known.iter().find(|cred| cred.device_id == actor) {
                if !Self::rel_active(rel, cred) {
                    return err("credential_not_active");
                }
                cg::open_intent(&intent, |_| Some(cred.signing_pk.clone()))?;
            }
            return self.carry_hold(held, "welcome_missing", vec![], vec![]);
        }
        let conv = un(room)?;
        let change = self.carry_device_change_in(room, &conv, &intent, &heads);
        if let Some(c) = change.as_ref().filter(|c| c.missing) {
            let account = hex(&c.op.who.id);
            let refresh = self.group_contacts_of(&account);
            let unanchored = if refresh.is_empty() {
                vec![account]
            } else {
                vec![]
            };
            return self.carry_hold(held, "account_head_missing", refresh, unanchored);
        }
        let claim = Claim {
            signed_binding: &binding,
            commit: &commit,
            signed_intent: Some(&intent),
        };
        if let Some(rep) = self.carry_judge(gctx, held, &conv, &claim)? {
            return Ok(rep);
        }
        let dir = self.group_devices.get(room).cloned().unwrap_or_default();
        let (actor, body) = cg::open_intent(&intent, |d| {
            dir.get(&hex(d)).and_then(|r| unhex(&r.pk).ok())
        })
        .map_err(|_| GroupError("non_roster_sender"))?;
        let pk = dir
            .get(&hex(&committer))
            .ok_or(GroupError("non_roster_sender"))?;
        let committer_pk = un(&pk.pk)?;
        let epoch = self.group_state(&conv)?.mls_epoch_ref;
        let bound = super::binding::verify_binding(&binding, &committer_pk)?.binding;
        if bound.conversation_id != conv {
            return err("route_for_another_room");
        }
        if bound.mls_commit_hash != super::binding::mls_commit_hash(&commit) {
            return err("commit_binding_mismatch");
        }
        if bound.previous_mls_epoch > epoch {
            let actor_rec = dir
                .get(&hex(&actor))
                .ok_or(GroupError("non_roster_sender"))?;
            if !self.group_commit_authorized(room, &un(&pk.account)?, &committer, &committer_pk)
                || !self.group_commit_authorized(
                    room,
                    &un(&actor_rec.account)?,
                    &actor,
                    &un(&actor_rec.pk)?,
                )
            {
                return err("committer_not_authorized");
            }
            return self.carry_hold(held, "commit_parent_missing", vec![], vec![]);
        }
        // Signed and valid, but this device's engine cannot read it: the branch it starts may still be the group's.
        if committer[..] != *gctx.engine.device_id()
            && gctx
                .engine
                .inspect_commit(&self.group_mls_id(&conv)?, &commit)
                .is_err()
            && self.group_judge_unreadable(&conv, &claim, gctx.now_ms)?
        {
            return self.group_judged(gctx, &conv, true);
        }
        // D93: signed heads the committer attached for the accounts the added devices belong to. Each one is verified
        // here exactly as a Welcome's (`carry_room_head`) and is used only for an account this device holds no head
        // for; it is kept as vouched by the committer only if the Commit then adds a device of that account, and it
        // never replaces a head already held. A head naming an account no added device belongs to is ignored.
        let named: BTreeSet<[u8; 32]> = added
            .iter()
            .filter_map(|e| {
                let body = cg::envelope_body(&e.credential).ok()?;
                Some(Credential::from_body(&body).ok()?.account_id)
            })
            .collect();
        let mut added_heads: Vec<(String, [u8; 32])> = vec![];
        for h in heads.iter().filter(|h| named.contains(&h.account)) {
            let k = cg::room_head_key(room, &hex(&h.account));
            match self.carry_room_head(room, h) {
                RoomHeadVerdict::Initial(rh) => {
                    self.group_carriage.room_heads.insert(k.clone(), rh);
                    added_heads.push((k, h.account));
                }
                RoomHeadVerdict::Advance(rh) => {
                    self.group_carriage.room_heads.insert(k, rh);
                    self.group_own.look_again();
                }
                RoomHeadVerdict::Conflict => {
                    if let Some(rh) = self.group_carriage.room_heads.get_mut(&k) {
                        rh.conflict = true;
                    }
                }
                RoomHeadVerdict::Ignore => {}
            }
        }
        // Evidence for added devices: every credential chains to a validated head, every route verifies.
        let (mut ok, mut refresh, mut unanchored) = (vec![], vec![], vec![]);
        for e in &added {
            let named = (change.as_ref())
                .filter(|c| c.own_rule)
                .and_then(|c| self.carry_trust_named(room, &c.op, &e.credential));
            let trust = match named {
                Some(cred) => Trust::Ok(cred),
                None => self.carry_trust_commit(room, &e.credential)?,
            };
            match trust {
                Trust::Ok(cred) => {
                    if cred.device_id != e.device {
                        return err("route_for_another_device");
                    }
                    let rec = RouteRecord::open(&e.route, &e.device, &cred.signing_pk, held.now_s)?;
                    ok.push((e.clone(), cred, rec));
                }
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
            for (k, _) in &added_heads {
                self.group_carriage.room_heads.remove(k);
            }
            refresh.sort();
            refresh.dedup();
            unanchored.sort();
            unanchored.dedup();
            return self.carry_hold(held, "account_head_missing", refresh, unanchored);
        }
        let wire = GroupWire::Commit {
            conversation_id: hex(&conv),
            committer_device: hex(&committer),
            actor_device: hex(&actor),
            signed_binding: hex(&binding),
            commit: hex(&commit),
            intent: hex(&body),
            added: ok
                .iter()
                .map(|(e, c, _)| (hex(&e.device), hex(&c.account_id), hex(&c.signing_pk)))
                .collect(),
            signed_intent: Some(hex(&intent)),
        };
        let rep = self.group_receive(gctx, Sender::Device(committer.to_vec()), wire)?;
        let applied = self
            .group_state(&conv)
            .is_ok_and(|state| state.mls_epoch_ref > epoch);
        // a vouched head stays only for an account the applied Commit really gave a device to
        for (k, account) in &added_heads {
            let used = applied
                && ok.iter().any(|(e, c, _)| {
                    c.account_id == *account
                        && self
                            .group_devices
                            .get(room)
                            .is_some_and(|d| d.contains_key(&hex(&e.device)))
                });
            if !used {
                self.group_carriage.room_heads.remove(k);
            }
        }
        // routes of the devices the accepted Commit added (only if it registered them)
        for (e, _c, rec) in &ok {
            if applied
                && self
                    .group_devices
                    .get(room)
                    .is_some_and(|d| d.contains_key(&hex(&e.device)))
            {
                self.group_carriage
                    .learn_peer(room, &e.device, rec, &e.route, &e.credential)?;
            }
        }
        Ok(rep)
    }

    /// Pin the usable ones of the heads a Welcome carries; returns the keys of the accounts pinned for the first time.
    fn carry_take_heads(
        &mut self,
        room: &str,
        heads: &[cg::AccountHead],
        routes: &[DeviceEvidence],
        controllers: &[[u8; 32]],
    ) -> Vec<String> {
        // Heads the Welcome carries for accounts this device holds no head for: each is verified here, and one that
        // does not verify is simply not used (the Welcome then stays held for that account until it expires).
        let named: BTreeSet<_> = routes
            .iter()
            .filter_map(|e| {
                let body = cg::envelope_body(&e.credential).ok()?;
                Some(Credential::from_body(&body).ok()?.account_id)
            })
            .chain(controllers.iter().copied())
            .collect();
        let mut added_heads = vec![];
        for h in heads.iter().filter(|h| named.contains(&h.account)) {
            let k = cg::room_head_key(room, &hex(&h.account));
            match self.carry_room_head(room, h) {
                RoomHeadVerdict::Initial(rh) => {
                    self.group_carriage.room_heads.insert(k.clone(), rh);
                    added_heads.push(k);
                }
                RoomHeadVerdict::Advance(rh) => {
                    self.group_carriage.room_heads.insert(k, rh);
                    self.group_own.look_again();
                }
                RoomHeadVerdict::Conflict => {
                    if let Some(rh) = self.group_carriage.room_heads.get_mut(&k) {
                        rh.conflict = true;
                    }
                }
                RoomHeadVerdict::Ignore => {}
            }
        }
        added_heads
    }

    #[allow(clippy::too_many_arguments)]
    fn carry_welcome_in(
        &mut self,
        gctx: &mut GroupCtx<'_>,
        held: &Held<'_>,
        room: &str,
        invite_id: [u8; 16],
        welcome: Vec<u8>,
        state: Vec<u8>,
        routes: Vec<DeviceEvidence>,
        heads: Vec<cg::AccountHead>,
        bots: Option<cg::BotEvidence>,
    ) -> R<GroupReply> {
        let now_s = held.now_s;
        let id = hex(&invite_id);
        if room != invite_room(&id) {
            return err("route_for_another_room");
        }
        let inv = self
            .group_invites
            .get(&id)
            .filter(|i| i.dir == InviteDir::Incoming && i.state == InviteState::Accepted)
            .cloned()
            .ok_or(GroupError("welcome_without_accepted_invite"))?;
        let rel = inv.relationship_id.clone();
        // Whoever asked through a link has no relationship with the admin who lets them in (ADR-0373).
        let rel_ok = self
            .relationships
            .get(&rel)
            .is_some_and(|r| r.state == RelState::Active && !r.blocked);
        if !rel_ok && inv.link.is_none() && inv.own_device.is_none() {
            return err("relationship_not_active");
        }
        let controllers = bots
            .as_ref()
            .map(cg::BotEvidence::controllers)
            .unwrap_or_default();
        let added_heads = self.carry_take_heads(room, &heads, &routes, &controllers);
        let (mut verified, mut dir) = (vec![], vec![]);
        let (mut refresh, mut unanchored) = (vec![], vec![]);
        for e in &routes {
            match self.carry_trust(room, &e.credential)? {
                Trust::Ok(cred) => {
                    if cred.device_id != e.device {
                        return err("route_for_another_device");
                    }
                    let rec = RouteRecord::open(&e.route, &e.device, &cred.signing_pk, now_s)?;
                    dir.push((hex(&e.device), hex(&cred.account_id), hex(&cred.signing_pk)));
                    verified.push((e.clone(), rec));
                }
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
            for k in &added_heads {
                self.group_carriage.room_heads.remove(k);
            }
            refresh.sort();
            refresh.dedup();
            unanchored.sort();
            unanchored.dedup();
            return self.carry_hold(held, "account_head_missing", refresh, unanchored);
        }
        let (signer, body) = cg::open_state(&state, |d| {
            verified
                .iter()
                .find(|(e, _)| &e.device == d)
                .and_then(|(e, _)| {
                    Credential::from_body(&cg::envelope_body(&e.credential).ok()?)
                        .ok()
                        .map(|c| c.signing_pk)
                })
        })?;
        let inviter = un(&inv.peer_account)?;
        let from = (dir.iter())
            .find(|(d, _, _)| *d == hex(&signer))
            .map(|(_, a, _)| a.clone())
            .unwrap_or_default();
        let expected = match &inv.link {
            Some(l) => Self::carry_welcome_by_link(l, &body, &from),
            None => from == hex(&inviter) || Self::carry_welcome_by_admin(&inv, &body, &from),
        };
        if !expected {
            return err("state_signer_not_inviter");
        }
        let wire = GroupWire::Welcome {
            invite_id: id.clone(),
            welcome: hex(&welcome),
            state: hex(&body),
            directory: dir,
            bots,
        };
        let rep = self.group_receive(gctx, Sender::Relationship(rel), wire)?;
        let conv = rep.events.iter().find_map(|e| match e {
            GroupEvent::Joined { conversation_id } => Some(hex(conversation_id)),
            _ => None,
        });
        if conv.is_none() {
            for k in &added_heads {
                self.group_carriage.room_heads.remove(k);
            }
        }
        if let Some(conv) = conv {
            self.group_carriage.rekey(room, &conv);
            for (e, rec) in &verified {
                if e.device[..] != *gctx.engine.device_id() {
                    self.group_carriage.learn_peer(
                        &conv,
                        &e.device,
                        rec,
                        &e.route,
                        &e.credential,
                    )?;
                }
            }
        }
        Ok(rep)
    }
}

/// The verdict of [`AppState::carry_room_head`].
enum RoomHeadVerdict {
    /// Not usable, or nothing to change.
    Ignore,
    /// The first pin of this account in this Room.
    Initial(super::carriage::RoomHead),
    /// A verified extension of the pin held for this Room.
    Advance(super::carriage::RoomHead),
    /// A different state at the pinned generation: the account is pending in this Room.
    Conflict,
}

/// The verdict of [`AppState::carry_trust`].
enum Trust {
    Ok(Credential),
    Hold {
        refresh: Vec<String>,
        unanchored: Vec<String>,
    },
}

/// What a step needs to hold the wrapper it is handling.
struct Held<'a> {
    wrapper: &'a [u8],
    since: Option<u64>,
    now_s: u64,
    room: &'a str,
    large: bool,
}

/// `carry_frame_out` refuses a Welcome or Commit too large for one bucket as `large_frame`: the host then sends it
/// through a BlobStore (ADR-0317).
fn large(e: GroupError) -> GroupError {
    match e {
        GroupError("room_too_large") => GroupError("large_frame"),
        e => e,
    }
}

fn all_bytes(hexes: &[String]) -> Vec<Vec<u8>> {
    hexes.iter().filter_map(|h| unhex(h).ok()).collect()
}

/// The index of a large body: a digest of the outbound wire (local only, never on the wire).
fn large_wire_key(wire: &GroupWire) -> R<String> {
    let j = serde_json::to_vec(wire).map_err(|_| GroupError("record_corrupt"))?;
    Ok(hex(&crate::crypto::sha256(&[b"om-large-out", &j])))
}

/// The `frame-body-recovery` of an outbound recovery Commit (ADR-0367).
fn recovery_body(wire: &GroupWire) -> R<FrameBody> {
    let GroupWire::Recovery {
        signed_binding,
        commit,
        request,
        ..
    } = wire
    else {
        return err("frame_kind_not_wired");
    };
    Ok(FrameBody::Recovery {
        binding: un(signed_binding)?,
        commit: un(commit)?,
        request: un(request)?,
    })
}

/// The `frame-body-migration` of an outbound in-place move (ADR-0330).
fn migration_body(wire: &GroupWire) -> R<FrameBody> {
    let GroupWire::Migration {
        signed_record,
        signed_binding,
        commit,
        ..
    } = wire
    else {
        return err("frame_kind_not_wired");
    };
    Ok(FrameBody::Migration {
        record: un(signed_record)?,
        binding: un(signed_binding)?,
        commit: un(commit)?,
    })
}

#[cfg(test)]
mod room_pin_tests {
    //! ADR-0229 section 1: a Room's account pin belongs to that Room and advances only along a verified descendant.
    use super::*;
    use crate::crypto::rng::insecure_test_rng::InsecureTestRng;
    use crate::crypto::store::Device;

    struct Chain {
        signer_dev: Device,
        states: Vec<Acs>,
        signed: Vec<Vec<u8>>,
        creds: Vec<Vec<u8>>,
    }

    /// A one-controller account: genesis, then each further state adds one messaging device (`n` states in all), or, for
    /// `revoke_last`, revokes the device the previous state added.
    fn chain(rng: &mut InsecureTestRng, dev: Device, n: usize, revoke_last: bool) -> Chain {
        let mut states = vec![dev.acs()];
        let mut signed = vec![control::sign_acs(
            &states[0].body(),
            &[(&dev.device_id, &dev.signer)],
            rng,
        )];
        let mut creds = vec![dev.credential().body()];
        let mut last_added = None;
        for i in 1..n {
            let parent = states.last().unwrap().clone();
            let mut child = parent.clone();
            child.generation = parent.generation + 1;
            child.previous = Some(parent.hash());
            if revoke_last && i == n - 1 {
                let d = last_added.unwrap();
                child.messaging.remove(&d);
                child.revoked.insert(d);
            } else {
                let mut m = Device::new(rng);
                m.account_id = dev.account_id;
                child.messaging.insert(m.device_id);
                child.credentials.push((m.device_id, m.credential().hash()));
                creds.push(m.credential().body());
                last_added = Some(m.device_id);
            }
            signed.push(control::sign_acs(
                &child.body(),
                &[(&dev.device_id, &dev.signer)],
                rng,
            ));
            states.push(child);
        }
        Chain {
            signer_dev: dev,
            states,
            signed,
            creds,
        }
    }

    /// The account head carried for the first `upto` states of `c`.
    fn head_for(c: &Chain, upto: usize, rng: &mut InsecureTestRng) -> cg::AccountHead {
        let tip = &c.states[upto - 1];
        let mut rnd = [0u8; 32];
        rng.fill_bytes(&mut rnd);
        cg::AccountHead {
            account: tip.account_id,
            head: cg::sign_account_head(
                &c.signer_dev.signer,
                &c.signer_dev.device_id,
                &tip.account_id,
                tip.generation,
                &tip.hash(),
                rnd,
            ),
            state: tip.body(),
            credentials: c.creds.clone(),
            chain: c.signed[..upto].to_vec(),
        }
    }

    fn generation_of(rh: &super::super::carriage::RoomHead) -> u64 {
        Acs::from_body(&unhex(&rh.state).unwrap())
            .unwrap()
            .generation
    }

    #[test]
    fn a_device_of_this_account_that_is_not_known_yet_is_waited_for_and_a_revoked_one_refused() {
        use crate::crypto::cbor::{V, encode};
        let mut rng = InsecureTestRng::from_label(b"own-sibling");
        let dev = Device::new(&mut rng);
        let (account, dev_id) = (hex(&dev.account_id), dev.device_id);
        let c = chain(&mut rng, dev, 3, true);
        let knows = |states: usize, creds: usize| AppState {
            acs_chain: c.signed[..states].iter().map(|s| hex(s)).collect(),
            acs_credentials: c.creds[..creds].iter().map(|b| hex(b)).collect(),
            ..AppState::default()
        };
        let signed = |i: usize| encode(&V::M(vec![(1, V::B(c.creds[i].clone()))]));
        // before the news of the new device: nothing is accepted and nothing is lost
        match knows(1, 1).carry_trust("room", &signed(1)) {
            Ok(Trust::Hold { unanchored, .. }) => assert_eq!(unanchored, vec![account]),
            _ => panic!("held until this account's own news comes"),
        }
        assert!(matches!(
            knows(2, 2).carry_trust("room", &signed(1)),
            Ok(Trust::Ok(_))
        ));
        // after the news that it was taken out
        assert!(knows(3, 2).carry_trust("room", &signed(1)).is_err());
        assert!(matches!(
            knows(3, 2).carry_trust("room", &signed(0)),
            Ok(Trust::Ok(cred)) if cred.device_id == dev_id
        ));
    }

    #[test]
    fn a_pin_belongs_to_its_room_and_advances_only_along_its_own_descendants() {
        let mut rng = InsecureTestRng::from_label(b"room-pin");
        let dev = Device::new(&mut rng);
        let id = dev.account_id;
        let c = chain(&mut rng, dev, 3, true);
        let acct = hex(&id);
        let mut app = AppState::default();
        let key = |room: &str| cg::room_head_key(room, &acct);

        // Room A pins generation 2
        let h2 = head_for(&c, 2, &mut rng);
        let RoomHeadVerdict::Initial(rh) = app.carry_room_head("A", &h2) else {
            panic!("initial pin");
        };
        assert_eq!(generation_of(&rh), 2);
        app.group_carriage.room_heads.insert(key("A"), rh);

        // Room B holds nothing: the same account is pending there, and a head establishes its own pin
        assert!(app.group_carriage.room_head("B", &acct).is_none());
        assert!(app.group_heads("B").is_empty());
        assert!(!app.group_heads("A").is_empty());
        assert!(matches!(
            app.carry_room_head("B", &h2),
            RoomHeadVerdict::Initial(_)
        ));

        // the same pinned head again changes nothing; a later revocation advances A's pin only
        assert!(matches!(
            app.carry_room_head("A", &h2),
            RoomHeadVerdict::Ignore
        ));
        let h3 = head_for(&c, 3, &mut rng);
        let RoomHeadVerdict::Advance(rh3) = app.carry_room_head("A", &h3) else {
            panic!("a verified descendant advances the pin");
        };
        assert_eq!(generation_of(&rh3), 3);
        app.group_carriage.room_heads.insert(key("A"), rh3);
        assert!(app.group_carriage.room_head("B", &acct).is_none());

        // a lower tip than the pin changes nothing (monotonic)
        assert!(matches!(
            app.carry_room_head("A", &h2),
            RoomHeadVerdict::Ignore
        ));
    }

    #[test]
    fn an_unrelated_lineage_under_the_same_account_id_is_a_conflict_in_its_room_and_harmless_elsewhere()
     {
        let mut rng = InsecureTestRng::from_label(b"room-pin-conflict");
        let dev = Device::new(&mut rng);
        let id = dev.account_id;
        let honest = chain(&mut rng, dev, 3, false);
        let mut other = Device::new(&mut rng);
        other.account_id = id;
        let forged = chain(&mut rng, other, 3, false);
        let acct = hex(&id);
        let mut app = AppState::default();

        let RoomHeadVerdict::Initial(rh) =
            app.carry_room_head("A", &head_for(&honest, 2, &mut rng))
        else {
            panic!("initial pin");
        };
        app.group_carriage
            .room_heads
            .insert(cg::room_head_key("A", &acct), rh);
        // another Room first sees the copied identifier: it pins its own, A is untouched
        assert!(matches!(
            app.carry_room_head("C", &head_for(&forged, 2, &mut rng)),
            RoomHeadVerdict::Initial(_)
        ));
        assert!(app.group_carriage.room_head("A", &acct).is_some());
        // in A the unrelated tip (a different state at the pinned generation) is a conflict, never an advance
        assert!(matches!(
            app.carry_room_head("A", &head_for(&forged, 3, &mut rng)),
            RoomHeadVerdict::Conflict
        ));
        app.group_carriage
            .room_heads
            .get_mut(&cg::room_head_key("A", &acct))
            .unwrap()
            .conflict = true;
        assert!(
            app.group_carriage.room_head("A", &acct).is_none(),
            "pending"
        );
        assert!(app.group_heads("A").is_empty());
        // and a later genuine descendant does not reopen it
        assert!(matches!(
            app.carry_room_head("A", &head_for(&honest, 3, &mut rng)),
            RoomHeadVerdict::Ignore
        ));
    }

    #[test]
    fn a_pin_moves_with_its_room_when_the_invite_room_becomes_the_room() {
        let mut rng = InsecureTestRng::from_label(b"room-pin-rekey");
        let dev = Device::new(&mut rng);
        let id = dev.account_id;
        let c = chain(&mut rng, dev, 2, false);
        let acct = hex(&id);
        let mut app = AppState::default();
        let RoomHeadVerdict::Initial(rh) =
            app.carry_room_head("invite:1", &head_for(&c, 2, &mut rng))
        else {
            panic!("initial pin");
        };
        app.group_carriage
            .room_heads
            .insert(cg::room_head_key("invite:1", &acct), rh);
        app.group_carriage.rekey("invite:1", "room-hex");
        assert!(app.group_carriage.room_head("room-hex", &acct).is_some());
        assert!(app.group_carriage.room_head("invite:1", &acct).is_none());
    }
}
