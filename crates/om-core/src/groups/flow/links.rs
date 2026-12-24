// SPDX-License-Identifier: MPL-2.0
//! Group links (ADR-0373), the part that needs the group: making and ending one, the admins who help to answer it, the
//! people who ask, and this person's own requests to join. The introduction service side is `flows/group_links.rs`.

use super::readd::SLOW_MS;
use super::*;
use crate::groups::Invite;
use crate::groups::carry::{LinkAskDone, invite_room, release_hashes};
use crate::groups::link::{self, LinkText, MAX_SERVERS, MAX_SERVICE};
use crate::groups::member_invite::{CONSENT_S, InviteConsent, consent_current};
use crate::groups::mls::CryptoEnv;
use crate::state::{Hex, SecretHex};

/// Links one device answers (each costs its Beacon requests every day).
const MAX_ANSWERED_LINKS: usize = 8;
/// People one link may have waiting on one device.
const MAX_WAITING_PER_LINK: usize = 32;
/// Requests that arrived and are not looked at yet.
pub(crate) const MAX_ASKS: usize = 64;
/// How long a request waits for the proof of a member (as a held frame does).
const ASK_KEEP_MS: u64 = 24 * 60 * 60 * 1000;
const MINUTE_MS: u64 = 60 * 1000;
/// This person's device makes a new KeyPackage when the one it offers is this old.
const RELEASE_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// One device that answers a link: whose it is, and the introduction service it reads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkServer {
    pub account: Hex,
    pub device: Hex,
    pub service: String,
}

/// A link this device answers, or has asked to help answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupLinkRec {
    pub join_ref: Hex,
    pub conversation_id: Hex,
    /// The group's name as the link's maker wrote it.
    pub name: String,
    pub expires_s: u64,
    /// The group's crypto profile, which a requester makes their KeyPackage for.
    pub profile: u64,
    /// The seed of the link's signing identity; absent while this device waits for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(in crate::groups) seed: Option<SecretHex>,
    /// Everyone who answers it, the issuer's device first.
    pub servers: Vec<LinkServer>,
    /// This device's place in `servers`.
    pub place: usize,
    /// The group's state holds the link: only then is it answered.
    #[serde(default)]
    pub live: bool,
    /// When this device noticed that the link must end, and when it next does something about the link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub over_since_ms: Option<u64>,
    #[serde(default)]
    pub next_ms: u64,
}

impl GroupLinkRec {
    pub(crate) fn seed(&self) -> R<Option<zeroize::Zeroizing<[u8; 32]>>> {
        let read = |s: &SecretHex| {
            let raw = zeroize::Zeroizing::new(un(s)?);
            let seed = <[u8; 32]>::try_from(raw.as_slice());
            seed.map(zeroize::Zeroizing::new)
                .map_err(|_| GroupError("record_corrupt"))
        };
        self.seed.as_ref().map(read).transpose()
    }

    /// What a person shares.
    fn text(&self) -> Option<String> {
        let seed = self.seed().ok()??;
        let join_ref = un(&self.join_ref).ok()?;
        let key_digest = crate::intro::key_digest(&link::signer(&seed, &join_ref).ok()?.public());
        let link = LinkText {
            join_ref,
            key_digest,
            services: self.servers.iter().map(|s| s.service.clone()).collect(),
            name: self.name.clone(),
            expires_s: self.expires_s,
            profile: self.profile,
        };
        Some(link.to_text())
    }
}

/// A request to join as it came out of the introduction service, opened but not yet looked at.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkAsk {
    pub join_ref: Hex,
    /// `ext-group-link-request`.
    pub request: Hex,
    /// The name the person gives themselves.
    pub name: String,
    pub since_ms: u64,
    pub next_ms: u64,
    /// Contacts whose devices are asked for a proof first.
    #[serde(default)]
    pub wants: Vec<String>,
}

/// On a request of this person: the link they opened, and how far asking got.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkJoin {
    pub join_ref: Hex,
    pub key_digest: Hex,
    pub services: Vec<String>,
    pub expires_s: u64,
    /// When the KeyPackage was made.
    pub released_ms: u64,
    /// Requests that reached a service, and which service is asked next, when.
    pub asks: u32,
    pub turn: u32,
    pub next_ms: u64,
    /// The link was found ended.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ended: bool,
}

impl LinkJoin {
    /// The place of the service whose turn it is.
    pub(crate) fn next_service(&self) -> usize {
        self.turn as usize % self.services.len().max(1)
    }
}

/// On an admin's device: the link somebody asked through, and what they call themselves.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViaLink {
    pub join_ref: Hex,
    pub name: String,
}

/// A link of the group, for its page.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkView {
    pub join_ref: String,
    pub issuer: String,
    pub issuer_display: Option<String>,
    /// Made by the person using this device.
    pub mine: bool,
    /// Seconds.
    pub expires_at: u64,
    pub max_uses: Option<u64>,
    pub uses: u64,
    /// What to share, on a device that answers the link, once its Beacon has the link and whoever opens it is answered.
    pub text: Option<String>,
    /// Not in the group's state yet.
    pub pending: bool,
    pub can_end: bool,
    /// This person may offer to help answer it.
    pub can_help: bool,
    /// They did, and the maker's device has not answered.
    pub help_asked: bool,
    /// The accounts whose Beacons answer it, as far as this device knows.
    pub answered_by: Vec<String>,
}

