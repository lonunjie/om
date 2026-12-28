// SPDX-License-Identifier: MPL-2.0
//! Communities (ADR-0415, SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md): a community is a Space, a signed
//! `SpaceControlState` that lists groups. It has no group key of its own: each group it lists carries it, as
//! `ConversationEvent` kind 22, sent by someone in that group.
//!
//! A group is part of a community only when both say so. The community's say is the signed child list, which only the
//! account in its governance can change (in this version, the person who made it). The group's say is the `linked` flag of
//! the event, which counts only from a member who may edit the group's profile. Either side ends it. Joining or leaving a
//! group never changes a community's membership, and the community admits nobody to a group: a person asks to join
//! through the group's own link (ADR-0373), where the community lists one.

use super::*;
use crate::crypto::sig::{self, ROLE_DEVICE, ds_sig};
use crate::crypto::{PROFILE_V1, cbor};
use crate::space_control::{
    CAP_LINKS, CAP_MEMBERS, CAP_PROFILE as SPACE_CAP_PROFILE, CAP_ROLES, SpaceState,
};
use crate::state::Hex;

pub(super) const K_SPACE_STATE: u64 = 22;
/// The `required_capabilities` entry the event carries.
const CAPABILITY: &str = "om.space.state.v1";
const LBL_SPACE_SIG: &str = "OM-SPACE-CONTROL-SIG-v1";
/// Who may say for a group that it is part of a community.
const CAP_GROUP_SAYS: &str = "room.manage_profile";
/// The one role of a community's maker.
const ADMIN_ROLE: &[u8; 16] = b"om-community-adm";
const CHILD_ROOM: u64 = 1;
const MAX_SIGNED: usize = 61_440;
/// Communities one device keeps.
const MAX_COMMUNITIES: usize = 128;
/// Characters of a community's name.
const MAX_NAME: usize = 64;

/// A community as this device holds it: the newest state it accepted and what that state says.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityRec {
    pub name: String,
    pub version: u64,
    /// The state's hash, which the next one names.
    pub hash: Hex,
    /// The signed envelope, sent on to groups and newcomers exactly as it was signed.
    pub signed: Hex,
    /// The accounts that may change it.
    pub governance: Vec<Hex>,
    pub groups: Vec<CommunityGroup>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityGroup {
    pub conversation_id: Hex,
    pub name: String,
    pub announcements: bool,
    /// The group's link, by which someone who is not in it asks to join.
    pub link: Option<String>,
}

/// What one of this person's groups last said.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupCommunity {
    pub space_id: Hex,
    pub linked: bool,
}

/// The community a group is part of.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityRef {
    pub id: String,
    pub name: String,
}

/// A community as the person sees it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityView {
    pub id: String,
    pub name: String,
    /// This person made it and may change it.
    pub mine: bool,
    pub groups: Vec<CommunityGroupView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityGroupView {
    pub conversation_id: String,
    pub name: String,
    pub announcements: bool,
    /// This person is in it.
    pub joined: bool,
    /// Shown only to someone who is not in it.
    pub link: Option<String>,
}

/// A plaintext of kind 22: checked against the W1 registry and parsed with exactly its capability.
pub(super) fn parse_carry(plain: &[u8]) -> Option<events::Event> {
    let ev = events::parse_with(plain, Some(CAPABILITY))?;
    if ev.kind != K_SPACE_STATE {
        return None;
    }
    om_codec::Registry::w1()
        .check("ConversationEvent", plain, false)
        .ok()?;
    Some(ev)
}

pub(super) fn required_capabilities() -> V {
    V::A(vec![V::T(CAPABILITY.into())])
}

fn clean_name(name: &str) -> Option<String> {
    let name = name.trim();
    (!name.is_empty() && name.chars().count() <= MAX_NAME && !name.chars().any(char::is_control))
        .then(|| name.to_string())
}

fn account_ref(account: &[u8]) -> V {
    V::M(vec![(0, V::U(1)), (1, V::B(account.to_vec()))])
}

