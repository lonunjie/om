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
//! accounts in its governance, its admins, can change (ADR-0467; [`crate::space_admins`] combines two changes made at
//! once). The group's say is the `linked` flag of the event, which counts only from a member who may edit the group's
//! profile. Either side ends it.

use super::*;
use crate::crypto::sig::{self, ROLE_DEVICE, ds_sig};
use crate::crypto::{PROFILE_V1, cbor};
use crate::groups::member_invite::{open as open_signed, sign as sign_object};
use crate::space_admins::{self, Admit, Change, Head, Id, Ids};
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
/// The one role of a community, its admins'. Other members hold none.
const ADMIN_ROLE: &[u8; 16] = b"om-community-adm";
const CHILD_ROOM: u64 = 1;
const MAX_SIGNED: usize = 61_440;
const MAX_ADMINS: usize = 64;
/// Requests to join one community that wait for it to be off hold.
const MAX_WAITING: usize = 64;
/// Communities one device keeps.
const MAX_COMMUNITIES: usize = 128;
/// Characters of a community's name.
const MAX_NAME: usize = 64;

/// A community as this device holds it: the versions it keeps and what they say together. `version`, `hash`, `signed`,
/// `host` and `by` are of the newest one; more than one is held only after two admins changed it at once (ADR-0467).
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
    /// The account of that device.
    #[serde(default)]
    pub by: Hex,
    /// The admins: the accounts that may change it.
    pub governance: Vec<Hex>,
    /// The other accounts in it.
    #[serde(default)]
    pub members: Vec<Hex>,
    pub groups: Vec<CommunityGroup>,
    /// The other versions held, which the newest does not follow.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rivals: Vec<SignedState>,
    /// On hold: only removals until an admin resolves it.
    #[serde(default)]
    pub conflict: bool,
    /// Removals of admins this device verified, as (signer, who was taken out): they keep an old version signed by one
    /// of them from changing the admins.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub proofs: Vec<(Hex, Hex)>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedState {
    pub signed: Hex,
    /// The account of the device whose signature was checked when it arrived.
    pub by: Hex,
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
    /// This person is one of its admins and may change it.
    pub mine: bool,
    pub groups: Vec<CommunityGroupView>,
    /// For an admin (ADR-0424, ADR-0467): the admins, this person among them, the other people in it, and those taken
    /// out. Empty for a member.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub people: Vec<CommunityPerson>,
    /// Two admins changed it at once and it waits to be resolved.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub on_hold: bool,
    /// The versions an admin can keep, while on hold.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<CommunityChoice>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityPerson {
    pub account: String,
    /// The name this device's contacts give them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub removed: bool,
    pub admin: bool,
    /// This person.
    pub me: bool,
    /// This person may take them out: not an admin made before them.
    pub removable: bool,
}

/// One side of a hold: what the community would be if it is kept.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityChoice {
    pub id: String,
    pub name: String,
    /// Who made this version.
    pub by: CommunityPerson,
    pub admins: Vec<CommunityPerson>,
    pub groups: Vec<String>,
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

/// What one version of a community says.
#[derive(Clone)]
struct Draft {
    name: String,
    admins: Ids,
    members: Ids,
    groups: Vec<CommunityGroup>,
    /// The admins in the order they were first made.
    order: Vec<Id>,
}

/// One change an admin makes.
enum Op {
    Rename(String),
    PutGroup(CommunityGroup),
    DropGroup(Hex),
    PutMember(Id),
    /// `left`: by their own choice, which does not keep them out.
    DropMember {
        account: Id,
        left: bool,
    },
    MakeAdmin(Id),
    DropAdmin(Id),
    /// The same again, signed by this device.
    Same,
}

impl Op {
    /// It only takes away, so it stays possible while the community is on hold (ADR-0122 rule 1).
    fn reduces(&self) -> bool {
        matches!(
            self,
            Op::DropGroup(_) | Op::DropMember { .. } | Op::DropAdmin(_) | Op::Same
        )
    }