/// What a link says to whoever opens it, read on this device alone.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreview {
    pub name: String,
    pub expires_at: u64,
    pub state: LinkState,
    /// The group, for someone who is in it, and the request, for someone who asked.
    pub conversation_id: Option<String>,
    pub invite_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkState {
    Open,
    Expired,
    AlreadyMember,
    Asked,
}

/// What a link on this device needs now.
enum Act {
    Nothing,
    /// The link is gone, or this person may not answer it any more.
    Drop,
    /// It must end; other devices come first.
    Note,
    End,
    /// Ask the maker's device for the key.
    Ask,
}

impl AppState {
    // ---- the group's links -----------------------------------------------------------------------------------------

    /// Make a link (ADR-0373 section 1). In a group without links, new people need an admin's yes from then on.
    pub(super) fn group_link_create(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        name: &str,
        expires: u64,
        max_uses: Option<u64>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_state(conv)?;
        self.group_link_may_answer(ctx, &g)?;
        if !(g.capabilities_of(&Principal::account(ctx.my_account.clone()))).contains("room.invite")
        {
            return err("not_authorized");
        }
        end_ok(Some(expires), ctx.now_ms)?;
        if max_uses == Some(0) {
            return err("bad_limit");
        }
        let name = link::clean_name(name).ok_or(GroupError("bad_name"))?;
        let mut seed = zeroize::Zeroizing::new([0u8; 32]);
        ctx.rng.fill_bytes(&mut *seed);
        let join_ref = h(&rand16(ctx.rng));
        self.group_links.insert(
            join_ref.clone(),
            GroupLinkRec {
                join_ref: join_ref.clone(),
                conversation_id: h(conv),
                name,
                expires_s: expires,
                profile: mls(ctx.engine.group_profile(&self.group_mls_id(conv)?))?,
                seed: Some(h(&*seed).into()),
                servers: vec![my_server(ctx)?],
                place: 0,
                live: false,
                over_since_ms: None,
                next_ms: 0,
            },
        );
        let setting = Setting::LinkIssue {
            join_ref: join_ref.clone(),
            issuer: h(&ctx.my_account),
            expires,
            max_uses,
        };
        self.group_room_setting(ctx, conv, setting, false, rep)?;
        rep.events.push(GroupEvent::LinkMade {
            conversation_id: conv.to_vec(),
            join_ref,
        });
        Ok(())
    }

    /// End a link: its maker, or anyone who may let people in.
    pub(super) fn group_link_end(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        join_ref: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_state(conv)?;
        let me = Principal::account(ctx.my_account.clone());
        let held = find_link(&g, join_ref);
        let mine =
            |s: &Setting| matches!(s, Setting::LinkIssue { join_ref: r, .. } if r == join_ref);
        let queue = self.group_room_queue.entry(h(conv)).or_default();
        let queued = queue.iter().any(mine);
        if held.is_none() && !queued {
            return err("link_unknown");
        }
        let own = queued || held.is_some_and(|l| l.issuer == me);
        if !own && !g.capabilities_of(&me).contains(CAP_ADMIT) {
            return err("not_authorized");
        }
        queue.retain(|s| !mine(s));
        self.group_link_revoke(ctx, conv, join_ref, rep)?;
        if held.is_none() {
            self.group_links.remove(join_ref);
        }
        Ok(())
    }

    /// Queue the end of a link behind whatever Commit is open.
    fn group_link_revoke(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        join_ref: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let end = Setting::LinkRevoke {
            join_ref: join_ref.into(),
        };
        let queue = self.group_room_queue.entry(h(conv)).or_default();
        if !queue.contains(&end) {
            queue.push(end);
        }
        self.group_room_advance(ctx, conv, rep)
    }

    /// This person offers to help answer another admin's link: their Beacon's address goes into it.
    pub(super) fn group_link_help(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        join_ref: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_state(conv)?;
        let l = find_link(&g, join_ref).ok_or(GroupError("link_unknown"))?;
        if l.issuer.id == ctx.my_account || self.group_links.contains_key(join_ref) {
            return err("already_answering");
        }
        self.group_link_may_answer(ctx, &g)?;
        let rec = GroupLinkRec {
            join_ref: join_ref.into(),
            conversation_id: h(conv),
            name: String::new(),
            expires_s: l.expiry,
            profile: mls(ctx.engine.group_profile(&self.group_mls_id(conv)?))?,
            seed: None,
            servers: vec![my_server(ctx)?],
            place: 0,
            live: true,
            over_since_ms: None,
            next_ms: 0,
        };
        self.group_links.insert(join_ref.into(), rec);
        self.group_link_ask_key(ctx, join_ref, rep)
    }

    /// Whether this device can answer a link of `g` at all.
    fn group_link_may_answer(&self, ctx: &GroupCtx<'_>, g: &GroupState) -> R<()> {
        let me = Principal::account(ctx.my_account.clone());
        let conv = h(&g.conversation_id);
        if !g.capabilities_of(&me).contains(CAP_ADMIT) || self.group_leaving.contains(&conv) {
            return err("not_authorized");
        }
        if has_automated(g) {
            return err("room_has_service_member");
        }
        if self.group_links.len() >= MAX_ANSWERED_LINKS {
            return err("too_many_links");
        }
        match self.carry_proofs_missing(&conv, ctx.engine.device_id()) {
            Err(GroupError("no_controller_head")) => err("no_controller_head"),
            _ => Ok(()),
        }
    }