/// The canonical body of a community's state. Its maker is its only member, admin and governor in this version.
fn state_body(
    space: &[u8],
    version: u64,
    prev: Option<[u8; 32]>,
    name: &str,
    maker: &[u8],
    groups: &[CommunityGroup],
) -> R<Vec<u8>> {
    let mut caps = [CAP_LINKS, CAP_MEMBERS, SPACE_CAP_PROFILE, CAP_ROLES]
        .map(|c| V::T(c.into()))
        .to_vec();
    caps.sort_by_key(cbor::encode);
    let mut body = vec![
        (0, V::U(24)),
        (1, V::U(1)),
        (2, V::B(space.to_vec())),
        (3, V::U(version)),
    ];
    if let Some(prev) = prev {
        body.push((4, sig::digest(&prev)));
    }
    body.push((5, V::M(vec![(0, V::T(name.into()))])));
    body.push((
        6,
        V::A(vec![V::M(vec![
            (0, account_ref(maker)),
            (1, V::A(vec![V::B(ADMIN_ROLE.to_vec())])),
        ])]),
    ));
    body.push((
        7,
        V::A(vec![V::M(vec![
            (0, V::B(ADMIN_ROLE.to_vec())),
            (1, V::T("Admin".into())),
            (2, V::A(caps)),
        ])]),
    ));
    if !groups.is_empty() {
        let mut links = Vec::new();
        for g in groups {
            let mut evidence = vec![(0, V::T(g.name.clone())), (1, V::Bool(g.announcements))];
            if let Some(link) = &g.link {
                evidence.push((2, V::T(link.clone())));
            }
            links.push(V::M(vec![
                (0, V::U(CHILD_ROOM)),
                (1, V::B(un(&g.conversation_id)?)),
                (3, V::B(cbor::encode(&V::M(evidence)))),
            ]));
        }
        body.push((8, V::A(links)));
    }
    body.push((
        9,
        V::M(vec![(0, V::A(vec![account_ref(maker)])), (1, V::U(1))]),
    ));
    Ok(cbor::encode(&V::M(body)))
}

/// What a state says about its groups. A child this version cannot read is left out.
fn groups_in(body: &[u8]) -> Vec<CommunityGroup> {
    let Ok(v) = cbor::decode(body) else {
        return Vec::new();
    };
    let Some(V::A(links)) = v.opt(8) else {
        return Vec::new();
    };
    links
        .iter()
        .filter_map(|l| {
            if l.get(0).ok()?.u().ok()? != CHILD_ROOM {
                return None;
            }
            let conversation_id = hex(l.get(1).ok()?.b().ok()?);
            let evidence = cbor::decode(l.get(3).ok()?.b().ok()?).ok()?;
            Some(CommunityGroup {
                conversation_id,
                name: clean_name(evidence.get(0).ok()?.t().ok()?)?,
                announcements: matches!(evidence.opt(1), Some(&V::Bool(true))),
                link: evidence
                    .opt(2)
                    .and_then(|l| l.t().ok())
                    .filter(|l| crate::groups::link::LinkText::parse(l).is_ok())
                    .map(str::to_string),
            })
        })
        .collect()
}

/// A signed state that arrived: its one signature, by a device in `dir`, the account of that device, and what it says.
fn open_state(
    signed: &[u8],
    dir: &BTreeMap<String, GroupDeviceRec>,
) -> Option<(SpaceState, String, CommunityRec)> {
    if signed.len() > MAX_SIGNED {
        return None;
    }
    let v = cbor::decode(signed).ok()?;
    let body = v.get(1).ok()?.b().ok()?;
    let [entry] = v.get(2).ok()?.a().ok()? else {
        return None;
    };
    let device = entry.get(0).ok()?.b().ok()?;
    if entry.get(1).ok()?.u().ok()? != PROFILE_V1 || entry.get(2).ok()?.u().ok()? != ROLE_DEVICE {
        return None;
    }
    let rec = dir.get(&hex(device))?;
    sig::verify(
        &un(&rec.pk).ok()?,
        &ds_sig(LBL_SPACE_SIG, PROFILE_V1, ROLE_DEVICE, device, body),
        entry.get(3).ok()?.b().ok()?,
    )
    .ok()?;
    let state = SpaceState::from_body(body).ok()?;
    let v = cbor::decode(body).ok()?;
    let name = clean_name(v.get(5).ok()?.get(0).ok()?.t().ok()?)?;
    let held = CommunityRec {
        name,
        version: state.version,
        hash: hex(&state.hash),
        signed: hex(signed),
        governance: state
            .governance
            .iter()
            .filter(|p| p.0 == 1)
            .map(|p| hex(&p.1))
            .collect(),
        groups: groups_in(body),
    };
    Some((state, rec.account.clone(), held))
}