    fn apply(self, draft: &mut Draft, change: &mut Change) {
        // joining carries no authority, so two people let in at once never put it on hold
        change.adds = !self.reduces() && !matches!(self, Op::PutMember(_));
        match self {
            Op::Rename(name) => draft.name = name,
            Op::PutGroup(group) => {
                if group.announcements {
                    for other in &mut draft.groups {
                        other.announcements = false;
                    }
                }
                draft
                    .groups
                    .retain(|x| x.conversation_id != group.conversation_id);
                draft.groups.push(group);
            }
            Op::DropGroup(room) => {
                draft.groups.retain(|x| x.conversation_id != room);
                change.children_removed.extend(id32(&room));
            }
            Op::PutMember(account) => {
                if !draft.admins.contains(&account) {
                    draft.members.insert(account);
                }
            }
            Op::DropMember { account, left } => {
                draft.members.remove(&account);
                if draft.admins.remove(&account) {
                    change.admins_removed.insert(account);
                }
                if left {
                    change.members_left.insert(account);
                } else {
                    change.members_removed.insert(account);
                }
            }
            Op::MakeAdmin(account) => {
                draft.members.remove(&account);
                draft.admins.insert(account);
                if !draft.order.contains(&account) {
                    draft.order.push(account);
                }
                change.admins_added.insert(account);
            }
            Op::DropAdmin(account) => {
                if draft.admins.remove(&account) {
                    draft.members.insert(account);
                    change.admins_removed.insert(account);
                }
            }
            Op::Same => {}
        }
    }
}

fn id32(x: &str) -> Option<Id> {
    un(x).ok()?.try_into().ok()
}

fn hexes(ids: &Ids) -> Vec<Hex> {
    ids.iter().map(|i| hex(i)).collect()
}

/// The canonical body of a community's state.
fn state_body(
    space: &[u8],
    version: u64,
    prev: Option<[u8; 32]>,
    draft: &Draft,
    log: &[Change],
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
    body.push((5, V::M(vec![(0, V::T(draft.name.clone()))])));
    let mut people: Vec<V> = (draft.admins.iter())
        .map(|a| {
            V::M(vec![
                (0, account_ref(a)),
                (1, V::A(vec![V::B(ADMIN_ROLE.to_vec())])),
            ])
        })
        .chain((draft.members.iter()).map(|m| V::M(vec![(0, account_ref(m))])))
        .collect();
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
    if !draft.groups.is_empty() {
        let mut links = Vec::new();
        for g in &draft.groups {
            links.push(V::M(vec![
                (0, V::U(CHILD_ROOM)),
                (1, V::B(un(&g.conversation_id)?)),
                (3, V::B(evidence_of(g))),
            ]));
        }
        body.push((8, V::A(links)));
    }
    let mut governance: Vec<V> = draft.admins.iter().map(|a| account_ref(a)).collect();
    governance.sort_by_key(cbor::encode);
    body.push((9, V::M(vec![(0, V::A(governance)), (1, V::U(1))])));
    body.push((
        23,
        V::TM(vec![(
            space_admins::LOG_EXTENSION.to_string(),
            space_admins::log_entry(log, &draft.order),
        )]),
    ));
    Ok(cbor::encode(&V::M(body)))
}

/// What a state keeps beside a listed group: its name, whether it is the announcements group, and its link.
fn evidence_of(g: &CommunityGroup) -> Vec<u8> {
    let mut evidence = vec![(0, V::T(g.name.clone())), (1, V::Bool(g.announcements))];
    if let Some(link) = &g.link {
        evidence.push((2, V::T(link.clone())));
    }
    cbor::encode(&V::M(evidence))
}

fn group_of(room: &Id, evidence: &[u8]) -> Option<CommunityGroup> {
    let evidence = cbor::decode(evidence).ok()?;
    Some(CommunityGroup {
        conversation_id: hex(room),
        name: clean_name(evidence.get(0).ok()?.t().ok()?)?,
        announcements: matches!(evidence.opt(1), Some(&V::Bool(true))),
        link: evidence
            .opt(2)
            .and_then(|l| l.t().ok())
            .filter(|l| crate::groups::link::LinkText::parse(l).is_ok())
            .map(str::to_string),
    })
}

