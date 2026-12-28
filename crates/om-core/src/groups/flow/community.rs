// SPDX-License-Identifier: MPL-2.0
//! Communities (ADR-0415, SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md): a community is a Space, a signed
//! `SpaceControlState` that lists its members and groups. It has no group key of its own.
//!
//! Only members of the community hold its state. It is sealed to each member's devices, one by one, over the routes of a
//! group they share with its maker (`space_object`, frame kind 16). A group it lists carries only the group's own say,
//! `ConversationEvent` kind 22: the community's name, who runs it, and whether the group is part of it. Joining or
//! leaving a group never changes a community's membership, and the community admits nobody to a group. A person in a
//! listed group asks its maker to join (a signed `SpaceMemberRequest`), and the maker's device lets them in.
//!
//! A group is part of a community only when both say so. The community's say is the signed child list, which only the
//! account in its governance can change (in this version, the person who made it). The group's say is the `linked` flag of
//! the event, which counts only from a member who may edit the group's profile. Either side ends it.

use super::*;
use crate::crypto::sig::{self, ROLE_DEVICE, ds_sig};
use crate::crypto::{PROFILE_V1, cbor};
use crate::groups::member_invite::{open as open_signed, sign as sign_object};
use crate::space_control::{
    CAP_LINKS, CAP_MEMBERS, CAP_PROFILE as SPACE_CAP_PROFILE, CAP_ROLES, SpaceState,
};
use crate::state::Hex;

pub(super) const K_SPACE_LINK: u64 = 22;
/// The `required_capabilities` entry the event carries.
const CAPABILITY: &str = "om.space.link.v1";
const LBL_REQUEST_SIG: &str = "OM-SPACE-MEMBER-REQUEST-SIG-v1";
/// Object types (`om-object-types.json`).
const T_SPACE_STATE: u64 = 24;
const T_REQUEST: u64 = 75;
const LBL_SPACE_SIG: &str = "OM-SPACE-CONTROL-SIG-v1";
/// Who may say for a group that it is part of a community.
const CAP_GROUP_SAYS: &str = "room.manage_profile";
/// The one role of a community, its maker's. Other members hold none.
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
    /// The signed envelope, sent on to members exactly as it was signed.
    pub signed: Hex,
    /// The device that signed it: requests to join are written to it.
    #[serde(default)]
    pub host: Hex,
    /// The accounts that may change it.
    pub governance: Vec<Hex>,
    /// The other accounts in it.
    #[serde(default)]
    pub members: Vec<Hex>,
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
    #[serde(default)]
    pub name: String,
    /// The account that runs it, and its device that requests are written to.
    #[serde(default)]
    pub maker: Hex,
    #[serde(default)]
    pub host: Hex,
}