impl AppState {
    pub(super) fn community_create(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        name: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let name = clean_name(name).ok_or(GroupError("bad_name"))?;
        if self.communities.len() >= MAX_COMMUNITIES {
            return err("too_many");
        }
        let mut space = [0u8; 32];
        ctx.rng.fill_bytes(&mut space);
        let rec = self.community_sign(ctx, &space, 1, None, &name, Vec::new())?;
        self.communities.insert(hex(&space), rec);
        rep.events.push(GroupEvent::CommunityMade {
            space_id: space.to_vec(),
        });
        Ok(())
    }

    fn community_sign(
        &self,
        ctx: &mut GroupCtx<'_>,
        space: &[u8],
        version: u64,
        prev: Option<[u8; 32]>,
        name: &str,
        groups: Vec<CommunityGroup>,
    ) -> R<CommunityRec> {
        let body = state_body(space, version, prev, name, &ctx.my_account, &groups)?;
        let state = SpaceState::from_body(&body).map_err(|_| GroupError("too_many"))?;
        let device = ctx.engine.device_id().to_vec();
        let mut rnd = [0u8; 32];
        ctx.rng.fill_bytes(&mut rnd);
        let signature = ctx.signer.sign_with(
            &ds_sig(LBL_SPACE_SIG, PROFILE_V1, ROLE_DEVICE, &device, &body),
            rnd,
        );
        let signed = sig::envelope(
            body,
            vec![sig::signature_entry(
                &device,
                PROFILE_V1,
                ROLE_DEVICE,
                signature,
            )],
        );
        if signed.len() > MAX_SIGNED {
            return err("too_many");
        }
        Ok(CommunityRec {
            name: name.to_string(),
            version,
            hash: hex(&state.hash),
            signed: hex(&signed),
            governance: vec![h(&ctx.my_account)],
            groups,
        })
    }

    /// The community `space`, which this person may change.
    fn community_mine(&self, me: &[u8], space: &str) -> R<CommunityRec> {
        let rec = self.communities.get(space).ok_or(GroupError("not_found"))?;
        if !rec.governance.contains(&h(me)) {
            return err("not_authorized");
        }
        Ok(rec.clone())
    }

    fn community_next(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        groups: Vec<CommunityGroup>,
    ) -> R<()> {
        let held = self.community_mine(&ctx.my_account, space)?;
        let prev: [u8; 32] = un(&held.hash)?
            .try_into()
            .map_err(|_| GroupError("not_found"))?;
        let rec = self.community_sign(
            ctx,
            &un(space)?,
            held.version + 1,
            Some(prev),
            &held.name,
            groups,
        )?;
        self.communities.insert(space.to_string(), rec);
        Ok(())
    }

    /// Tell a group the state this device holds of `space`, with the group's say. A group this device cannot write to now
    /// is skipped: a newcomer or the next change carries it again.
    fn community_tell(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        space: &str,
        linked: bool,
        rep: &mut GroupReply,
    ) {
        let Some(signed) = self.communities.get(space).and_then(|c| un(&c.signed).ok()) else {
            return;
        };
        let body = V::M(vec![(0, V::B(signed)), (1, V::Bool(linked))]);
        let _ = self.group_emit(ctx, conv, K_SPACE_STATE, body, None, rep);
        rep.events.push(GroupEvent::CommunityChanged {
            conversation_id: conv.to_vec(),
        });
    }