    fn group_link_ask_key(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        join_ref: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let rec = self.group_links[join_ref].clone();
        let conv = un(&rec.conversation_id)?;
        let g = self.group_state(&conv)?;
        let l = find_link(&g, join_ref).ok_or(GroupError("link_unknown"))?;
        // Which of the maker's devices holds the key is not known here: the others drop it.
        for (device, r) in self.group_dir(&conv) {
            if r.account == h(&l.issuer.id) {
                let wire = self.carry_link_share(ctx, &rec, &device, &rec.servers, false)?;
                rep.out.push(to_device(&r.account, &device, wire)?);
            }
        }
        let rec = self.group_links.get_mut(join_ref).expect("found");
        rec.next_ms = ctx.now_ms.saturating_add(SLOW_MS);
        Ok(())
    }

    /// On the maker's device: `asks` offers to help. Everyone who answers learns the new list.
    pub(in crate::groups) fn group_link_helper_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        room: &str,
        join_ref: &str,
        asks: LinkServer,
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_state(&un(room)?)?;
        let mut rec = (self.group_links.get(join_ref).cloned())
            .filter(|l| l.seed.is_some() && l.place == 0 && l.conversation_id == room)
            .ok_or(GroupError("link_unknown"))?;
        find_link(&g, join_ref)
            .filter(|l| l.issuer.id == ctx.my_account)
            .ok_or(GroupError("link_unknown"))?;
        if !admits(&g, &asks.account) || asks.service.len() > MAX_SERVICE {
            return err("not_authorized");
        }
        if !rec.servers.contains(&asks) {
            // One device for each person: another device of theirs is not a second admin.
            if rec.servers.len() >= MAX_SERVERS
                || rec.servers.iter().any(|s| s.account == asks.account)
            {
                return err("too_many_helpers");
            }
            rec.servers.push(asks);
            self.group_links.insert(join_ref.into(), rec.clone());
        }
        for s in &rec.servers[1..] {
            let wire = self.carry_link_share(ctx, &rec, &s.device, &rec.servers, true)?;
            rep.out.push(to_device(&s.account, &s.device, wire)?);
        }
        Ok(())
    }

    /// On a helper's device: the maker's device gives the key and the list. Only for a link this person offered to help
    /// with, and only from a device of the account that issued it.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::groups) fn group_link_key_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        room: &str,
        join_ref: &str,
        from: &LinkServer,
        servers: Vec<LinkServer>,
        seed: &[u8; 32],
        name: &str,
    ) -> R<()> {
        let g = self.group_state(&un(room)?)?;
        let l = find_link(&g, join_ref).ok_or(GroupError("link_unknown"))?;
        let rec = (self.group_links.get_mut(join_ref))
            .filter(|r| r.conversation_id == room && l.issuer.id != ctx.my_account)
            .ok_or(GroupError("link_unknown"))?;
        let me = h(ctx.engine.device_id());
        let place = servers.iter().position(|s| s.device == me);
        let own = place.map(|p| &servers[p]);
        let maker =
            (servers.first()).is_some_and(|s| s.account == from.account && s.device == from.device);
        if from.account != h(&l.issuer.id) || !maker || own.is_none() {
            return err("not_authorized");
        }
        // Our own entry is what we offered, and a key once given does not change.
        let ours = rec.servers.iter().find(|s| s.device == me);
        let same = (rec.seed.as_deref()).is_none_or(|s| *s == *h(seed));
        if own != ours || !same || place == Some(0) {
            return err("link_share_mismatch");
        }
        rec.name = link::clean_name(name).ok_or(GroupError("malformed"))?;
        rec.seed = Some(h(seed).into());
        rec.place = place.unwrap_or_default();
        rec.servers = servers;
        rec.live = true;
        Ok(())
    }

    /// The group's state changed: links that are in it are answered, those that are not are dropped with everyone who
    /// waits through them.
    pub(super) fn group_links_after(&mut self, conv: &[u8], after: &GroupState) {
        let key = h(conv);
        let here = |join_ref: &String| find_link(after, join_ref).is_some();
        let queued = self.group_links_queued(&key);
        (self.group_link_ends).retain(|r, (room, _)| *room != key || here(r));
        self.group_links.retain(|r, l| {
            if l.conversation_id != key {
                return true;
            }
            l.live = here(r);
            l.live || queued.contains(r)
        });
        self.group_link_in
            .retain(|a| self.group_links.contains_key(&a.join_ref));
        let gone: Vec<String> = (self.group_invites.values())
            .filter(|i| {
                i.conversation_id == key
                    && i.intent_id.is_none()
                    && matches!(i.state, InviteState::Accepted | InviteState::Declined)
                    && i.via_link.as_ref().is_some_and(|v| !here(&v.join_ref))
            })
            .map(|i| i.id.clone())
            .collect();
        for id in gone {
            self.group_member_invite_forget(&id, false);
        }
    }

    /// A revoked device of `account` was taken out of the group. Which of its devices made a link only that device and the
    /// helpers know, so a device that does not answer the link ends it: the account's others, or, if it has none left, the
    /// admins', one after the other.
    pub(super) fn group_links_lose_device(
        &mut self,
        ctx: &GroupCtx<'_>,
        conv: &[u8],
        account: &str,
    ) {
        let Ok(g) = self.group_state(conv) else {
            return;
        };
        let dir = self.group_dir(conv);
        let left = dir.values().any(|r| r.account == account);
        let me = h(ctx.engine.device_id());
        let turn = (dir.iter())
            .filter(|(_, r)| {
                if left {
                    r.account == account
                } else {
                    admits(&g, &r.account)
                }
            })
            .position(|(d, _)| *d == me);
        let Some(turn) = turn else {
            return;
        };
        let at = ctx.now_ms.saturating_add(turn as u64 * MINUTE_MS);
        for l in g.invites.iter().filter(|l| h(&l.issuer.id) == account) {
            let join_ref = h(&l.join_ref);
            if !self.group_links.contains_key(&join_ref) {
                self.group_link_ends.insert(join_ref, (h(conv), at));
            }
        }
    }

    /// The group moved to another profile: a link's text says which KeyPackage a person makes.
    pub(super) fn group_links_profile(&mut self, ctx: &GroupCtx<'_>, conv: &[u8]) -> R<()> {
        let profile = mls(ctx.engine.group_profile(&self.group_mls_id(conv)?))?;
        let key = h(conv);
        for l in (self.group_links.values_mut()).filter(|l| l.conversation_id == key) {
            l.profile = profile;
        }
        Ok(())
    }

    /// Links of this device that are still to come into the group's state: queued, or asked for again after a branch that
    /// did not count (ADR-0367).
    fn group_links_queued(&self, conv: &str) -> Vec<String> {
        let queue =
            (self.group_room_queue.get(conv).into_iter().flatten()).filter_map(|s| match s {
                Setting::LinkIssue { join_ref, .. } => Some(join_ref.clone()),
                _ => None,
            });
        let again = (self.group_past.get(conv).into_iter())
            .flat_map(|p| &p.again)
            .filter_map(|(_, body)| {
                let i = Intent::decode(&un(body).ok()?).ok()?;
                if i.operation != op::INVITE_LINK_ISSUE {
                    return None;
                }
                Some(h(&Invite::parse(i.args.get(0)?).ok()?.join_ref))
            });
        queue.chain(again).collect()
    }

    // ---- what is due -----------------------------------------------------------------------------------------------

    fn group_link_act(&self, rec: &GroupLinkRec, now_ms: u64) -> Act {
        let Some(g) = (self.groups.get(&rec.conversation_id)).and_then(|g| g.open().ok()) else {
            return Act::Drop;
        };
        let Some(l) = find_link(&g, &rec.join_ref) else {
            let queued = self.group_links_queued(&rec.conversation_id);
            return if queued.contains(&rec.join_ref) {
                Act::Nothing
            } else {
                Act::Drop
            };
        };
        let Some(me) = rec.servers.get(rec.place) else {
            return Act::Drop;
        };
        let mine = h(&l.issuer.id) == me.account;
        if !mine && !admits(&g, &me.account) {
            return Act::Drop;
        }
        if rec.seed.is_none() {
            return if rec.next_ms <= now_ms {
                Act::Ask
            } else {
                Act::Nothing
            };
        }
        let over = l.expiry <= now_ms / 1000
            || l.max_uses.is_some_and(|m| l.uses >= m)
            || rec.servers.iter().any(|s| !admits(&g, &s.account))
            // One of the devices that hold the key was revoked and taken out of the group.
            || (self.group_devices.get(&rec.conversation_id))
                .is_some_and(|all| rec.servers.iter().any(|s| !all.contains_key(&s.device)));
        let turn = rec.place as u64 * MINUTE_MS;
        match (over, rec.over_since_ms) {
            (false, None) => Act::Nothing,
            // Somebody was made an admin again before anyone ended it.
            (false, Some(_)) | (true, None) => Act::Note,
            (true, Some(t)) if t + turn <= now_ms && rec.next_ms <= now_ms => Act::End,
            (true, Some(_)) => Act::Nothing,
        }
    }

    pub(super) fn group_links_due(&self, now_ms: u64) -> bool {
        self.group_link_in.iter().any(|a| a.next_ms <= now_ms)
            || (self.group_links.values())
                .any(|l| !matches!(self.group_link_act(l, now_ms), Act::Nothing))
            || (self.group_link_ends.values()).any(|(_, at)| *at <= now_ms)
            || (self.group_invites.values()).any(|i| join_due(i, now_ms))
    }

    /// Everything due about links, each on its own: what fails changes nothing else.
    pub(super) fn group_links_step(&mut self, ctx: &mut GroupCtx<'_>) -> R<Vec<GroupReply>> {
        let mut all = vec![];
        for (join_ref, rec) in self.group_links.clone() {
            let act = self.group_link_act(&rec, ctx.now_ms);
            if matches!(act, Act::Nothing) {
                continue;
            }
            let done = self.group_tried(ctx, |s, ctx, rep| {
                let over = rec.over_since_ms;
                match act {
                    Act::Nothing => {}
                    Act::Drop => {
                        s.group_links.remove(&join_ref);
                        s.group_link_in.retain(|a| a.join_ref != join_ref);
                    }
                    Act::Note => {
                        let l = s.group_links.get_mut(&join_ref).expect("listed");
                        l.over_since_ms = over.is_none().then_some(ctx.now_ms);
                        l.next_ms = 0;
                    }
                    Act::End => {
                        let conv = un(&rec.conversation_id)?;
                        s.group_link_revoke(ctx, &conv, &join_ref, rep)?;
                        if let Some(l) = s.group_links.get_mut(&join_ref) {
                            l.next_ms = ctx.now_ms.saturating_add(MINUTE_MS);
                        }
                    }
                    Act::Ask => s.group_link_ask_key(ctx, &join_ref, rep)?,
                }
                Ok(())
            })?;
            match done {
                Ok(rep) => all.push(rep),
                Err(_) => {
                    if let Some(l) = self.group_links.get_mut(&join_ref) {
                        l.next_ms = ctx.now_ms.saturating_add(MINUTE_MS);
                    }
                }
            }
        }
        for (join_ref, (room, at)) in self.group_link_ends.clone() {
            if at > ctx.now_ms {
                continue;
            }
            let conv = un(&room)?;
            if (self.group_state(&conv)).is_ok_and(|g| find_link(&g, &join_ref).is_none()) {
                self.group_link_ends.remove(&join_ref);
                continue;
            }
            let next = (room, ctx.now_ms.saturating_add(MINUTE_MS));
            self.group_link_ends.insert(join_ref.clone(), next);
            let done = self.group_tried(ctx, |s, ctx, rep| {
                s.group_link_revoke(ctx, &conv, &join_ref, rep)
            })?;
            all.extend(done.ok());
        }
        let waiting = std::mem::take(&mut self.group_link_in);
        for mut ask in waiting {
            if ask.next_ms > ctx.now_ms {
                self.group_link_in.push(ask);
                continue;
            }
            let mut wants = None;
            let done = self.group_tried(ctx, |s, ctx, rep| {
                match s.carry_link_request_in(ctx, &ask)? {
                    LinkAskDone::Taken(r) => *rep = r,
                    LinkAskDone::Wait(w) => {
                        wants = Some(w);
                        return err("account_head_missing");
                    }
                }
                Ok(())
            })?;
            match (done, wants) {
                (Ok(rep), _) => all.push(rep),
                (Err(_), Some(w)) if ask.since_ms + ASK_KEEP_MS > ctx.now_ms => {
                    ask.wants = w;
                    ask.next_ms = ctx.now_ms.saturating_add(MINUTE_MS);
                    self.group_link_in.push(ask);
                    all.push(GroupReply {
                        events: vec![GroupEvent::Held("account_head_missing")],
                        out: vec![],
                    });
                }
                (Err(e), _) => all.push(GroupReply {
                    events: vec![GroupEvent::Dropped(e.0)],
                    out: vec![],
                }),
            }
        }
        let joins: Vec<String> = (self.group_invites.values())
            .filter(|i| join_due(i, ctx.now_ms))
            .map(|i| i.id.clone())
            .collect();
        for id in joins {
            let done = self.group_tried(ctx, |s, ctx, _| s.group_link_join_step(ctx, &id))?;
            if done.is_err()
                && let Some(l) = (self.group_invites.get_mut(&id)).and_then(|i| i.link.as_mut())
            {
                // tried again in a minute
                l.released_ms = (ctx.now_ms + MINUTE_MS).saturating_sub(RELEASE_MS);
            }
        }
        Ok(all)
    }

    /// Run `f` with its frames queued, or not at all.
    fn group_tried(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        f: impl FnOnce(&mut Self, &mut GroupCtx<'_>, &mut GroupReply) -> R<()>,
    ) -> R<R<GroupReply>> {
        let mut trial = self.clone();
        let snapshot = zeroize::Zeroizing::new(ctx.engine.snapshot());
        let mut rep = GroupReply::default();
        let done = f(&mut trial, ctx, &mut rep)
            .and_then(|()| trial.carry_outbox_add(&rep, ctx.now_ms / 1000));
        Ok(match done {
            Ok(()) => {
                *self = trial;
                Ok(rep)
            }
            Err(e) => {
                mls(ctx.engine.restore_snapshot(&snapshot))?;
                Err(e)
            }
        })
    }

    // ---- people who ask --------------------------------------------------------------------------------------------

    /// Whether `who` may be let in through the link now, as far as the group and this person decide it.
    pub(in crate::groups) fn group_link_may_ask(
        &self,
        ctx: &GroupCtx<'_>,
        conv: &[u8],
        join_ref: &str,
        who: &Principal,
    ) -> R<()> {
        let g = self.group_state(conv)?;
        link_open(&g, join_ref, ctx.now_ms / 1000)?;
        let me = Principal::account(ctx.my_account.clone());
        if !g.capabilities_of(&me).contains(CAP_ADMIT) || self.group_leaving.contains(&h(conv)) {
            return err("not_authorized");
        }
        if g.member(who).is_some() {
            return err("already_member");
        }
        if g.moderation().banned(who) {
            return err("banned");
        }
        let account = h(&who.id);
        if (self.relationships.values()).any(|r| r.peer_account_id == account && r.blocked) {
            return err("blocked_contact");
        }
        Ok(())
    }

    /// A verified request: let the person in, or keep it until this person or the group's next Commit decides.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::groups) fn group_link_request_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rec: &GroupLinkRec,
        ask: &LinkAsk,
        id: &str,
        who: &Principal,
        consent: &[u8],
        releases: Vec<DeviceRelease>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let given_at = InviteConsent::given(consent).ok_or(GroupError("malformed"))?;
        let (key, peer) = (h(conv), h(&who.id));
        let g = self.group_state(conv)?;
        let l = find_link(&g, &rec.join_ref).ok_or(GroupError("link_unknown"))?;
        let via =
            |i: &GroupInviteRec| (i.via_link.as_ref()).is_some_and(|v| v.join_ref == rec.join_ref);
        let mut approved = false;
        if let Some(i) = self.group_invites.get(id) {
            if i.conversation_id != key || i.peer_account != peer || !via(i) {
                return err("invite_refused");
            }
            // A yes lets a person in once: a request that was used up needs a new one.
            approved = i.approved && i.state == InviteState::Accepted;
        }
        let theirs: Vec<(String, InviteState, bool, bool)> = (self.group_invites.values())
            .filter(|i| {
                i.dir == InviteDir::Outgoing && i.conversation_id == key && i.peer_account == peer
            })
            .map(|i| (i.id.clone(), i.state, via(i), i.given_at > Some(given_at)))
            .collect();
        for (old, state, same, newer) in theirs {
            match state {
                // This admin said no to this person: asking again, also anew, changes nothing.
                InviteState::Declined if same => return err("declined"),
                InviteState::Admitting => return err("already_admitting"),
                // An earlier request that arrives late does not take the place of the newer one.
                InviteState::Accepted if same && newer => return err("older_request"),
                // They withdrew the earlier request and ask anew.
                InviteState::Accepted if same && old != id => {
                    self.group_member_invite_forget(&old, true); // the pin stays: this request needs it
                }
                InviteState::Accepted if !same => return err("already_invited"),
                _ => {}
            }
        }
        let waiting = (self.group_invites.values())
            .filter(|i| i.id != id && i.state == InviteState::Accepted && via(i))
            .count();
        if waiting >= MAX_WAITING_PER_LINK {
            return err("too_many_waiting");
        }
        let inv = GroupInviteRec {
            id: id.into(),
            conversation_id: key,
            group_name: g.profile.name.clone(),
            dir: InviteDir::Outgoing,
            state: InviteState::Accepted,
            relationship_id: String::new(),
            peer_account: peer,
            releases,
            intent_id: None,
            created_ms: ask.since_ms,
            rejoin: None,
            approved,
            profile: rec.profile,
            offer: None,
            consent: Some(h(consent)),
            given_at: Some(given_at),
            ask: None,
            invited_by: Some(h(&l.issuer.id)),
            link: None,
            via_link: Some(ViaLink {
                join_ref: rec.join_ref.clone(),
                name: ask.name.clone(),
            }),
            own_device: None,
        };
        self.group_member_invite_current(&inv, &g, ctx.now_ms / 1000)?;
        self.group_invites.insert(id.into(), inv);
        if let Err(x) = self.group_admit(ctx, id, rep) {
            if !super::member_invite::passes(x.0) {
                return Err(x);
            }
            rep.events.push(GroupEvent::AdmitBlocked {
                invite_id: id.into(),
                reason: x.0,
            });
        }
        Ok(())
    }

    /// Whether a person waits for an admin's yes: where the group asks for one, and, through a link, wherever this device
    /// has seen them taken out before (ADR-0373 section 6).
    pub(super) fn group_needs_yes(&self, inv: &GroupInviteRec, g: &GroupState) -> bool {
        if inv.rejoin.is_some() || inv.approved {
            return false;
        }
        if inv.own_device.is_some() {
            // A member's further device (ADR-0380), asked for by the member.
            return inv.invited_by.is_some()
                && g.policy.new_device_policy == crate::groups::own_device::ADMIN_APPROVAL;
        }
        g.policy.join_rule == 2
            || (inv.via_link.is_some()
                && (self
                    .group_member_log
                    .get(&inv.conversation_id)
                    .into_iter()
                    .flatten())
                .flat_map(|n| &n.changes)
                .any(|c| c.field == "member_removed" && c.from == inv.peer_account))
    }

    // ---- this person asks ------------------------------------------------------------------------------------------

    pub(crate) fn group_link_preview(&self, text: &str, now_ms: u64) -> R<LinkPreview> {
        let l = LinkText::parse(text)?;
        let join_ref = h(&l.join_ref);
        let group = self.group_with_link(&join_ref);
        let asked = self.group_link_asked(&join_ref);
        let state = if group.is_some() {
            LinkState::AlreadyMember
        } else if asked.is_some() {
            LinkState::Asked
        } else if l.expires_s <= now_ms / 1000 {
            LinkState::Expired
        } else {
            LinkState::Open
        };
        Ok(LinkPreview {
            name: l.name,
            expires_at: l.expires_s,
            state,
            conversation_id: group,
            invite_id: asked,
        })
    }

    fn group_with_link(&self, join_ref: &str) -> Option<String> {
        (self.groups.iter())
            .find(|(_, g)| (g.open()).is_ok_and(|g| find_link(&g, join_ref).is_some()))
            .map(|(conv, _)| conv.clone())
    }

    fn group_link_asked(&self, join_ref: &str) -> Option<String> {
        (self.group_invites.values())
            .find(|i| {
                i.dir == InviteDir::Incoming
                    && i.state == InviteState::Accepted
                    && i.link.as_ref().is_some_and(|l| l.join_ref == join_ref)
            })
            .map(|i| i.id.clone())
    }

    /// The person opened a link and asks to join. Nothing is sent before this.
    pub(super) fn group_link_join(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        text: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let l = LinkText::parse(text)?;
        let join_ref = h(&l.join_ref);
        if l.expires_s <= ctx.now_ms / 1000 {
            return err("link_expired");
        }
        if self.group_with_link(&join_ref).is_some() {
            return err("already_member");
        }
        if self.group_link_asked(&join_ref).is_some() {
            return err("already_asked");
        }
        if crate::groups::migration::registry_pins(l.profile).is_none() {
            return err("profile_unsupported");
        }
        let open = (self.group_invites.values())
            .filter(|i| i.link.is_some() && i.state == InviteState::Accepted)
            .count();
        if open >= MAX_OPEN_INCOMING {
            return err("too_many_waiting");
        }
        let tip = self.carry_own_tip()?;
        let control = tip.control.iter().any(|d| d[..] == *ctx.engine.device_id());
        if !control && self.carry_cached_own_head().is_none() {
            return err("no_controller_head");
        }
        // An earlier request through this link that is over makes room for this one.
        let over: Vec<String> = (self.group_invites.values())
            .filter(|i| i.link.as_ref().is_some_and(|x| x.join_ref == join_ref))
            .filter(|i| i.state != InviteState::Done)
            .map(|i| i.id.clone())
            .collect();
        for id in over {
            self.group_link_forget_join(&id, ctx.now_ms / 1000);
        }
        let id = h(&rand16(ctx.rng));
        let mut inv = GroupInviteRec {
            id: id.clone(),
            conversation_id: String::new(),
            group_name: l.name,
            dir: InviteDir::Incoming,
            state: InviteState::Accepted,
            relationship_id: String::new(),
            peer_account: String::new(),
            releases: vec![],
            intent_id: None,
            created_ms: ctx.now_ms,
            rejoin: None,
            approved: false,
            profile: l.profile,
            offer: None,
            consent: None,
            given_at: Some(ctx.now_ms / 1000),
            ask: None,
            invited_by: None,
            link: Some(LinkJoin {
                join_ref,
                key_digest: h(&l.key_digest),
                services: l.services,
                expires_s: l.expires_s,
                released_ms: 0,
                asks: 0,
                turn: 0,
                next_ms: ctx.now_ms,
                ended: false,
            }),
            via_link: None,
            own_device: None,
        };
        self.group_link_release(ctx, &mut inv)?;
        self.group_invites.insert(id.clone(), inv);
        rep.events.push(GroupEvent::LinkAsked { invite_id: id });
        Ok(())
    }

    /// A KeyPackage for the request, and the signed yes that covers it. A new one still says when the person said yes.
    fn group_link_release(&mut self, ctx: &mut GroupCtx<'_>, inv: &mut GroupInviteRec) -> R<()> {
        let given_at = inv.given_at.ok_or(GroupError("record_corrupt"))?;
        let l = inv.link.as_mut().ok_or(GroupError("record_corrupt"))?;
        let id32 = |x: &[u8]| <[u8; 32]>::try_from(x).map_err(|_| GroupError("record_corrupt"));
        let env = &mut CryptoEnv {
            rng: &mut *ctx.rng,
            now_ms: ctx.now_ms,
        };
        let kp = mls(ctx.engine.key_package_for(env, inv.profile))?;
        inv.releases = vec![DeviceRelease {
            device: h(ctx.engine.device_id()),
            key_package: h(&kp.bytes),
            pk: h(&ctx.signer.public()),
        }];
        self.group_crypto_save(&*ctx.engine);
        let consent = InviteConsent {
            offer: link::target(&un(&l.join_ref)?, &id32(&un(&l.key_digest)?)?),
            account: id32(&ctx.my_account)?,
            key_packages: release_hashes(&inv.releases)?,
            given_at,
        };
        let device =
            (ctx.engine.device_id().try_into()).map_err(|_| GroupError("record_corrupt"))?;
        let mut rnd = [0u8; 32];
        ctx.rng.fill_bytes(&mut rnd);
        inv.consent = Some(h(&consent.sign(ctx.signer, &device, rnd)?));
        l.released_ms = ctx.now_ms;
        Ok(())
    }

    fn group_link_join_step(&mut self, ctx: &mut GroupCtx<'_>, id: &str) -> R<()> {
        let mut inv = self.group_invites[id].clone();
        let over = |t: u64| !consent_current(t, ctx.now_ms / 1000);
        if inv.state != InviteState::Accepted {
            self.group_link_forget_join(id, ctx.now_ms / 1000);
        } else if inv.given_at.is_none_or(over) {
            self.group_link_over(id, false);
        } else {
            self.group_link_release(ctx, &mut inv)?;
            self.group_invites.insert(id.into(), inv);
        }
        Ok(())
    }

    /// A request of this person is over: the link has ended, or nobody answered in time. It stays listed so that they
    /// see it.
    pub(crate) fn group_link_over(&mut self, id: &str, ended: bool) {
        if let Some(i) = self.group_invites.get_mut(id)
            && let Some(l) = &mut i.link
        {
            i.state = InviteState::Expired;
            l.ended = ended;
        }
    }

    /// Withdraw a request, or take one that is over from the list. A Welcome that still comes is refused.
    pub(super) fn group_link_cancel(&mut self, id: &str, now_s: u64) -> R<()> {
        let known = (self.group_invites.get(id))
            .is_some_and(|i| i.link.is_some() && i.state != InviteState::Done);
        if !known {
            return err("unknown_invite");
        }
        self.group_link_forget_join(id, now_s);
        Ok(())
    }

    fn group_link_forget_join(&mut self, id: &str, now_s: u64) {
        self.group_invites.remove(id);
        self.group_carriage.retire_room(&invite_room(id), now_s);
    }

    // ---- views -----------------------------------------------------------------------------------------------------

    /// Whether the introduction service knows the link: a person who opens it before that is told that it has ended.
    fn group_link_opened(&self, join_ref: &str) -> bool {
        use crate::state::Purpose;
        let op = crate::flows::link_op(join_ref);
        (self.invites.get(&op)).is_some_and(|i| {
            i.previous_ticket.is_some()
                || !(self.outbox.iter()).any(
                    |e| matches!(&e.purpose, Purpose::PutInvite { operation_id } if *operation_id == op),
                )
        })
    }

    pub(super) fn group_link_views(&self, g: &GroupState, me: &str) -> Vec<LinkView> {
        let admin = admits(g, me);
        let view = |l: &Invite, pending: bool| {
            let (join_ref, issuer) = (h(&l.join_ref), h(&l.issuer.id));
            let rec = self.group_links.get(&join_ref);
            let mine = issuer == me;
            LinkView {
                issuer_display: self.group_contact_name(&issuer),
                mine,
                expires_at: l.expiry,
                max_uses: l.max_uses,
                uses: l.uses,
                text: (rec.filter(|r| r.live && admin && self.group_link_opened(&join_ref)))
                    .and_then(GroupLinkRec::text),
                pending,
                can_end: mine || admin,
                can_help: admin && !mine && rec.is_none(),
                help_asked: rec.is_some_and(|r| r.seed.is_none()),
                answered_by: (rec.filter(|r| r.seed.is_some()))
                    .map(|r| r.servers.iter().map(|s| s.account.clone()).collect())
                    .unwrap_or_default(),
                join_ref,
                issuer,
            }
        };
        let mut all: Vec<LinkView> = g.invites.iter().map(|l| view(l, false)).collect();
        for s in (self
            .group_room_queue
            .get(&h(&g.conversation_id))
            .into_iter())
        .flatten()
        {
            if let Ok(Some(l)) = issued(g, s)
                && find_link(g, &h(&l.join_ref)).is_none()
            {
                all.push(view(&l, true));
            }
        }
        all.sort_by(|a, b| (a.expires_at, &a.join_ref).cmp(&(b.expires_at, &b.join_ref)));
        all
    }
}