/// The community a group is part of.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityRef {
    pub id: String,
    pub name: String,
    /// This person is in the community (or made it), so it is in [`CommunityView`]s.
    pub member: bool,
    /// This person asked to join and has not been answered.
    pub asked: bool,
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
    /// The other people in it, and those taken out, for the person who made it (ADR-0424). Empty for a member.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub people: Vec<CommunityPerson>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityPerson {
    pub account: String,
    /// The name this device's contacts give them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub removed: bool,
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
    if ev.kind != K_SPACE_LINK {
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

/// The canonical body of a community's state. Its maker is its only admin and governor in this version.
fn state_body(
    space: &[u8],
    version: u64,
    prev: Option<[u8; 32]>,
    name: &str,
    maker: &[u8],
    members: &[Hex],
    groups: &[CommunityGroup],
) -> R<Vec<u8>> {
    let mut caps = [CAP_LINKS, CAP_MEMBERS, SPACE_CAP_PROFILE, CAP_ROLES]
        .map(|c| V::T(c.into()))
        .to_vec();
    caps.sort_by_key(cbor::encode);
    let mut body = vec![
        (0, V::U(T_SPACE_STATE)),
        (1, V::U(1)),
        (2, V::B(space.to_vec())),
        (3, V::U(version)),
    ];
    if let Some(prev) = prev {
        body.push((4, sig::digest(&prev)));
    }
    body.push((5, V::M(vec![(0, V::T(name.into()))])));
    let mut people = vec![V::M(vec![
        (0, account_ref(maker)),
        (1, V::A(vec![V::B(ADMIN_ROLE.to_vec())])),
    ])];
    for member in members {
        people.push(V::M(vec![(0, account_ref(&un(member)?))]));
    }
    people.sort_by_key(cbor::encode);
    body.push((6, V::A(people)));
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
    let governance: Vec<Hex> = state
        .governance
        .iter()
        .filter(|p| p.0 == 1)
        .map(|p| hex(&p.1))
        .collect();
    let members = state
        .members
        .keys()
        .filter(|p| p.0 == 1)
        .map(|p| hex(&p.1))
        .filter(|a| !governance.contains(a))
        .collect();
    let held = CommunityRec {
        name,
        version: state.version,
        hash: hex(&state.hash),
        signed: hex(signed),
        host: hex(device),
        governance,
        members,
        groups: groups_in(body),
    };
    Some((state, rec.account.clone(), held))
}

/// A request to join (or leave) a community, written to one device of its maker and signed by the asker's.
struct MemberRequest {
    space: [u8; 32],
    conversation: [u8; 32],
    account: [u8; 32],
    to: [u8; 16],
    leave: bool,
}

impl MemberRequest {
    fn sign(&self, ctx: &mut GroupCtx<'_>) -> R<Vec<u8>> {
        let body = cbor::encode(&V::M(vec![
            (0, V::U(T_REQUEST)),
            (1, V::U(1)),
            (2, V::B(self.space.to_vec())),
            (3, V::B(self.conversation.to_vec())),
            (4, V::B(self.account.to_vec())),
            (5, V::B(self.to.to_vec())),
            (6, V::Bool(self.leave)),
        ]));
        let device: [u8; 16] =
            (ctx.engine.device_id().try_into()).map_err(|_| GroupError("record_corrupt"))?;
        let mut rnd = [0u8; 32];
        ctx.rng.fill_bytes(&mut rnd);
        sign_object(
            "SpaceMemberRequest",
            LBL_REQUEST_SIG,
            body,
            ctx.signer,
            &device,
            rnd,
        )
    }

    fn open(signed: &[u8], dir: &BTreeMap<String, GroupDeviceRec>) -> R<([u8; 16], Self)> {
        let (who, body) = open_signed("SpaceMemberRequest", LBL_REQUEST_SIG, signed, |d| {
            dir.get(&hex(d)).and_then(|r| un(&r.pk).ok())
        })?;
        let v = cbor::decode(&body).map_err(|_| GroupError("malformed"))?;
        let field = |k| {
            (v.get(k).ok())
                .and_then(|x| x.b().ok())
                .ok_or(GroupError("malformed"))
        };
        let id32 = |k| <[u8; 32]>::try_from(field(k)?).map_err(|_| GroupError("malformed"));
        let request = MemberRequest {
            space: id32(2)?,
            conversation: id32(3)?,
            account: id32(4)?,
            to: <[u8; 16]>::try_from(field(5)?).map_err(|_| GroupError("malformed"))?,
            leave: matches!(v.opt(6), Some(&V::Bool(true))),
        };
        Ok((who, request))
    }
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
        let rec = self.community_sign(ctx, &space, 1, None, &name, Vec::new(), Vec::new())?;
        self.communities.insert(hex(&space), rec);
        rep.events.push(GroupEvent::CommunityMade {
            space_id: space.to_vec(),
        });
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn community_sign(
        &self,
        ctx: &mut GroupCtx<'_>,
        space: &[u8],
        version: u64,
        prev: Option<[u8; 32]>,
        name: &str,
        members: Vec<Hex>,
        groups: Vec<CommunityGroup>,
    ) -> R<CommunityRec> {
        let body = state_body(
            space,
            version,
            prev,
            name,
            &ctx.my_account,
            &members,
            &groups,
        )?;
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
            host: hex(&device),
            governance: vec![h(&ctx.my_account)],
            members,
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

    /// Sign the next version and send it to everyone who is, or was until now, in the community.
    fn community_next(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        name: Option<&str>,
        members: Option<Vec<Hex>>,
        groups: Option<Vec<CommunityGroup>>,
        rep: &mut GroupReply,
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
            name.unwrap_or(&held.name),
            members.unwrap_or_else(|| held.members.clone()),
            groups.unwrap_or_else(|| held.groups.clone()),
        )?;
        self.communities.insert(space.to_string(), rec);
        self.community_push(ctx, space, &held, rep);
        Ok(())
    }

    /// The group among `rooms` through which this device reaches `account`, with the devices of that account there.
    fn community_reach(
        &self,
        rooms: &[String],
        account: &str,
        me: &[u8],
    ) -> Option<(String, Vec<String>)> {
        rooms.iter().find_map(|room| {
            let conv = un(room).ok()?;
            self.group_state(&conv).ok()?;
            let devices: Vec<String> = self
                .group_dir(&conv)
                .iter()
                .filter(|(device, r)| r.account == account && **device != hex(me))
                .map(|(device, _)| device.clone())
                .collect();
            (!devices.is_empty()).then(|| (room.clone(), devices))
        })
    }

    /// Queue `signed` (a state or a request) for one device, over the routes of `room`.
    fn community_send(
        &self,
        room: &str,
        account: &str,
        device: &str,
        space: &str,
        signed: &str,
        rep: &mut GroupReply,
    ) {
        let (Ok(account), Ok(device)) = (un(account), un(device)) else {
            return;
        };
        rep.out.push(Outbound {
            to: Target::Device { account, device },
            wire: std::sync::Arc::new(GroupWire::SpaceObject {
                conversation_id: room.to_string(),
                space_id: space.to_string(),
                signed: signed.to_string(),
            }),
        });
    }

    /// Send the state held of `space` to every device of its members, of the maker, and of those `before` had, who must
    /// learn that they are out. A person with no group in common with this device is reached at a later change.
    fn community_push(
        &self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        before: &CommunityRec,
        rep: &mut GroupReply,
    ) {
        let Some(rec) = self.communities.get(space) else {
            return;
        };
        let rooms: BTreeSet<String> = (rec.groups.iter().chain(&before.groups))
            .map(|g| g.conversation_id.clone())
            .collect();
        let rooms: Vec<String> = rooms.into_iter().collect();
        let accounts: BTreeSet<&Hex> = (rec.governance.iter())
            .chain(&rec.members)
            .chain(&before.members)
            .collect();
        let me = ctx.engine.device_id().to_vec();
        for account in accounts {
            if let Some((room, devices)) = self.community_reach(&rooms, account, &me) {
                for device in devices {
                    self.community_send(&room, account, &device, space, &rec.signed, rep);
                }
            }
        }
    }

    /// Tell a group its own say about `space`. A group this device cannot write to now is skipped: a newcomer or the next
    /// change carries it again.
    fn community_tell(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        space: &str,
        linked: bool,
        rep: &mut GroupReply,
    ) {
        let room = h(conv);
        // The maker's device knows the name and itself; another admin's passes on what the group was told.
        let mine = self
            .community_mine(&ctx.my_account, space)
            .ok()
            .map(|c| (c.name, h(&ctx.my_account), c.host));
        let held = self
            .group_community
            .get(&room)
            .filter(|c| c.space_id == space)
            .map(|c| (c.name.clone(), c.maker.clone(), c.host.clone()));
        let Some((name, maker, host)) = mine.or(held) else {
            return;
        };
        let (Ok(id), Ok(maker_id), Ok(host_id)) = (un(space), un(&maker), un(&host)) else {
            return;
        };
        let body = V::M(vec![
            (0, V::B(id)),
            (1, V::T(name.clone())),
            (2, V::B(maker_id)),
            (3, V::B(host_id)),
            (4, V::Bool(linked)),
        ]);
        self.group_community.insert(
            room,
            GroupCommunity {
                space_id: space.to_string(),
                linked,
                name,
                maker,
                host,
            },
        );
        let _ = self.group_emit(ctx, conv, K_SPACE_LINK, body, None, rep);
        rep.events.push(GroupEvent::CommunityChanged {
            conversation_id: conv.to_vec(),
        });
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
            conversation_id: room,
            name,
            announcements,
            link,
        });
        self.community_next(ctx, space, None, None, Some(groups), rep)?;
        self.community_tell(ctx, conv, space, true, rep);
        Ok(())
    }

    /// A new name, signed as the next version and said again in each listed group, where people who have not joined read it.
    pub(super) fn community_rename(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        name: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let name = clean_name(name).ok_or(GroupError("bad_name"))?;
        let held = self.community_mine(&ctx.my_account, space)?;
        if held.name == name {
            return Ok(());
        }
        self.community_next(ctx, space, Some(&name), None, None, rep)?;
        for group in &held.groups {
            let Ok(conv) = un(&group.conversation_id) else {
                continue;
            };
            let said_here = self
                .group_community
                .get(&group.conversation_id)
                .is_some_and(|c| c.linked && c.space_id == space);
            // Where this person may no longer speak for the group, its members keep the old name until an admin adds it again.
            if said_here && self.community_may_speak_for(ctx, &conv).is_ok() {
                self.community_tell(ctx, &conv, space, true, rep);
            }
        }
        Ok(())
    }

    /// Take a member out of a community this person made. Their devices get the version without them and forget the
    /// community; asking to join again is not answered until they are added back.
    pub(super) fn community_remove_member(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        account: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let held = self.community_mine(&ctx.my_account, space)?;
        let mut members = held.members;
        let before = members.len();
        members.retain(|a| a != account);
        if members.len() == before {
            return err("not_found");
        }
        self.community_next(ctx, space, None, Some(members), None, rep)?;
        self.communities_removed
            .entry(space.to_string())
            .or_default()
            .insert(account.to_string());
        Ok(())
    }

    /// Put back someone the maker took out.
    pub(super) fn community_add_back(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        account: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let held = self.community_mine(&ctx.my_account, space)?;
        if !(self.communities_removed.get(space)).is_some_and(|r| r.contains(account)) {
            return err("not_found");
        }
        let mut members = held.members;
        members.push(account.to_string());
        members.sort();
        members.dedup();
        self.community_next(ctx, space, None, Some(members), None, rep)?;
        if let Some(removed) = self.communities_removed.get_mut(space) {
            removed.remove(account);
        }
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
        self.community_next(ctx, space, None, None, Some(groups), rep)?;
        self.community_tell(ctx, conv, space, false, rep);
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
        let space = match self.group_community.get(&room) {
            Some(c) if c.linked => c.space_id.clone(),
            _ => return err("not_found"),
        };
        self.community_tell(ctx, conv, &space, false, rep);
        if self.community_mine(&ctx.my_account, &space).is_ok() {
            // the maker's own community stops listing it too
            let _ = self.community_remove(ctx, &space, conv, rep);
        }
        Ok(())
    }

    /// A group has a new name: the maker's device that signed the community says it in the next version, for the people
    /// who are not in the group. No other device does, so that two never sign the same version.
    pub(super) fn community_group_renamed(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) {
        let room = h(conv);
        let Some(name) = (self.group_state(conv).ok()).and_then(|g| clean_name(&g.profile.name))
        else {
            return;
        };
        let this = h(ctx.engine.device_id());
        let stale: Vec<String> = (self.communities.iter())
            .filter(|(_, c)| c.host == this)
            .filter(|(_, c)| (c.groups.iter()).any(|g| g.conversation_id == room && g.name != name))
            .map(|(space, _)| space.clone())
            .collect();
        for space in stale {
            let Ok(rec) = self.community_mine(&ctx.my_account, &space) else {
                continue;
            };
            let mut groups = rec.groups;
            for g in groups.iter_mut().filter(|g| g.conversation_id == room) {
                g.name.clone_from(&name);
            }
            if self
                .community_next(ctx, &space, None, None, Some(groups), rep)
                .is_ok()
            {
                rep.events.push(GroupEvent::CommunityChanged {
                    conversation_id: conv.to_vec(),
                });
            }
        }
    }

    /// Someone, or a member's new device, came into a group that is part of a community. One account that may speak for
    /// the group tells them: whoever let the newcomer in if they may, else the first member account that may. The maker's
    /// device sends the state again to members' devices, one of which may be new.
    pub(super) fn community_tell_newcomers(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        newcomer: topics::Newcomer<'_>,
        rep: &mut GroupReply,
    ) {
        let (Some(space), Ok(g)) = (
            self.group_community
                .get(&h(conv))
                .filter(|c| c.linked)
                .map(|c| c.space_id.clone()),
            self.group_state(conv),
        ) else {
            return;
        };
        // first the group's say: a device takes a community's state only from the maker the group named
        if newcomer.told_by(&g, CAP_GROUP_SAYS, &ctx.my_account) {
            self.community_tell(ctx, conv, &space, true, rep);
        }
        if (newcomer.device || newcomer.by == ctx.my_account.as_slice())
            && let Ok(rec) = self.community_mine(&ctx.my_account, &space)
        {
            self.community_push(ctx, &space, &rec, rep);
        }
    }

    /// The maker's device to write to through `room`: the one that signed, or any of the maker's there.
    fn community_maker_device(&self, room: &str, maker: &str, host: &str) -> Option<String> {
        let dir = self.group_dir(&un(room).ok()?);
        if dir.get(host).is_some_and(|r| r.account == maker) {
            return Some(host.to_string());
        }
        dir.iter()
            .find(|(_, r)| r.account == maker)
            .map(|(device, _)| device.clone())
    }

    #[allow(clippy::too_many_arguments)]
    fn community_request(
        &self,
        ctx: &mut GroupCtx<'_>,
        room: &str,
        maker: &str,
        device: &str,
        space: &str,
        leave: bool,
        rep: &mut GroupReply,
    ) -> R<()> {
        let fixed = |x: &str| {
            <[u8; 32]>::try_from(un(x)?.as_slice()).map_err(|_| GroupError("record_corrupt"))
        };
        let request = MemberRequest {
            space: fixed(space)?,
            conversation: fixed(room)?,
            account: (ctx.my_account.as_slice().try_into())
                .map_err(|_| GroupError("record_corrupt"))?,
            to: un(device)?
                .try_into()
                .map_err(|_| GroupError("record_corrupt"))?,
            leave,
        };
        let signed = hex(&request.sign(ctx)?);
        self.community_send(room, maker, device, space, &signed, rep);
        Ok(())
    }

    /// Ask the maker of the community a group is part of to let this person in.
    pub(super) fn community_join(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        self.group_state(conv)?;
        let room = h(conv);
        let c = self
            .group_community
            .get(&room)
            .filter(|c| c.linked)
            .cloned()
            .ok_or(GroupError("not_found"))?;
        if self.community_in(&h(&ctx.my_account), &c.space_id) {
            return err("already_joined");
        }
        let device = self
            .community_maker_device(&room, &c.maker, &c.host)
            .ok_or(GroupError("maker_not_here"))?;
        if self.communities_asked.len() >= MAX_COMMUNITIES {
            return err("too_many");
        }
        self.community_request(ctx, &room, &c.maker, &device, &c.space_id, false, rep)?;
        self.communities_asked.insert(c.space_id);
        rep.events.push(GroupEvent::CommunityChanged {
            conversation_id: conv.to_vec(),
        });
        Ok(())
    }

    /// Leave a community: forget it here and tell its maker.
    pub(super) fn community_quit(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let rec = self
            .communities
            .get(space)
            .cloned()
            .ok_or(GroupError("not_found"))?;
        if rec.governance.contains(&h(&ctx.my_account)) {
            return err("not_authorized");
        }
        let route = rec.governance.first().and_then(|maker| {
            rec.groups.iter().find_map(|g| {
                let device = self.community_maker_device(&g.conversation_id, maker, &rec.host)?;
                Some((g.conversation_id.clone(), maker.clone(), device))
            })
        });
        if let Some((room, maker, device)) = route {
            self.community_request(ctx, &room, &maker, &device, space, true, rep)?;
        }
        self.communities.remove(space);
        self.communities_asked.remove(space);
        for g in &rec.groups {
            if let Ok(id) = un(&g.conversation_id) {
                rep.events.push(GroupEvent::CommunityChanged {
                    conversation_id: id,
                });
            }
        }
        Ok(())
    }

    /// A signed state or request sealed to this device (frame kind 16), through the group `conv`.
    pub(in crate::groups) fn community_object_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        signed: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let kind = cbor::decode(signed)
            .ok()
            .and_then(|v| v.get(1).ok()?.b().ok().map(<[u8]>::to_vec))
            .and_then(|body| cbor::decode(&body).ok()?.get(0).ok()?.u().ok());
        match kind {
            Some(T_SPACE_STATE) => self.community_state_in(ctx, conv, signed, rep),
            Some(T_REQUEST) => self.community_request_in(ctx, conv, signed, rep),
            _ => {
                rep.events.push(GroupEvent::Dropped("bad_community"));
                Ok(())
            }
        }
    }

    /// The community's state. Its signature, not who carried it, says whether it counts.
    fn community_state_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        signed: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let dir = self.group_dir(conv);
        let Some((state, signer, new)) = open_state(signed, &dir) else {
            rep.events.push(GroupEvent::Dropped("bad_community"));
            return Ok(());
        };
        let space = hex(&state.space_id);
        let me = h(&ctx.my_account);
        let listed = new.governance.contains(&me) || new.members.contains(&me);
        match self.communities.get(&space) {
            None => {
                // first sight: our own community from another of our devices, or one a group of ours says this signer runs
                let expected = if new.governance.contains(&me) {
                    signer == me
                } else {
                    self.group_community
                        .values()
                        .any(|c| c.space_id == space && c.maker == signer)
                };
                if !listed
                    || !expected
                    || !new.governance.contains(&signer)
                    || self.communities.len() >= MAX_COMMUNITIES
                {
                    rep.events.push(GroupEvent::Dropped("bad_community"));
                    return Ok(());
                }
                self.communities.insert(space.clone(), new);
            }
            // after that only who governs it changes it, and it never goes back
            Some(held) => {
                if !held.governance.contains(&signer) {
                    rep.events.push(GroupEvent::Dropped("not_authorized"));
                    return Ok(());
                }
                // the next version names the one held; a device that missed some takes a later one on its signature
                if new.version == held.version + 1
                    && state.prev.map(|p| hex(&p)) != Some(held.hash.clone())
                {
                    rep.events.push(GroupEvent::Dropped("bad_community"));
                    return Ok(());
                }
                if new.version <= held.version {
                    return Ok(());
                }
                // the maker's other device made this version: who it no longer lists is not let back in by this one
                if signer == me {
                    let gone: Vec<Hex> = (held.members.iter())
                        .filter(|a| !new.members.contains(a))
                        .cloned()
                        .collect();
                    let removed = self.communities_removed.entry(space.clone()).or_default();
                    removed.extend(gone);
                    removed.retain(|a| !new.members.contains(a));
                    if removed.is_empty() {
                        self.communities_removed.remove(&space);
                    }
                }
                if listed {
                    self.communities.insert(space.clone(), new);
                } else {
                    self.communities.remove(&space);
                }
            }
        }
        self.communities_asked.remove(&space);
        rep.events.push(GroupEvent::CommunityChanged {
            conversation_id: conv.to_vec(),
        });
        Ok(())
    }

    /// On the maker's device: someone in a listed group asks to join, or a member leaves.
    fn community_request_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        signed: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let room = h(conv);
        let dir = self.group_dir(conv);
        let (device, request) = MemberRequest::open(signed, &dir)?;
        let device = hex(&device);
        let by = dir.get(&device).ok_or(GroupError("not_authorized"))?;
        let account = hex(&request.account);
        if by.account != account
            || !self.group_device_authorized(&room, &request.account, &un(&device)?, &un(&by.pk)?)
        {
            return err("not_authorized");
        }
        if hex(&request.conversation) != room || request.to[..] != *ctx.engine.device_id() {
            return err("route_for_another_room");
        }
        let space = hex(&request.space);
        let rec = self.community_mine(&ctx.my_account, &space)?;
        if rec.governance.contains(&account) {
            return Ok(());
        }
        let mut members = rec.members.clone();
        if request.leave {
            if !members.contains(&account) {
                return Ok(());
            }
            members.retain(|a| *a != account);
        } else {
            // who is in one of its groups may join it
            if !rec.groups.iter().any(|g| g.conversation_id == room) {
                return err("not_authorized");
            }
            if members.contains(&account) {
                self.community_send(&room, &account, &device, &space, &rec.signed, rep);
                return Ok(());
            }
            if (self.communities_removed.get(&space)).is_some_and(|r| r.contains(&account)) {
                return Ok(());
            }
            members.push(account);
            members.sort();
        }
        self.community_next(ctx, &space, None, Some(members), None, rep)?;
        rep.events.push(GroupEvent::CommunityChanged {
            conversation_id: conv.to_vec(),
        });
        Ok(())
    }

    /// A group's say (kind 22). The sender is authenticated by the group.
    pub(super) fn community_received(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        sender_caps: &BTreeSet<String>,
        ev: &events::Event,
        rep: &mut GroupReply,
    ) {
        let bytes = |k| ev.body.get(k).ok().and_then(|v| v.b().ok()).map(hex);
        let name = (ev.body.get(1).ok())
            .and_then(|v| v.t().ok())
            .and_then(clean_name);
        let (Some(space), Some(name), Some(maker), Some(host), Some(&V::Bool(linked))) =
            (bytes(0), name, bytes(2), bytes(3), ev.body.opt(4))
        else {
            rep.events.push(GroupEvent::Dropped("bad_community"));
            return;
        };
        if !sender_caps.contains(CAP_GROUP_SAYS) {
            rep.events.push(GroupEvent::Dropped("not_authorized"));
            return;
        }
        let room = h(conv);
        if linked {
            self.group_community.insert(
                room.clone(),
                GroupCommunity {
                    space_id: space,
                    linked: true,
                    name,
                    maker,
                    host,
                },
            );
        } else if let Some(c) = self.group_community.get_mut(&room)
            && c.space_id == space
        {
            c.linked = false;
            // Nobody answers a question asked through a group that is out: with no other group of it here, it can be asked
            // again when one comes back.
            if !(self.group_community.values()).any(|c| c.linked && c.space_id == space) {
                self.communities_asked.remove(&space);
            }
            // a group left a community this person made: it stops listing it
            let listed = self
                .communities
                .get(&space)
                .is_some_and(|c| c.groups.iter().any(|g| g.conversation_id == room));
            if listed && self.community_mine(&ctx.my_account, &space).is_ok() {
                let _ = self.community_remove(ctx, &space, conv, rep);
            }
        }
        rep.events.push(GroupEvent::CommunityChanged {
            conversation_id: conv.to_vec(),
        });
    }

    /// Whether `me` runs or is in the community held as `space`.
    fn community_in(&self, me: &str, space: &str) -> bool {
        self.communities
            .get(space)
            .is_some_and(|c| c.governance.iter().chain(&c.members).any(|a| a == me))
    }

    /// The community a group says it is part of, and how this person stands to it.
    pub(super) fn community_of(&self, me: &str, conv: &[u8]) -> Option<CommunityRef> {
        let c = self.group_community.get(&h(conv)).filter(|c| c.linked)?;
        Some(CommunityRef {
            id: c.space_id.clone(),
            name: self
                .communities
                .get(&c.space_id)
                .map_or_else(|| c.name.clone(), |rec| rec.name.clone()),
            member: self.community_in(me, &c.space_id),
            asked: self.communities_asked.contains(&c.space_id),
        })
    }

    /// The communities this person made or is in.
    pub(super) fn community_views(
        &self,
        me: &str,
        joined: &BTreeMap<String, String>,
    ) -> Vec<CommunityView> {
        let mut all: Vec<CommunityView> = self
            .communities
            .iter()
            .filter(|(id, _)| self.community_in(me, id))
            .map(|(id, rec)| {
                let mut groups: Vec<CommunityGroupView> = rec
                    .groups
                    .iter()
                    .map(|g| {
                        // a group this person is in goes by its name now, before the maker's device has said it
                        let now = joined.get(&g.conversation_id);
                        let joined = now.is_some();
                        CommunityGroupView {
                            conversation_id: g.conversation_id.clone(),
                            name: now.unwrap_or(&g.name).clone(),
                            announcements: g.announcements,
                            joined,
                            link: g.link.clone().filter(|_| !joined),
                        }
                    })
                    .collect();
                groups
                    .sort_by(|a, b| (!a.announcements, &a.name).cmp(&(!b.announcements, &b.name)));
                let mine = rec.governance.iter().any(|a| a == me);
                let person = |account: &Hex, removed: bool| CommunityPerson {
                    account: account.clone(),
                    name: self.group_contact_name(account),
                    removed,
                };
                let mut people: Vec<CommunityPerson> = Vec::new();
                if mine {
                    people.extend(rec.members.iter().map(|a| person(a, false)));
                    let removed = self.communities_removed.get(id).into_iter().flatten();
                    people.extend(removed.map(|a| person(a, true)));
                    people.sort_by(|a, b| {
                        (a.removed, &a.name, &a.account).cmp(&(b.removed, &b.name, &b.account))
                    });
                }
                CommunityView {
                    id: id.clone(),
                    name: rec.name.clone(),
                    mine,
                    groups,
                    people,
                }
            })
            .collect();
        all.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
        all
    }
}