    /// Tell every group the community lists, and `also`, which it has just dropped.
    fn community_tell_groups(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        also: Option<&str>,
        rep: &mut GroupReply,
    ) {
        let listed: Vec<String> = self
            .communities
            .get(space)
            .map(|c| c.groups.iter().map(|g| g.conversation_id.clone()).collect())
            .unwrap_or_default();
        for conv in &listed {
            let linked = self
                .group_community
                .get(conv)
                .is_none_or(|g| g.space_id == space && g.linked);
            if let Ok(id) = un(conv) {
                self.community_tell(ctx, &id, space, linked, rep);
            }
        }
        if let Some(conv) = also
            && let Ok(id) = un(conv)
        {
            self.community_tell(ctx, &id, space, false, rep);
        }
    }

    fn community_may_speak_for(&self, ctx: &GroupCtx<'_>, conv: &[u8]) -> R<GroupState> {
        let g = self.group_state(conv)?;
        if !g
            .capabilities_of(&Principal::account(ctx.my_account.clone()))
            .contains(CAP_GROUP_SAYS)
        {
            return err("not_authorized");
        }
        Ok(g)
    }

    /// Put a group this person runs into a community they made.
    pub(super) fn community_add(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        conv: &[u8],
        announcements: bool,
        rep: &mut GroupReply,
    ) -> R<()> {
        let held = self.community_mine(&ctx.my_account, space)?;
        let g = self.community_may_speak_for(ctx, conv)?;
        let room = h(conv);
        if self
            .group_community
            .get(&room)
            .is_some_and(|c| c.linked && c.space_id != space)
        {
            return err("in_another_community");
        }
        let name = clean_name(&g.profile.name).ok_or(GroupError("bad_name"))?;
        let link = self
            .group_link_views(&g, &h(&ctx.my_account))
            .into_iter()
            .find_map(|l| l.text);
        let mut groups = held.groups;
        if announcements {
            for other in &mut groups {
                other.announcements = false;
            }
        }
        groups.retain(|x| x.conversation_id != room);
        groups.push(CommunityGroup {
            conversation_id: room.clone(),
            name,
            announcements,
            link,
        });
        self.community_next(ctx, space, groups)?;
        self.group_community.insert(
            room,
            GroupCommunity {
                space_id: space.to_string(),
                linked: true,
            },
        );
        self.community_tell_groups(ctx, space, None, rep);
        Ok(())
    }

    /// The community's side ends a link.
    pub(super) fn community_remove(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let held = self.community_mine(&ctx.my_account, space)?;
        let room = h(conv);
        let mut groups = held.groups;
        let before = groups.len();
        groups.retain(|x| x.conversation_id != room);
        if groups.len() == before {
            return err("not_found");
        }
        self.community_next(ctx, space, groups)?;
        if let Some(c) = self.group_community.get_mut(&room)
            && c.space_id == space
        {
            c.linked = false;
        }
        self.community_tell_groups(ctx, space, Some(&room), rep);
        Ok(())
    }

    /// The group's side ends a link.
    pub(super) fn community_leave(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        self.community_may_speak_for(ctx, conv)?;
        let room = h(conv);
        let space = match self.group_community.get_mut(&room) {
            Some(c) if c.linked => {
                c.linked = false;
                c.space_id.clone()
            }
            _ => return err("not_found"),
        };
        self.community_tell(ctx, conv, &space, false, rep);
        if self.community_mine(&ctx.my_account, &space).is_ok() {
            // the maker's own community stops listing it too
            let _ = self.community_remove(ctx, &space, conv, rep);
        }
        Ok(())
    }

    /// Someone came into a group that is part of a community: an admin of the group tells them.
    pub(super) fn community_tell_newcomers(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) {
        let Some(space) = self
            .group_community
            .get(&h(conv))
            .filter(|c| c.linked)
            .map(|c| c.space_id.clone())
        else {
            return;
        };
        if self.community_may_speak_for(ctx, conv).is_ok() {
            self.community_tell(ctx, conv, &space, true, rep);
        }
    }