/// The `group-invite` a queued [`Setting::LinkIssue`] puts into `g`, or `None` for another setting or for someone who
/// may not invite any more.
pub(super) fn issued(g: &GroupState, s: &Setting) -> R<Option<Invite>> {
    let Setting::LinkIssue {
        join_ref,
        issuer,
        expires,
        max_uses,
    } = s
    else {
        return Ok(None);
    };
    let issuer = Principal::account(un(issuer)?);
    let Some(m) = g.member(&issuer) else {
        return Ok(None);
    };
    if !g.capabilities_of(&issuer).contains("room.invite") {
        return Ok(None);
    }
    Ok(Some(Invite {
        join_ref: un(join_ref)?,
        issuer_incarnation: m.incarnation.clone(),
        issuer,
        authorization_basis: 1,
        expiry: *expires,
        max_uses: *max_uses,
        uses: 0,
    }))
}

pub(super) fn find_link<'a>(g: &'a GroupState, join_ref: &str) -> Option<&'a Invite> {
    g.invites.iter().find(|i| h(&i.join_ref) == join_ref)
}

/// The link is in the group, has not ended and has uses left.
pub(super) fn link_open(g: &GroupState, join_ref: &str, now_s: u64) -> R<()> {
    let l = find_link(g, join_ref).ok_or(GroupError("link_unknown"))?;
    if l.expiry <= now_s {
        return err("link_expired");
    }
    if l.max_uses.is_some_and(|m| l.uses >= m) {
        return err("link_spent");
    }
    Ok(())
}