/// The groups a state lists. A child this version cannot read is left out.
fn children_in(body: &V) -> Vec<space_admins::Child> {
    let Some(V::A(links)) = body.opt(8) else {
        return Vec::new();
    };
    links
        .iter()
        .filter_map(|l| {
            if l.get(0).ok()?.u().ok()? != CHILD_ROOM {
                return None;
            }
            let room: Id = l.get(1).ok()?.b().ok()?.try_into().ok()?;
            let evidence = l.get(3).ok()?.b().ok()?.to_vec();
            group_of(&room, &evidence)?;
            Some((room, evidence))
        })
        .collect()
}

/// A version this device holds.
#[derive(Clone)]
struct Held {
    head: Head,
    signed: Hex,
    device: Hex,
}

/// What a signed state says, its signature aside, taking `by` as the account that signed it.
fn read_state(signed: &[u8], by: &str) -> Option<(SpaceState, Held)> {
    if signed.len() > MAX_SIGNED {
        return None;
    }
    let v = cbor::decode(signed).ok()?;
    let body = v.get(1).ok()?.b().ok()?;
    let [entry] = v.get(2).ok()?.a().ok()? else {
        return None;
    };
    let device = hex(entry.get(0).ok()?.b().ok()?);
    let state = SpaceState::from_body(body).ok()?;
    let v = cbor::decode(body).ok()?;
    let name = clean_name(v.get(5).ok()?.get(0).ok()?.t().ok()?)?;
    let accounts = |ids: &mut dyn Iterator<Item = &(u64, Vec<u8>)>| -> Ids {
        ids.filter(|p| p.0 == 1)
            .filter_map(|p| p.1.as_slice().try_into().ok())
            .collect()
    };
    let admins = accounts(&mut state.governance.iter());
    let mut members = accounts(&mut state.members.keys());
    members.retain(|a| !admins.contains(a));
    let log = space_admins::read_log(v.opt(23), state.hash, state.prev, id32(by)?)?;
    let head = Head {
        hash: state.hash,
        version: state.version,
        by: id32(by)?,
        name,
        admins,
        members,
        children: children_in(&v),
        log,
        order: space_admins::read_order(v.opt(23), id32(by)?)?,
    };
    let held = Held {
        head,
        signed: hex(signed),
        device,
    };
    Some((state, held))
}

/// A signed state that arrived: its one signature, by a device in `dir`, the account of that device, and what it says.
fn open_state(
    signed: &[u8],
    dir: &BTreeMap<String, GroupDeviceRec>,
) -> Option<(SpaceState, String, Held)> {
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
    let (state, held) = read_state(signed, &rec.account)?;
    Some((state, rec.account.clone(), held))
}

/// An admin takes out nobody who was made an admin before them (ADR-0467 rule 7).
fn community_may_remove(rec: &CommunityRec, me: &[u8], target: &Id) -> R<()> {
    let order = space_admins::order(&heads_of(&held_of(rec)));
    let me = id32(&h(me)).ok_or(GroupError("record_corrupt"))?;
    if !space_admins::outranks(&order, &me, target) {
        return err("community_senior_admin");
    }
    Ok(())
}

/// The versions behind a record.
fn held_of(rec: &CommunityRec) -> Vec<Held> {
    let newest = SignedState {
        signed: rec.signed.clone(),
        by: rec.by.clone(),
    };
    std::iter::once(&newest)
        .chain(&rec.rivals)
        .filter_map(|s| Some(read_state(&un(&s.signed).ok()?, &s.by)?.1))
        .collect()
}

fn heads_of(held: &[Held]) -> Vec<Head> {
    held.iter().map(|h| h.head.clone()).collect()
}

fn proofs_of(rec: &CommunityRec) -> Vec<space_admins::Proof> {
    (rec.proofs.iter())
        .filter_map(|(by, target)| Some((id32(by)?, id32(target)?)))
        .collect()
}

/// The verified removals once `version` is taken in: its own are added, and one it makes an admin again is cleared.
fn proofs_with(
    mut proofs: Vec<space_admins::Proof>,
    version: &Head,
    order: &[Id],
) -> Vec<space_admins::Proof> {
    if let Some(change) = version.log.first() {
        proofs.retain(|(_, target)| !change.admins_added.contains(target));
    }
    for proof in space_admins::proofs_of(version, order) {
        if !proofs.contains(&proof) {
            proofs.push(proof);
        }
    }
    let over = proofs.len().saturating_sub(space_admins::MAX_ORDER);
    proofs.drain(..over);
    proofs
}