    /// A community's state arrived in a group (kind 22). The sender is authenticated by the group; the state by its own
    /// signature.
    pub(super) fn community_received(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        sender_caps: &BTreeSet<String>,
        ev: &events::Event,
        rep: &mut GroupReply,
    ) {
        let dir = self.group_dir(conv);
        let opened = ev
            .body
            .get(0)
            .ok()
            .and_then(|b| b.b().ok())
            .and_then(|signed| open_state(signed, &dir));
        let (Some((state, signer, new)), Some(&V::Bool(linked))) = (opened, ev.body.opt(1)) else {
            rep.events.push(GroupEvent::Dropped("bad_community"));
            return;
        };
        let space = hex(&state.space_id);
        let may_speak = sender_caps.contains(CAP_GROUP_SAYS);
        match self.communities.get(&space) {
            // first sight: only from someone who may speak for this group, and signed by who it says governs it
            None => {
                if !may_speak
                    || !new.governance.contains(&signer)
                    || self.communities.len() >= MAX_COMMUNITIES
                {
                    rep.events.push(GroupEvent::Dropped("bad_community"));
                    return;
                }
                self.communities.insert(space.clone(), new);
            }
            // after that only who governs it changes it, and it never goes back
            Some(held) => {
                if !held.governance.contains(&signer) {
                    rep.events.push(GroupEvent::Dropped("not_authorized"));
                    return;
                }
                // the next version names the one held; a device that missed some takes a later one on its signature
                if new.version == held.version + 1
                    && state.prev.map(|p| hex(&p)) != Some(held.hash.clone())
                {
                    rep.events.push(GroupEvent::Dropped("bad_community"));
                    return;
                }
                if new.version > held.version {
                    self.communities.insert(space.clone(), new);
                }
            }
        }
        let room = h(conv);
        if may_speak {
            let listed = self
                .communities
                .get(&space)
                .is_some_and(|c| c.groups.iter().any(|g| g.conversation_id == room));
            let says = GroupCommunity {
                space_id: space.clone(),
                linked: linked && listed,
            };
            let current = self.group_community.get(&room);
            if says.linked || current.is_some_and(|c| c.space_id == space) {
                self.group_community.insert(room.clone(), says);
            }
            // a group left a community this person made: it stops listing it
            if !linked && listed && self.community_mine(&ctx.my_account, &space).is_ok() {
                let _ = self.community_remove(ctx, &space, conv, rep);
            }
        }
        rep.events.push(GroupEvent::CommunityChanged {
            conversation_id: conv.to_vec(),
        });
    }

    /// The community a group is part of, where both say so.
    pub(super) fn community_of(&self, conv: &[u8]) -> Option<(String, String)> {
        // (id, name)
        let room = h(conv);
        let c = self.group_community.get(&room).filter(|c| c.linked)?;
        let rec = self.communities.get(&c.space_id)?;
        rec.groups
            .iter()
            .any(|g| g.conversation_id == room)
            .then(|| (c.space_id.clone(), rec.name.clone()))
    }

    /// The communities this person sees: those they made, and those one of their groups is part of.
    pub(super) fn community_views(
        &self,
        me: &str,
        joined: &BTreeSet<String>,
    ) -> Vec<CommunityView> {
        let mut all: Vec<CommunityView> = self
            .communities
            .iter()
            .filter_map(|(id, rec)| {
                let mine = rec.governance.iter().any(|a| a == me);
                let in_one = joined.iter().any(|room| {
                    self.group_community
                        .get(room)
                        .is_some_and(|c| c.linked && c.space_id == *id)
                        && rec.groups.iter().any(|g| g.conversation_id == *room)
                });
                (mine || in_one).then(|| {
                    let mut groups: Vec<CommunityGroupView> = rec
                        .groups
                        .iter()
                        .map(|g| {
                            let joined = joined.contains(&g.conversation_id);
                            CommunityGroupView {
                                conversation_id: g.conversation_id.clone(),
                                name: g.name.clone(),
                                announcements: g.announcements,
                                joined,
                                link: g.link.clone().filter(|_| !joined),
                            }
                        })
                        .collect();
                    groups.sort_by(|a, b| {
                        (!a.announcements, &a.name).cmp(&(!b.announcements, &b.name))
                    });
                    CommunityView {
                        id: id.clone(),
                        name: rec.name.clone(),
                        mine,
                        groups,
                    }
                })
            })
            .collect();
        all.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
        all
    }
}