fn admits(g: &GroupState, account: &str) -> bool {
    un(account).is_ok_and(|a| {
        g.capabilities_of(&Principal::account(a))
            .contains(CAP_ADMIT)
    })
}

/// A request of this person that is too old, whose KeyPackage is, or that has been over for long.
fn join_due(i: &GroupInviteRec, now_ms: u64) -> bool {
    let (Some(l), Some(t)) = (&i.link, i.given_at) else {
        return false;
    };
    match i.state {
        InviteState::Accepted => {
            !consent_current(t, now_ms / 1000) || l.released_ms.saturating_add(RELEASE_MS) <= now_ms
        }
        InviteState::Expired => t.saturating_add(2 * CONSENT_S) <= now_ms / 1000,
        _ => false,
    }
}

fn my_server(ctx: &GroupCtx<'_>) -> R<LinkServer> {
    let service = (ctx.home.clone())
        .filter(|s| !s.is_empty() && s.len() <= MAX_SERVICE)
        .ok_or(GroupError("no_home"))?;
    Ok(LinkServer {
        account: h(&ctx.my_account),
        device: h(ctx.engine.device_id()),
        service,
    })
}

fn to_device(account: &str, device: &str, wire: GroupWire) -> R<Outbound> {
    Ok(Outbound {
        to: Target::Device {
            account: un(account)?,
            device: un(device)?,
        },
        wire: std::sync::Arc::new(wire),
    })
}