/// The record of the versions held (at least one).
fn record(held: &[Held], proofs: &[space_admins::Proof]) -> CommunityRec {
    let heads = heads_of(held);
    let view = space_admins::view(&heads, proofs);
    let first = space_admins::primary(&heads);
    let newest = &held[first];
    CommunityRec {
        name: view.name,
        version: newest.head.version,
        hash: hex(&newest.head.hash),
        signed: newest.signed.clone(),
        host: newest.device.clone(),
        by: hex(&newest.head.by),
        governance: hexes(&view.admins),
        members: hexes(&view.members),
        groups: view
            .children
            .iter()
            .filter_map(|(room, evidence)| group_of(room, evidence))
            .collect(),
        rivals: held
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != first)
            .map(|(_, h)| SignedState {
                signed: h.signed.clone(),
                by: hex(&h.head.by),
            })
            .collect(),
        conflict: view.conflict,
        proofs: (proofs.iter())
            .map(|(by, target)| (hex(by), hex(target)))
            .collect(),
    }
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
        let me = id32(&h(&ctx.my_account)).ok_or(GroupError("record_corrupt"))?;
        let draft = Draft {
            name,
            admins: Ids::from([me]),
            members: Ids::new(),
            groups: Vec::new(),
            order: vec![me],
        };
        let change = Change {
            by: me,
            adds: true,
            ..Change::default()
        };
        let made = self.community_sign(ctx, &space, 1, None, &draft, &[], change)?;
        self.communities.insert(hex(&space), record(&[made], &[]));
        rep.events.push(GroupEvent::CommunityMade {
            space_id: space.to_vec(),
        });
        Ok(())
    }

    /// Sign a version of `space` that follows `parents`.
    #[allow(clippy::too_many_arguments)]
    fn community_sign(
        &self,
        ctx: &mut GroupCtx<'_>,
        space: &[u8],
        version: u64,
        prev: Option<[u8; 32]>,
        draft: &Draft,
        parents: &[&Head],
        change: Change,
    ) -> R<Held> {
        let mut log = space_admins::next_log(parents, change);
        let device = ctx.engine.device_id().to_vec();
        loop {
            let body = state_body(space, version, prev, draft, &log)?;
            SpaceState::from_body(&body).map_err(|_| GroupError("too_many"))?;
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
            // a long log gives way to what the state says
            if signed.len() > MAX_SIGNED {
                if log.len() > 1 {
                    log.truncate(log.len() / 2);
                    continue;
                }
                return err("too_many");
            }
            let (_, held) =
                read_state(&signed, &h(&ctx.my_account)).ok_or(GroupError("record_corrupt"))?;
            return Ok(held);
        }
    }

    /// The community `space`, which this person may change.
    fn community_mine(&self, me: &[u8], space: &str) -> R<CommunityRec> {
        let rec = self.communities.get(space).ok_or(GroupError("not_found"))?;
        if !rec.governance.contains(&h(me)) {
            return err("not_authorized");
        }
        Ok(rec.clone())
    }

    /// Sign the next version with one change and send it to everyone who is, or was until now, in the community. While on
    /// hold only a removal is signed, on the newest version alone.
    fn community_next(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        op: Op,
        rep: &mut GroupReply,
    ) -> R<()> {
        let rec = self.community_mine(&ctx.my_account, space)?;
        if rec.conflict && !op.reduces() {
            return err("community_on_hold");
        }
        let held = held_of(&rec);
        let heads = heads_of(&held);
        let first = space_admins::primary(&heads);
        let newest = heads.get(first).ok_or(GroupError("record_corrupt"))?;
        let proofs = proofs_of(&rec);
        let order = space_admins::order(&heads);
        let (draft, parents): (Draft, Vec<&Head>) = if rec.conflict {
            // never on a version whose signer another one took out: signing after it would give it back its additions
            let newest = space_admins::choices(&heads, &proofs)
                .into_iter()
                .filter_map(|i| heads.get(i))
                .min_by_key(|h| (std::cmp::Reverse(h.version), h.hash))
                .unwrap_or(newest);
            let draft = Draft {
                name: newest.name.clone(),
                admins: newest.admins.clone(),
                members: newest.members.clone(),
                groups: (newest.children.iter())
                    .filter_map(|(room, evidence)| group_of(room, evidence))
                    .collect(),
                order,
            };
            (draft, vec![newest])
        } else {
            let view = space_admins::view(&heads, &proofs);
            let draft = Draft {
                name: rec.name.clone(),
                admins: view.admins,
                members: view.members,
                groups: rec.groups.clone(),
                order,
            };
            (draft, heads.iter().collect())
        };
        self.community_publish(ctx, space, &rec, &held, draft, &parents, op, rep)
    }

    #[allow(clippy::too_many_arguments)]
    fn community_publish(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        before: &CommunityRec,
        held: &[Held],
        mut draft: Draft,
        parents: &[&Head],
        op: Op,
        rep: &mut GroupReply,
    ) -> R<()> {
        let me = id32(&h(&ctx.my_account)).ok_or(GroupError("record_corrupt"))?;
        let mut change = Change {
            by: me,
            ..Change::default()
        };
        op.apply(&mut draft, &mut change);
        let newest = (held.iter().map(|h| &h.head))
            .max_by_key(|h| h.version)
            .ok_or(GroupError("record_corrupt"))?;
        let first = space_admins::primary(&heads_of(held));
        let made = self.community_sign(
            ctx,
            &un(space)?,
            newest.version + 1,
            Some(held[first].head.hash),
            &draft,
            parents,
            change,
        )?;
        let mut now: Vec<Held> = held
            .iter()
            .filter(|h| !parents.iter().any(|p| p.hash == h.head.hash))
            .cloned()
            .collect();
        let proofs = proofs_with(proofs_of(before), &made.head, &made.head.order);
        now.push(made);
        self.communities
            .insert(space.to_string(), record(&now, &proofs));
        self.community_push(ctx, space, before, rep);
        self.community_after(ctx, space, rep);
        Ok(())
    }

    /// Settle a hold by keeping one side. What any side removed stays removed and people who joined stay.
    pub(super) fn community_resolve(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        keep: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let rec = self.community_mine(&ctx.my_account, space)?;
        if !rec.conflict {
            return err("not_found");
        }
        let held = held_of(&rec);
        let heads = heads_of(&held);
        let proofs = proofs_of(&rec);
        let chosen = space_admins::choices(&heads, &proofs)
            .into_iter()
            .find(|&i| hex(&heads[i].hash) == keep)
            .ok_or(GroupError("not_found"))?;
        let now = space_admins::view(&heads, &proofs);
        let kept = space_admins::resolved(&heads, &proofs, chosen);
        let me = id32(&h(&ctx.my_account)).ok_or(GroupError("record_corrupt"))?;
        let change = Change {
            by: me,
            adds: true,
            admins_added: kept.admins.difference(&now.admins).copied().collect(),
            admins_removed: now.admins.difference(&kept.admins).copied().collect(),
            ..Change::default()
        };
        let draft = Draft {
            name: kept.name,
            admins: kept.admins,
            members: kept.members,
            groups: (kept.children.iter())
                .filter_map(|(room, evidence)| group_of(room, evidence))
                .collect(),
            order: space_admins::order(&heads),
        };
        let first = space_admins::primary(&heads);
        let version = heads.iter().map(|h| h.version).max().unwrap_or(0) + 1;
        let parents: Vec<&Head> = heads.iter().collect();
        let made = self.community_sign(
            ctx,
            &un(space)?,
            version,
            Some(heads[first].hash),
            &draft,
            &parents,
            change,
        )?;
        let proofs = proofs_with(proofs, &made.head, &made.head.order);
        self.communities
            .insert(space.to_string(), record(&[made], &proofs));
        self.community_push(ctx, space, &rec, rep);
        self.community_after(ctx, space, rep);
        for g in &rec.groups {
            if let Ok(id) = un(&g.conversation_id) {
                rep.events.push(GroupEvent::CommunityChanged {
                    conversation_id: id,
                });
            }
        }
        Ok(())
    }

    /// Make a member an admin (ADR-0467). They can then do all an admin can, for this community and nothing else.
    pub(super) fn community_make_admin(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        account: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let held = self.community_mine(&ctx.my_account, space)?;
        if !held.members.iter().any(|a| a == account) {
            return err("not_found");
        }
        if held.governance.len() >= MAX_ADMINS
            || space_admins::order(&heads_of(&held_of(&held))).len() >= space_admins::MAX_ORDER
        {
            return err("too_many");
        }
        let id = id32(account).ok_or(GroupError("not_found"))?;
        self.community_next(ctx, space, Op::MakeAdmin(id), rep)
    }

    /// Stop an admin, or step down: they stay a member. The last admin cannot.
    pub(super) fn community_drop_admin(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        account: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let held = self.community_mine(&ctx.my_account, space)?;
        if !held.governance.iter().any(|a| a == account) {
            return err("not_found");
        }
        if held.governance.len() < 2 {
            return err("community_last_admin");
        }
        let id = id32(account).ok_or(GroupError("not_found"))?;
        community_may_remove(&held, &ctx.my_account, &id)?;
        self.community_next(ctx, space, Op::DropAdmin(id), rep)
    }

    /// What an admin's device does once the community changed: answer those who waited for a hold to end, and have a
    /// group that names someone who is no longer an admin name one who is.
    fn community_after(&mut self, ctx: &mut GroupCtx<'_>, space: &str, rep: &mut GroupReply) {
        let Ok(rec) = self.community_mine(&ctx.my_account, space) else {
            self.communities_waiting.remove(space);
            return;
        };
        if rec.conflict {
            return;
        }
        for (room, account, device) in self.communities_waiting.remove(space).unwrap_or_default() {
            // one that can no longer be answered is asked again by its person
            let _ = self.community_admit(ctx, space, &room, &account, &device, rep);
        }
        for group in &rec.groups {
            let stale = self
                .group_community
                .get(&group.conversation_id)
                .is_some_and(|c| {
                    c.linked && c.space_id == space && !rec.governance.contains(&c.maker)
                });
            let Ok(conv) = un(&group.conversation_id) else {
                continue;
            };
            if stale && self.community_may_speak_for(ctx, &conv).is_ok() {
                self.community_tell(ctx, &conv, space, true, rep);
            }
        }
    }

    /// Let in someone who asked through `room`, on an admin's device.
    fn community_admit(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        room: &str,
        account: &str,
        device: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let rec = self.community_mine(&ctx.my_account, space)?;
        if rec.governance.iter().any(|a| a == account) {
            return Ok(());
        }
        // who is in one of its groups may join it
        if !rec.groups.iter().any(|g| g.conversation_id == room) {
            return err("not_authorized");
        }
        if rec.members.iter().any(|a| a == account) {
            // a newcomer takes it only from the admin its group names: sign it again if another one signed it
            if rec.by != h(&ctx.my_account) && !rec.conflict {
                return self.community_next(ctx, space, Op::Same, rep);
            }
            self.community_send(room, account, device, space, &rec.signed, rep);
            return Ok(());
        }
        if (self.communities_removed.get(space)).is_some_and(|r| r.contains(account)) {
            return Ok(());
        }
        if rec.conflict {
            let waiting = self
                .communities_waiting
                .entry(space.to_string())
                .or_default();
            if waiting.len() < MAX_WAITING {
                waiting.insert((room.into(), account.into(), device.into()));
            }
            return Ok(());
        }
        let id = id32(account).ok_or(GroupError("not_found"))?;
        self.community_next(ctx, space, Op::PutMember(id), rep)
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
        // also a group only one side of a hold still lists: it carries the news of the resolution
        let listed = (held_of(before).into_iter().chain(held_of(rec)))
            .flat_map(|v| v.head.children)
            .map(|(room, _)| hex(&room));
        let rooms: BTreeSet<String> = (rec.groups.iter().chain(&before.groups))
            .map(|g| g.conversation_id.clone())
            .chain(listed)
            .collect();
        let accounts: BTreeSet<&Hex> = (rec.governance.iter())
            .chain(&rec.members)
            .chain(&before.governance)
            .chain(&before.members)
            .collect();
        let me = ctx.engine.device_id().to_vec();
        for version in held_of(rec) {
            // a version is checked against the directory of the group that carries it, so its signer must be there
            let rooms: Vec<String> = (rooms.iter())
                .filter(|r| un(r).is_ok_and(|c| self.group_dir(&c).contains_key(&version.device)))
                .cloned()
                .collect();
            for account in &accounts {
                if let Some((room, devices)) = self.community_reach(&rooms, account, &me) {
                    for device in devices {
                        self.community_send(&room, account, &device, space, &version.signed, rep);
                    }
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
        // A community admin's device names itself; a group admin who is not one passes on what the group was told.
        let mine = self
            .community_mine(&ctx.my_account, space)
            .ok()
            .map(|c| (c.name, h(&ctx.my_account), h(ctx.engine.device_id())));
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
        self.community_mine(&ctx.my_account, space)?;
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
        let group = CommunityGroup {
            conversation_id: room,
            name,
            announcements,
            link,
        };
        self.community_next(ctx, space, Op::PutGroup(group), rep)?;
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
        self.community_next(ctx, space, Op::Rename(name.clone()), rep)?;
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

    /// Take a member, admin or not, out of a community. Their devices get the version without them and forget the
    /// community; asking to join again is not answered until they are added back.
    pub(super) fn community_remove_member(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        account: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let held = self.community_mine(&ctx.my_account, space)?;
        if account == h(&ctx.my_account) {
            return err("not_authorized");
        }
        if !(held.members.iter())
            .chain(&held.governance)
            .any(|a| a == account)
        {
            return err("not_found");
        }
        let id = id32(account).ok_or(GroupError("not_found"))?;
        community_may_remove(&held, &ctx.my_account, &id)?;
        self.communities_removed
            .entry(space.to_string())
            .or_default()
            .insert(account.to_string());
        let op = Op::DropMember {
            account: id,
            left: false,
        };
        self.community_next(ctx, space, op, rep)
    }

    /// Put back someone an admin took out.
    pub(super) fn community_add_back(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        space: &str,
        account: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        self.community_mine(&ctx.my_account, space)?;
        if !(self.communities_removed.get(space)).is_some_and(|r| r.contains(account)) {
            return err("not_found");
        }
        let id = id32(account).ok_or(GroupError("not_found"))?;
        self.community_next(ctx, space, Op::PutMember(id), rep)?;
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
        if !held.groups.iter().any(|x| x.conversation_id == room) {
            return err("not_found");
        }
        self.community_next(ctx, space, Op::DropGroup(room), rep)?;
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
            // an admin's community stops listing it too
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
        // one device says it: the one that signed last, or, where that one is not in this group, another admin's
        let dir = self.group_dir(conv);
        let stale: Vec<String> = (self.communities.iter())
            .filter(|(_, c)| c.host == this || !dir.contains_key(&c.host))
            .filter(|(_, c)| (c.groups.iter()).any(|g| g.conversation_id == room && g.name != name))
            .map(|(space, _)| space.clone())
            .collect();
        for space in stale {
            let Ok(rec) = self.community_mine(&ctx.my_account, &space) else {
                continue;
            };
            let changed = (rec.groups.into_iter())
                .find(|g| g.conversation_id == room)
                .map(|g| CommunityGroup {
                    name: name.clone(),
                    ..g
                });
            let Some(changed) = changed else {
                continue;
            };
            // while on hold nothing is renamed
            if self
                .community_next(ctx, &space, Op::PutGroup(changed), rep)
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
            // a newcomer takes it only from the admin the group names: sign it again if another one signed it
            let signed_anew = rec.by != h(&ctx.my_account)
                && !rec.conflict
                && self.community_next(ctx, &space, Op::Same, rep).is_ok();
            if !signed_anew {
                self.community_push(ctx, &space, &rec, rep);
            }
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
        // the admin who signed it first, then any other
        let admins = std::iter::once(&rec.by)
            .filter(|a| rec.governance.contains(a))
            .chain(&rec.governance)
            .collect::<Vec<_>>();
        let route = admins.into_iter().find_map(|maker| {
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
        let log = new.head.log.clone();
        let held = self
            .communities
            .get(&space)
            .map(held_of)
            .unwrap_or_default();
        let now = if held.is_empty() {
            // first sight: our own community from another of our devices, or one a group of ours says this signer runs
            let proofs = proofs_with(Vec::new(), &new.head, &new.head.order);
            let rec = record(std::slice::from_ref(&new), &proofs);
            let expected = signer == me
                || self
                    .group_community
                    .values()
                    .any(|c| c.space_id == space && c.maker == signer);
            if !(rec.governance.contains(&me) || rec.members.contains(&me))
                || !expected
                || !rec.governance.contains(&signer)
                || self.communities.len() >= MAX_COMMUNITIES
            {
                rep.events.push(GroupEvent::Dropped("bad_community"));
                return Ok(());
            }
            rec
        } else {
            // after that only its admins change it, and it never goes back
            let proofs = self
                .communities
                .get(&space)
                .map(proofs_of)
                .unwrap_or_default();
            let keep = match space_admins::admit(&heads_of(&held), &proofs, &new.head) {
                Admit::Known => return Ok(()),
                Admit::Refused => {
                    rep.events.push(GroupEvent::Dropped("not_authorized"));
                    return Ok(());
                }
                Admit::Keep(keep) => keep,
            };
            let mut versions: Vec<Held> = keep.iter().map(|&i| held[i].clone()).collect();
            let mut heads = heads_of(&held);
            heads.push(new.head.clone());
            let proofs = proofs_with(proofs, &new.head, &space_admins::order(&heads));
            versions.push(new);
            record(&versions, &proofs)
        };
        // who an admin took out is not let back in by this device either
        let removed = self.communities_removed.entry(space.clone()).or_default();
        for change in log.iter().rev() {
            removed.extend(hexes(&change.members_removed));
        }
        removed.retain(|a| !now.members.contains(a) && !now.governance.contains(a));
        if removed.is_empty() {
            self.communities_removed.remove(&space);
        }
        self.communities_asked.remove(&space);
        if now.governance.contains(&me) || now.members.contains(&me) {
            self.communities.insert(space.clone(), now);
            self.community_after(ctx, &space, rep);
        } else {
            self.communities.remove(&space);
            self.communities_removed.remove(&space);
            self.communities_waiting.remove(&space);
        }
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
        if request.leave {
            // an admin steps down first
            let Some(id) = id32(&account).filter(|_| rec.members.contains(&account)) else {
                return Ok(());
            };
            let op = Op::DropMember {
                account: id,
                left: true,
            };
            self.community_next(ctx, &space, op, rep)?;
        } else {
            self.community_admit(ctx, &space, &room, &account, &device, rep)?;
        }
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
                let order = if mine {
                    space_admins::order(&heads_of(&held_of(rec)))
                } else {
                    Vec::new()
                };
                let person = |account: &str, removed: bool, admin: bool| CommunityPerson {
                    account: account.to_string(),
                    name: self.group_contact_name(account),
                    removed,
                    admin,
                    me: account == me,
                    removable: !admin
                        || (id32(me).zip(id32(account))).is_some_and(|(by, target)| {
                            space_admins::outranks(&order, &by, &target)
                        }),
                };
                let mut people: Vec<CommunityPerson> = Vec::new();
                let mut choices = Vec::new();
                if mine {
                    people.extend(rec.governance.iter().map(|a| person(a, false, true)));
                    people.extend(rec.members.iter().map(|a| person(a, false, false)));
                    let removed = self.communities_removed.get(id).into_iter().flatten();
                    people.extend(removed.map(|a| person(a, true, false)));
                    people.sort_by(|a, b| {
                        (a.removed, !a.admin, !a.me, &a.name, &a.account)
                            .cmp(&(b.removed, !b.admin, !b.me, &b.name, &b.account))
                    });
                    if rec.conflict {
                        let heads = heads_of(&held_of(rec));
                        let proofs = proofs_of(rec);
                        for i in space_admins::choices(&heads, &proofs) {
                            let kept = space_admins::resolved(&heads, &proofs, i);
                            choices.push(CommunityChoice {
                                id: hex(&heads[i].hash),
                                by: person(&hex(&heads[i].by), false, true),
                                admins: (kept.admins.iter())
                                    .map(|a| person(&hex(a), false, true))
                                    .collect(),
                                groups: (kept.children.iter())
                                    .filter_map(|(room, e)| group_of(room, e))
                                    .map(|g| g.name)
                                    .collect(),
                                name: kept.name,
                            });
                        }
                    }
                }
                CommunityView {
                    id: id.clone(),
                    name: rec.name.clone(),
                    mine,
                    groups,
                    people,
                    on_hold: rec.conflict,
                    choices,
                }
            })
            .collect();
        all.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
        all
    }
}
