// SPDX-License-Identifier: MPL-2.0
//! Group carriage, Package 2b (ADR-0189 sections 1.4, 2 and 3): three accounts joining one Room, a messaging-only
//! device joining, a Commit held until an account head arrives, G10 acceptance owned by Core, and the Room defaults
//! with their tightening and loosening announced. Real Cores over the loopback network; the engine is the test-only
//! fake by default and stock OpenMLS with `--features groups-openmls`. Deposit and polling are the host's (Package 3):
//! a `Sealed.wrapper` is handed to the destination Core directly, exactly the bytes the host would deposit.

mod common;

use om_core::api::*;
use om_core::crypto::hex;
use om_core::groups::carriage::{self as cg, *};
use om_core::groups::flow::*;
use om_core::groups::room::{self, Setting};
use om_core::groups::{GroupError, GroupState, Principal};
use om_core::host::Step;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};
use std::collections::BTreeMap;

struct P {
    rt: Runtime,
    ctx: ProfileExecutionContext,
    /// peer index -> the relationship id with that peer
    rels: BTreeMap<usize, String>,
}

fn mk(net: &LoopbackNetwork, name: &str, label: &str) -> P {
    mk_with_media(net, name, label, false)
}

fn mk_with_media(net: &LoopbackNetwork, name: &str, label: &str, expressive: bool) -> P {
    let mut rt = Runtime::new(name, net);
    if expressive {
        rt.core.enable_expressive_media();
    }
    let ctx = common::create_profile(&mut rt, &format!("p-{name}"), label);
    P {
        rt,
        ctx,
        rels: BTreeMap::new(),
    }
}

fn convs(p: &P) -> Vec<String> {
    let l: Vec<ConversationSummary> =
        p.rt.query(Query::GetConversationList { ctx: p.ctx.clone() });
    l.into_iter().map(|c| c.id).collect()
}

/// `a` invites `b` and the two become Active contacts (a fresh pair: the newest conversation of each).
fn connect(ps: &mut [P], ai: usize, bi: usize) {
    let (before_a, before_b) = (convs(&ps[ai]), convs(&ps[bi]));
    let op = format!("inv-{ai}-{bi}");
    ps[ai]
        .rt
        .dispatch(&ps[ai].ctx, &op, IntentBody::CreateInvite);
    let (c, _) = (ps[ai].ctx.clone(), 0);
    ps[ai].rt.flush_net(&c);
    let link = ps[ai]
        .rt
        .query::<Option<InviteView>>(Query::GetInvite {
            ctx: c,
            operation_id: op,
        })
        .unwrap()
        .link;
    let bctx = ps[bi].ctx.clone();
    ps[bi].rt.dispatch(
        &bctx,
        &format!("acc-{ai}-{bi}"),
        IntentBody::AcceptInvitation { link },
    );
    settle_pair(ps, ai, bi);
    let actx = ps[ai].ctx.clone();
    let intros: Vec<IntroductionRequest> = ps[ai]
        .rt
        .query(Query::GetIntroductions { ctx: actx.clone() });
    ps[ai].rt.dispatch(
        &actx,
        &format!("intro-{ai}-{bi}"),
        IntentBody::AcceptIntroduction {
            request_id: intros.last().unwrap().id.clone(),
        },
    );
    settle_pair(ps, ai, bi);
    let new = |p: &P, before: &[String]| {
        let n: Vec<String> = convs(p)
            .into_iter()
            .filter(|c| !before.contains(c))
            .collect();
        assert_eq!(n.len(), 1, "one new conversation");
        n[0].clone()
    };
    let (ra, rb) = (new(&ps[ai], &before_a), new(&ps[bi], &before_b));
    ps[ai].rels.insert(bi, ra);
    ps[bi].rels.insert(ai, rb);
}

fn settle_pair(ps: &mut [P], i: usize, j: usize) {
    let (lo, hi) = (i.min(j), i.max(j));
    let (left, right) = ps.split_at_mut(hi);
    let (a, b) = (&mut left[lo], &mut right[0]);
    settle_all(&mut [(&mut a.rt, &a.ctx), (&mut b.rt, &b.ctx)]);
}

fn settle_every(ps: &mut [P]) {
    let mut v: Vec<(&mut Runtime, &ProfileExecutionContext)> =
        ps.iter_mut().map(|p| (&mut p.rt, &p.ctx)).collect();
    // `settle_all` takes a slice of pairs
    let mut refs: Vec<(&mut Runtime, &ProfileExecutionContext)> = vec![];
    for (r, c) in v.drain(..) {
        refs.push((r, c));
    }
    settle_all(&mut refs);
}

fn trio() -> Vec<P> {
    let net = LoopbackNetwork::default();
    let mut ps = vec![
        mk(&net, "alice-2b", "Alice"),
        mk(&net, "bob-2b", "Bob"),
        mk(&net, "carol-2b", "Carol"),
    ];
    connect(&mut ps, 0, 1);
    connect(&mut ps, 0, 2);
    connect(&mut ps, 1, 2);
    ps
}

impl P {
    fn dob(&mut self, intent: GroupIntent) -> Result<GroupReply, GroupError> {
        let (out, step): (_, Step) = self.rt.core.group_do(&self.ctx, intent).unwrap();
        assert!(self.rt.settle(&step));
        let mut rep = out?;
        for r in self.settle_commits() {
            rep.events.extend(r.events);
            rep.out.extend(r.out);
        }
        Ok(rep)
    }
    /// What the host driver does after every durable step (G10): no report of acceptance, no relay acknowledgement.
    fn settle_commits(&mut self) -> Vec<GroupReply> {
        let mut all = vec![];
        loop {
            let (r, step) = self.rt.core.group_settle(&self.ctx).unwrap();
            assert!(self.rt.settle(&step));
            let r = r.unwrap();
            if r.is_empty() {
                return all;
            }
            all.extend(r);
        }
    }
    fn view(&self, q: GroupQuery) -> GroupView {
        self.rt.core.group_query(&self.ctx, q).unwrap().unwrap()
    }
    fn groups(&self) -> usize {
        match self.view(GroupQuery::Groups) {
            GroupView::Groups(g) => g.len(),
            _ => unreachable!(),
        }
    }
    fn conv(&self) -> Vec<u8> {
        match self.view(GroupQuery::Groups) {
            GroupView::Groups(g) => om_codec::cbor::unhex(&g[0].conversation_id),
            _ => unreachable!(),
        }
    }
    fn detail(&self, conv: &[u8]) -> GroupDetail {
        match self.view(GroupQuery::Group {
            conversation_id: conv.to_vec(),
        }) {
            GroupView::Group(d) => *d,
            _ => unreachable!(),
        }
    }
    fn notices(&self, conv: &[u8]) -> Vec<room::Notice> {
        match self.view(GroupQuery::Notices {
            conversation_id: conv.to_vec(),
        }) {
            GroupView::Notices(n) => n,
            _ => unreachable!(),
        }
    }
    fn texts(&self, conv: &[u8]) -> Vec<String> {
        match self.view(GroupQuery::Messages {
            conversation_id: conv.to_vec(),
        }) {
            GroupView::Messages(m) => m.into_iter().map(|x| x.text).collect(),
            _ => unreachable!(),
        }
    }
    fn send_lane(&mut self, rep: &GroupReply) {
        for o in &rep.out {
            if let Target::Relationship(rel) = &o.to
                && rel != OWN_DEVICES // Core sends these from its own lane
                && matches!(
                    *o.wire,
                    GroupWire::Invite { .. } | GroupWire::Accept { .. } | GroupWire::Decline { .. }
                )
            {
                self.rt.supply_routes(4);
                let (r, step) = self
                    .rt
                    .core
                    .group_lane_send(&self.ctx, rel, &o.wire)
                    .unwrap();
                r.unwrap();
                assert!(self.rt.settle(&step));
            }
        }
    }
    fn pump_lane(&mut self) -> Vec<GroupReply> {
        let (out, step) = self.rt.core.group_lane_pump(&self.ctx).unwrap();
        assert!(self.rt.settle(&step));
        let mut all: Vec<GroupReply> = out.into_iter().map(|(_, r)| r.unwrap()).collect();
        all.extend(self.settle_commits());
        all
    }
    fn seal(&mut self, o: &Outbound) -> Result<Vec<Sealed>, GroupError> {
        self.rt.supply_routes(4);
        let (r, step) = self.rt.core.group_frame_send(&self.ctx, o).unwrap();
        assert!(self.rt.settle(&step));
        r
    }
    fn open(&mut self, wrapper: &[u8]) -> Result<GroupReply, GroupError> {
        let (r, step) = self
            .rt
            .core
            .group_frame_receive(&self.ctx, wrapper)
            .unwrap();
        assert!(self.rt.settle(&step));
        let mut rep = r?;
        for x in self.settle_commits() {
            rep.events.extend(x.events);
            rep.out.extend(x.out);
        }
        Ok(rep)
    }
    fn device_hex(&self) -> String {
        let d: DevicesView = self.rt.query(Query::GetDevices {
            ctx: self.ctx.clone(),
        });
        d.devices.iter().find(|x| x.is_current).unwrap().id.clone()
    }
    fn outbox(&self) -> Vec<OutItem> {
        self.rt.core.group_outbox(&self.ctx).unwrap()
    }
    fn pending(&self) -> usize {
        self.rt.core.debug_app_state(&self.ctx).unwrap()["groupCarriage"]["pending"]
            .as_array()
            .unwrap()
            .len()
    }
    fn pending_retry(&mut self) -> Vec<GroupReply> {
        let (r, step) = self.rt.core.group_pending_retry(&self.ctx).unwrap();
        assert!(self.rt.settle(&step));
        r.unwrap()
    }
    fn pending_refresh(&mut self) {
        let step = self.rt.core.group_pending_refresh(&self.ctx).unwrap();
        assert!(self.rt.settle(&step));
    }
}

fn events(reps: &[GroupReply]) -> Vec<GroupEvent> {
    reps.iter().flat_map(|r| r.events.clone()).collect()
}

/// Take everything in `from`'s outbox in order, seal it, hand every wrapper to the destination device's Core, and
/// report the frames deposited. Returns what each destination answered: (destination index, result).
fn flush(ps: &mut [P], from: usize) -> Vec<(usize, Result<GroupReply, GroupError>)> {
    let mut got = vec![];
    let items = ps[from].outbox();
    let mut done = vec![];
    for it in items {
        let o = it.to_outbound().unwrap();
        let sealed = match ps[from].seal(&o) {
            Ok(s) => s,
            Err(e) => panic!("sealing {:?}: {e}", std::mem::discriminant(&*it.wire)),
        };
        for s in sealed {
            let to = (0..ps.len())
                .find(|i| ps[*i].device_hex() == hex(&s.device))
                .expect("a destination Core");
            // Only a frame for another device of the sender's own account goes without ringing (ADR-0408).
            let mine: DevicesView = ps[from].rt.query(Query::GetDevices {
                ctx: ps[from].ctx.clone(),
            });
            assert_eq!(s.own, mine.devices.iter().any(|d| d.id == hex(&s.device)));
            got.push((to, ps[to].open(&s.wrapper)));
        }
        done.push(it.id);
    }
    let step = ps[from]
        .rt
        .core
        .group_outbox_done(&ps[from].ctx, &done)
        .unwrap();
    assert!(ps[from].rt.settle(&step));
    got
}

/// `inviter` creates a Room inviting `invitee_idx` peers (relationships it holds); each accepts; Alice's Core adds
/// each one at a time and accepts every Commit itself; the frames are flushed in outbox order after each.
fn join_all(ps: &mut [P], creator: usize, invitees: &[usize], protection: u64) -> Vec<u8> {
    let rels: Vec<String> = invitees
        .iter()
        .map(|i| ps[creator].rels[i].clone())
        .collect();
    let rep = ps[creator]
        .dob(GroupIntent::CreateWithProtection {
            name: "Book club".into(),
            relationship_ids: rels,
            protection,
            admins_only: false,
        })
        .unwrap();
    ps[creator].send_lane(&rep);
    settle_every(ps);
    let mut accepts = vec![];
    for i in invitees {
        let reps = ps[*i].pump_lane();
        let id = events(&reps)
            .into_iter()
            .find_map(|e| match e {
                GroupEvent::InviteReceived { invite_id } => Some(invite_id),
                _ => None,
            })
            .expect("invitation over the 1:1");
        accepts.push((*i, id));
    }
    for (i, id) in accepts {
        let rep = ps[i]
            .dob(GroupIntent::Accept {
                invite_id: id,
                siblings: vec![],
            })
            .unwrap();
        ps[i].send_lane(&rep);
    }
    settle_every(ps);
    // Alice's Core takes the Accepts; each Add is prepared, queued and accepted by Core alone
    let mut reps = ps[creator].pump_lane();
    // where an admin approves each new person, say yes to each (ADR-0189 section 3)
    let waiting: Vec<String> = (events(&reps).into_iter())
        .filter_map(|e| match e {
            GroupEvent::AdmitBlocked {
                invite_id,
                reason: "join_needs_approval",
            } => Some(invite_id),
            _ => None,
        })
        .collect();
    for invite_id in waiting {
        let approve = GroupIntent::ApproveJoin { invite_id };
        reps.push(ps[creator].dob(approve).unwrap());
    }
    assert!(
        events(&reps)
            .iter()
            .any(|e| matches!(e, GroupEvent::CommitPrepared { .. })),
        "{:?}",
        events(&reps)
    );
    // deliver Welcomes and Commits, one Add at a time, until Alice's outbox is empty and nobody waits
    for _ in 0..(2 * invitees.len() + 2) {
        for (to, r) in flush(ps, creator) {
            r.unwrap_or_else(|e| panic!("destination {to}: {e}"));
        }
        let more = ps[creator].settle_commits();
        let _ = more;
        if ps[creator].outbox().is_empty() {
            break;
        }
    }
    ps[creator].conv()
}

#[test]
fn three_accounts_join_one_room_and_talk() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    for p in &ps {
        assert_eq!(p.groups(), 1);
        let d = p.detail(&conv);
        assert_eq!(d.summary.members, 3, "everyone sees all three people");
    }
    // text from each person reaches the other two
    for (i, text) in [(0usize, "from Alice"), (1, "from Bob"), (2, "from Carol")] {
        let rep = ps[i]
            .dob(GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: text.into(),
            })
            .unwrap();
        for o in &rep.out {
            for s in ps[i].seal(o).unwrap() {
                let to = (0..3)
                    .find(|j| ps[*j].device_hex() == hex(&s.device))
                    .unwrap();
                ps[to].open(&s.wrapper).unwrap();
            }
        }
    }
    for p in &ps {
        let mut t = p.texts(&conv);
        t.sort();
        assert_eq!(t, vec!["from Alice", "from Bob", "from Carol"]);
    }
}

/// Alice's outbox until empty, every frame sealed and handed to its destination Core.
fn drain(ps: &mut [P], from: usize) {
    for _ in 0..8 {
        if ps[from].outbox().is_empty() {
            return;
        }
        for (to, r) in flush(ps, from) {
            r.unwrap_or_else(|e| panic!("destination {to}: {e}"));
        }
        let _ = ps[from].settle_commits();
    }
    assert!(ps[from].outbox().is_empty(), "outbox did not drain");
}

#[test]
fn a_core_accepts_its_own_commit_with_no_report_and_the_host_cannot() {
    let mut ps = trio();
    let _conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    // nothing in Alice's outbox is left over, and every journal entry ended Accepted without a deposit report
    assert!(ps[0].outbox().is_empty());
    let conv = ps[0].conv();
    let rep = ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::Protection(2),
            confirmed: false,
        })
        .unwrap();
    assert!(
        events(std::slice::from_ref(&rep))
            .iter()
            .any(|e| matches!(e, GroupEvent::CommitPrepared { .. }))
    );
    assert!(
        !ps[0].outbox().is_empty(),
        "the Commit is queued by Core itself"
    );
    // the host may not report acceptance: Core owns it (G10)
    let id = match events(std::slice::from_ref(&rep))
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::CommitPrepared { intent_id, .. } => Some(intent_id),
            _ => None,
        }) {
        Some(i) => i,
        None => unreachable!(),
    };
    let e = ps[0]
        .dob(GroupIntent::CommitAccepted { intent_id: id })
        .unwrap_err();
    assert_eq!(e.0, "acceptance_is_core_owned");
    // a second settle is a no-op
    assert!(ps[0].settle_commits().is_empty());
}

#[test]
fn recommended_defaults_tighten_without_confirmation_and_are_announced() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let d = ps[1].detail(&conv);
    assert!(
        d.protection.members_may_invite,
        "Recommended: members can add"
    );
    assert_eq!(d.protection.disappearing_timer, None);
    // tightening needs no confirmation and tells everyone
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::Protection(2),
            confirmed: false,
        })
        .unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        let d = ps[i].detail(&conv);
        assert!(!d.protection.members_may_invite, "member {i} sees Hardened");
        let n = ps[i].notices(&conv);
        assert!(!n.is_empty(), "member {i} was told");
        assert!(n.iter().all(|x| x.changes.iter().all(|c| !c.loosened)));
    }
}

#[test]
fn loosening_is_refused_unconfirmed_then_announced_as_loosened() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::HARDENED);
    assert!(!ps[1].detail(&conv).protection.members_may_invite);
    let e = ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::MembersMayInvite(true),
            confirmed: false,
        })
        .unwrap_err();
    assert_eq!(e.0, "loosening_needs_confirmation");
    assert!(
        ps[1].notices(&conv).is_empty(),
        "nothing was sent or recorded"
    );
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::MembersMayInvite(true),
            confirmed: true,
        })
        .unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        assert!(ps[i].detail(&conv).protection.members_may_invite);
        let n = ps[i].notices(&conv);
        assert!(
            n.iter().any(|x| x
                .changes
                .iter()
                .any(|c| c.loosened && c.field == "members_may_invite")),
            "member {i} sees a loosening: {n:?}"
        );
    }
}

#[test]
fn under_hardened_a_member_cannot_invite_but_under_recommended_can() {
    for (profile, ok) in [(room::HARDENED, false), (room::RECOMMENDED, true)] {
        let mut ps = trio();
        let conv = join_all(&mut ps, 0, &[1], profile);
        let rel = ps[1].rels[&2].clone();
        let r = ps[1].dob(GroupIntent::Invite {
            conversation_id: conv.clone(),
            relationship_id: rel,
        });
        assert_eq!(r.is_ok(), ok, "profile {profile}: {:?}", r.err());
    }
}

/// D36: a messaging-only device (no controller key, so it cannot sign an AccountControlHead) joins a Room by its
/// account's validated head alone: no new authority, nothing signed by it that a controller would sign.
#[test]
fn a_messaging_only_device_joins_a_room() {
    let net = LoopbackNetwork::default();
    let mut ps = vec![
        mk(&net, "carol-d36", "Carol"),
        mk(&net, "alice-d36", "Alice"),
    ];
    connect(&mut ps, 0, 1);
    let mut phone_rt = Runtime::new("phone-d36", &net);
    let phone_ctx = phone_rt.open("p-phone");
    // Alice links the phone (a Messaging device)
    let (ac, pc) = (ps[1].ctx.clone(), phone_ctx.clone());
    ps[1].rt.dispatch(&ac, "offer", IntentBody::OfferDeviceLink);
    ps[1].rt.flush_net(&ac);
    let link = ps[1]
        .rt
        .query::<Option<LinkOfferView>>(Query::GetLinkOffer {
            ctx: ac.clone(),
            operation_id: "offer".into(),
        })
        .unwrap()
        .link;
    phone_rt.dispatch(
        &pc,
        "ask",
        IntentBody::RequestDeviceLink {
            link,
            admission_hash: None,
        },
    );
    let pc2 = pc.clone();
    let three = |ps: &mut Vec<P>, ph: &mut Runtime| {
        let (a, c) = (ps[0].ctx.clone(), ps[1].ctx.clone());
        let (l, r) = ps.split_at_mut(1);
        settle_all(&mut [(&mut l[0].rt, &a), (&mut r[0].rt, &c), (ph, &pc2)]);
    };
    three(&mut ps, &mut phone_rt);
    let req: DevicesView = ps[1].rt.query(Query::GetDevices { ctx: ac.clone() });
    let request_id = req.link_requests[0].request_id.clone();
    let confirmation = common::confirmation(&mut ps[1].rt, &ac, "ApproveDeviceLink", &request_id);
    ps[1].rt.dispatch(
        &ac,
        "ok",
        IntentBody::ApproveDeviceLink {
            request_id,
            confirmation,
        },
    );
    three(&mut ps, &mut phone_rt);
    three(&mut ps, &mut phone_rt);
    let ds: DevicesView = phone_rt.query(Query::GetDevices { ctx: pc.clone() });
    assert!(
        ds.devices
            .iter()
            .any(|d| d.is_current && d.role == DeviceRole::Messaging),
        "the phone is messaging-only"
    );
    // Advance the ACS without a new enrollment. The phone must get the controller's new head over the sibling path.
    ps[1]
        .rt
        .dispatch(&ac, "new-recovery", IntentBody::ReplaceRecoveryKey);
    ps[1].rt.dispatch(
        &ac,
        "saved-recovery",
        IntentBody::ConfirmRecoveryKeyStored {
            key_operation_id: "new-recovery".into(),
        },
    );
    assert_eq!(
        ps[1].rt.outcome(&ac, "saved-recovery"),
        Some(OutcomeClass::Committed)
    );
    three(&mut ps, &mut phone_rt);
    let controller = ps[1].rt.core.debug_app_state(&ac).unwrap();
    let phone_state = phone_rt.core.debug_app_state(&pc).unwrap();
    assert!(
        phone_state["acsChain"] == controller["acsChain"],
        "phone advances to the controller's chain tip"
    );
    // the 1:1 with Carol on the phone
    let l: Vec<ConversationSummary> =
        phone_rt.query(Query::GetConversationList { ctx: pc.clone() });
    let mut phone = P {
        rt: phone_rt,
        ctx: pc,
        rels: BTreeMap::new(),
    };
    phone.rels.insert(0, l[0].id.clone());
    // Carol invites Alice's account; the phone (not the laptop) answers
    let rel = ps[0].rels[&1].clone();
    let rep = ps[0]
        .dob(GroupIntent::CreateWithProtection {
            name: "Phone room".into(),
            relationship_ids: vec![rel],
            protection: room::RECOMMENDED,
            admins_only: false,
        })
        .unwrap();
    ps[0].send_lane(&rep);
    three(&mut ps, &mut phone.rt);
    let reps = phone.pump_lane();
    let id = events(&reps)
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .expect("the invitation reaches the phone over the 1:1");
    let rep = phone
        .dob(GroupIntent::Accept {
            invite_id: id,
            siblings: vec![],
        })
        .unwrap();
    phone.send_lane(&rep);
    three(&mut ps, &mut phone.rt);
    let reps = ps[0].pump_lane();
    assert!(
        events(&reps)
            .iter()
            .any(|e| matches!(e, GroupEvent::CommitPrepared { .. })),
        "Carol's Core accepts the messaging-only device's Accept: {:?}",
        events(&reps)
    );
    // Welcome (sealed to the phone's device) and Commit
    let items = ps[0].outbox();
    assert!(!items.is_empty());
    let phone_dev = phone.device_hex();
    let mut done = vec![];
    let mut welcomed = false;
    for it in items {
        let sealed = ps[0].seal(&it.to_outbound().unwrap()).unwrap();
        for s in sealed {
            assert_eq!(
                hex(&s.device),
                phone_dev,
                "only the phone is a member device"
            );
            phone.open(&s.wrapper).unwrap();
            welcomed = true;
        }
        done.push(it.id);
    }
    assert!(welcomed);
    let c0 = ps[0].ctx.clone();
    let step = ps[0].rt.core.group_outbox_done(&c0, &done).unwrap();
    assert!(ps[0].rt.settle(&step));
    assert_eq!(
        phone.groups(),
        1,
        "the messaging-only device is in the Room"
    );
    let conv = phone.conv();
    assert_eq!(phone.detail(&conv).summary.members, 2);
    assert_eq!(phone.pending(), 0);
}

/// Everything up to Alice's Core preparing the Add of Carol: nothing is delivered yet. `heads` is the test hook of
/// `TEST_ROOM_HEADS` (0 normal, 1 no heads, 2 corrupted heads, 3 and 4 the same for the Add Commit only, 5 the Commit also carries a stranger's head, 6 the Commit's heads are too large for one frame).
fn trio_before_delivery(tag: &str, heads: u8) -> Vec<P> {
    trio_before_delivery_with(tag, heads, false)
}

/// `stranger`: Alice also has a contact, Dave (index 3), who is not in the Room and never meets Bob or Carol.
fn trio_before_delivery_with(tag: &str, heads: u8, stranger: bool) -> Vec<P> {
    om_core::runtime::TEST_ROOM_HEADS.with(|m| m.set(heads));
    let net = LoopbackNetwork::default();
    let mut ps = vec![
        mk(&net, &format!("alice-{tag}"), "Alice"),
        mk(&net, &format!("bob-{tag}"), "Bob"),
        mk(&net, &format!("carol-{tag}"), "Carol"),
    ];
    if stranger {
        ps.push(mk(&net, &format!("dave-{tag}"), "Dave"));
    }
    connect(&mut ps, 0, 1);
    connect(&mut ps, 0, 2); // Carol and Bob have never met
    if stranger {
        connect(&mut ps, 0, 3);
    }
    let _ = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    let conv = ps[0].conv();
    let rel = ps[0].rels[&2].clone();
    let rep = ps[0]
        .dob(GroupIntent::Invite {
            conversation_id: conv.clone(),
            relationship_id: rel,
        })
        .unwrap();
    ps[0].send_lane(&rep);
    settle_every(&mut ps);
    let reps = ps[2].pump_lane();
    let id = events(&reps)
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .unwrap();
    let rep = ps[2]
        .dob(GroupIntent::Accept {
            invite_id: id,
            siblings: vec![],
        })
        .unwrap();
    ps[2].send_lane(&rep);
    settle_every(&mut ps);
    ps[0].pump_lane();
    ps
}

/// Alice invites Bob, then Carol, who has never met Bob. `heads`: what Alice's Welcome carries for the accounts it names
/// (0 their signed heads, 1 nothing, 2 a corrupted head). With 0 Carol joins a three-account Room; otherwise the
/// Welcome is held, never accepted unverified, bounded and expiring (D37, D44).
fn welcome_trio(tag: &str, heads: u8) -> Vec<P> {
    let mut ps = trio_before_delivery(tag, heads);
    // deliver everything to Carol only: the Welcome must be held
    let mut held = false;
    let mut done = vec![];
    for it in ps[0].outbox() {
        for s in ps[0].seal(&it.to_outbound().unwrap()).unwrap() {
            if s.device == hex_dev(&ps[2]) {
                let r = ps[2].open(&s.wrapper).unwrap();
                held |= events(&[r])
                    .iter()
                    .any(|e| matches!(e, GroupEvent::Held(_)));
            }
        }
        done.push(it.id);
    }
    let c0 = ps[0].ctx.clone();
    let step = ps[0].rt.core.group_outbox_done(&c0, &done).unwrap();
    assert!(ps[0].rt.settle(&step));
    if heads == 0 {
        assert!(
            !held,
            "the Welcome names Bob with his signed head: nothing to hold"
        );
        assert_eq!(ps[2].groups(), 1, "Carol joined");
        assert_eq!(ps[2].pending(), 0);
        return ps;
    }
    assert!(held, "the Welcome is held, not accepted");
    assert_eq!(ps[2].groups(), 0, "nothing was accepted unverified");
    assert_eq!(ps[2].pending(), 1);
    ps
}

#[test]
fn a_three_account_room_joins_on_the_heads_the_welcome_carries() {
    let ps = welcome_trio("d44a", 0);
    let conv = ps[2].conv();
    assert_eq!(
        ps[2].detail(&conv).summary.members,
        3,
        "Alice, Bob and Carol"
    );
    assert_eq!(ps[2].pending(), 0);
    // Names come only from the device's own contact list: Carol knows Alice, but never met Bob, and the Room gives her no name
    // for him (ADR-0189: no new metadata). Her own entry is `you`, with no name.
    let named = |p: &P| -> Vec<(Option<String>, bool)> {
        let mut v: Vec<_> = p
            .detail(&conv)
            .people
            .into_iter()
            .map(|m| (m.display, m.you))
            .collect();
        v.sort();
        v
    };
    assert_eq!(
        named(&ps[2]),
        vec![(None, false), (None, true), (Some("Alice".into()), false)]
    );
    assert_eq!(
        named(&ps[0]),
        vec![
            (None, true),
            (Some("Bob".into()), false),
            (Some("Carol".into()), false)
        ]
    );
}

/// A head that does not verify, or none at all, leaves the Welcome held until it expires.
#[test]
fn a_welcome_whose_head_does_not_verify_is_held_until_it_expires() {
    for heads in [1u8, 2, 7] {
        let mut ps = welcome_trio(&format!("d44b{heads}"), heads);
        ps[2].pending_retry();
        assert_eq!(ps[2].groups(), 0);
        assert_eq!(ps[2].pending(), 1);
        ps[2].rt.tick((cg::PENDING_TTL_S + 1) * 1000);
        ps[2].pending_retry();
        assert_eq!(ps[2].pending(), 0, "an expired frame is dropped");
        assert_eq!(ps[2].groups(), 0);
    }
}

#[test]
fn a_welcome_naming_an_unanchored_account_is_held_and_then_expires() {
    let mut ps = welcome_trio("d37a", 1);
    // a refresh asks the relationships it has; Bob is not one, so the Welcome stays held
    ps[2].pending_refresh();
    settle_every(&mut ps);
    ps[2].pending_retry();
    assert_eq!(ps[2].groups(), 0);
    assert_eq!(ps[2].pending(), 1);
    // it expires after the bound
    ps[2].rt.tick((cg::PENDING_TTL_S + 1) * 1000);
    ps[2].pending_retry();
    assert_eq!(ps[2].pending(), 0, "an expired frame is dropped");
    assert_eq!(ps[2].groups(), 0);
}

/// D37: the missing head arrives (Carol and Bob meet, so Carol can anchor Bob's account) and the held Welcome applies.
#[test]
fn a_held_welcome_applies_once_the_missing_head_arrives() {
    let mut ps = welcome_trio("d37b", 1);
    connect(&mut ps, 1, 2);
    ps[2].pending_refresh();
    settle_every(&mut ps);
    ps[2].pending_retry();
    settle_every(&mut ps);
    assert_eq!(ps[2].groups(), 1, "the held Welcome applied");
    assert_eq!(ps[2].pending(), 0);
}

/// D93. Alice invites Bob, then Carol, who has never met Bob. Alice's Add of Carol goes to both: the Welcome to Carol and
/// the Commit to Bob. Returns the people and what Bob's Core answered to the Commit.
fn add_carol(tag: &str, heads: u8) -> (Vec<P>, Vec<GroupEvent>) {
    add_carol_with(tag, heads, false)
}

fn add_carol_with(tag: &str, heads: u8, stranger: bool) -> (Vec<P>, Vec<GroupEvent>) {
    let mut ps = trio_before_delivery_with(tag, heads, stranger);
    let mut bob = vec![];
    let mut done = vec![];
    for it in ps[0].outbox() {
        for s in ps[0].seal(&it.to_outbound().unwrap()).unwrap() {
            if s.device == hex_dev(&ps[2]) {
                ps[2].open(&s.wrapper).unwrap();
            } else if s.device == hex_dev(&ps[1]) {
                bob.extend(events(&[ps[1].open(&s.wrapper).unwrap()]));
            }
        }
        done.push(it.id);
    }
    let c0 = ps[0].ctx.clone();
    let step = ps[0].rt.core.group_outbox_done(&c0, &done).unwrap();
    assert!(ps[0].rt.settle(&step));
    (ps, bob)
}

fn room_heads(p: &P) -> usize {
    p.rt.core.debug_app_state(&p.ctx).unwrap()["groupCarriage"]["roomHeads"]
        .as_object()
        .map_or(0, |m| m.len())
}

/// Everyone sends one text to the two others; each gets the other two (a real three-way Room).
fn all_talk(ps: &mut [P], conv: &[u8]) {
    for i in 0..ps.len() {
        ps[i]
            .dob(GroupIntent::SendText {
                conversation_id: conv.to_vec(),
                text: format!("from {i}"),
            })
            .unwrap();
        drain(ps, i);
    }
}

#[test]
fn a_room_of_strangers_survives_join_add_leave_and_restart() {
    for size in [3, 5] {
        let net = LoopbackNetwork::default();
        let mut ps: Vec<_> = (0..size)
            .map(|i| mk(&net, &format!("room-{size}-{i}"), &format!("Person {i}")))
            .collect();
        for i in 1..size {
            connect(&mut ps, 0, i);
        }
        let conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
        let bob = &mut ps[1];
        bob.rt
            .dispatch(&bob.ctx, "rotate", IntentBody::ReplaceRecoveryKey);
        bob.rt.dispatch(
            &bob.ctx,
            "save",
            IntentBody::ConfirmRecoveryKeyStored {
                key_operation_id: "rotate".into(),
            },
        );
        assert_eq!(
            bob.rt.outcome(&bob.ctx, "save"),
            Some(OutcomeClass::Committed)
        );
        settle_every(&mut ps);
        for i in 2..size {
            let relationship_id = ps[0].rels[&i].clone();
            let invite = ps[0]
                .dob(GroupIntent::Invite {
                    conversation_id: conv.clone(),
                    relationship_id,
                })
                .unwrap();
            ps[0].send_lane(&invite);
            settle_every(&mut ps);
            accept_room_invite(&mut ps[i]);
            settle_every(&mut ps);
            ps[0].pump_lane();
            drain(&mut ps, 0);
        }
        ps[1].restart();
        for p in &ps {
            assert_eq!(p.detail(&conv).summary.members, size);
        }
        all_talk(&mut ps, &conv);
        let expected: Vec<_> = (0..size).map(|i| format!("from {i}")).collect();
        for p in &ps {
            let mut texts = p.texts(&conv);
            texts.sort();
            assert_eq!(texts, expected);
        }
        ps[size - 1]
            .dob(GroupIntent::Leave {
                conversation_id: conv.clone(),
            })
            .unwrap();
        drain(&mut ps, size - 1);
        drain(&mut ps, 0);
        assert_eq!(ps[size - 1].groups(), 0);
        for p in &ps[..size - 1] {
            assert_eq!(p.detail(&conv).summary.members, size - 1);
        }
    }
}

fn accept_room_invite(p: &mut P) {
    let id = events(&p.pump_lane())
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .expect("Room invitation");
    let reply = p
        .dob(GroupIntent::Accept {
            invite_id: id,
            siblings: vec![],
        })
        .unwrap();
    p.send_lane(&reply);
}

const ROOM_WEBP: &[u8] = b"RIFF\x12\0\0\0WEBPVP8L\x06\0\0\0\x2f\0\0\0\0\0";

fn prepare_room_media(
    net: &LoopbackNetwork,
    sender: &mut P,
    kind: om_core::expressive::Kind,
) -> String {
    use om_core::attach::{self, AttachmentRef};
    use om_core::crypto::cbor::{V, encode};
    use om_core::expressive::{AssetRef, BlobPolicy, CachePolicy, Install, Presentation, Release};

    let pack = [kind as u8; 32];
    let blob = [3; 32];
    let key = [4; 32];
    let mut animation = Vec::new();
    let (plaintext, duration_ms) = if kind == om_core::expressive::Kind::LoopAnimation {
        animation.extend_from_slice(
            b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x02\0\0\0\0\0\0\0\0\0ANIM\x06\0\0\0\0\0\0\0\0\0",
        );
        for _ in 0..2 {
            animation.extend_from_slice(b"ANMF\x1e\0\0\0");
            let mut frame = [0; 16];
            frame[12] = 34;
            animation.extend_from_slice(&frame);
            animation.extend_from_slice(&ROOM_WEBP[12..]);
        }
        let size = animation.len() as u32 - 8;
        animation[4..8].copy_from_slice(&size.to_le_bytes());
        (animation.as_slice(), Some(68))
    } else {
        (ROOM_WEBP, None)
    };
    let ciphertext = attach::seal(&key, &blob, plaintext);
    let asset = AssetRef {
        attachment: AttachmentRef {
            blob_id: blob,
            key,
            ciphertext_digest: attach::ciphertext_digest(&ciphertext),
            plaintext_size: plaintext.len() as u64,
            media_type: "image/webp".into(),
            locations: vec![],
            filename: None,
            read_cap: None,
            width: Some(1),
            height: Some(1),
            duration_ms,
        },
        presentation: Presentation::webp(kind, "A wave".into(), Some("Wave".into())),
    };
    let release = encode(&V::M(vec![
        (0, V::U(45)),
        (1, V::U(1)),
        (2, V::B(pack.to_vec())),
        (3, V::U(1)),
        (5, V::T("Greetings".into())),
        (7, V::A(vec![V::U(4)])),
        (
            8,
            V::A(vec![V::M(vec![
                (0, V::T("wave".into())),
                (1, V::U(kind as u64)),
                (2, asset.value()),
                (5, V::T("Wave".into())),
            ])]),
        ),
        (9, V::M(vec![])),
    ]));
    let id = Release::parse(&release).unwrap().id();
    let (result, commit) = sender
        .rt
        .core
        .install_content_pack(
            &sender.ctx,
            Install {
                release: &release,
                expected_release: id,
                confirmed_release: id,
                control: None,
                policy: CachePolicy::Lazy,
                favourites: &[],
                cached: &[],
            },
        )
        .unwrap();
    result.unwrap();
    assert!(sender.rt.settle(&Step {
        commit,
        handle: None
    }));
    let (prepared, step) = sender
        .rt
        .core
        .prepare_expressive(&sender.ctx, pack, "wave", &ciphertext, BlobPolicy::Fresh)
        .unwrap();
    assert!(sender.rt.settle(&step));
    let prepared = prepared.unwrap();
    net.stage_blob(
        &om_core::crypto::unhex(&prepared.blob_id).unwrap(),
        prepared.ciphertext,
    );
    prepared.blob_id
}

#[test]
fn room_attachment_uses_the_committed_membership_when_the_upload_finishes() {
    use om_core::expressive::{Kind, SendFrom, Source, Target as ExpressiveTarget};

    let net = LoopbackNetwork::default();
    let mut ps = vec![
        mk_with_media(&net, "room-alice", "Alice", true),
        mk_with_media(&net, "room-bob", "Bob", true),
        mk_with_media(&net, "room-carol", "Carol", false),
    ];
    connect(&mut ps, 0, 1);
    connect(&mut ps, 0, 2);
    let conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    let start_send = |sender: &mut P, op, kind, target| {
        let blob_id = prepare_room_media(&net, sender, kind);
        sender.rt.dispatch(
            &sender.ctx,
            op,
            IntentBody::SendExpressive {
                thread_root_id: None,
                conversation_id: hex(&conv),
                target,
                asset: SendFrom::Prepared { blob_id },
            },
        );
    };
    let check_last = |p: &mut P, expressive: bool, kind| {
        let GroupView::Messages(messages) = p.view(GroupQuery::Messages {
            conversation_id: conv.clone(),
        }) else {
            panic!("Room messages");
        };
        let message = messages.last().unwrap();
        let (attachment_id, files) = message.attachment_view.as_ref().unwrap();
        let attachment = &files[0];
        assert_eq!(message.text, "Wave");
        assert_eq!(attachment.media_type, "image/webp");
        assert_eq!(message.expressive_fallback, message.outgoing && !expressive);
        assert_eq!(
            p.rt.core
                .expressive_presentation(&p.ctx, attachment_id, Source::Attachment(0))
                .map(|asset| asset.kind),
            expressive.then_some(kind)
        );
        let opened = p.rt.fetch_attachment(&p.ctx, attachment_id, 0).unwrap();
        if kind == Kind::LoopAnimation {
            assert_eq!(opened.duration_ms, Some(68));
        } else {
            assert_eq!(opened.plaintext, ROOM_WEBP);
        }
    };
    let finish_send = |parties: &mut [P], op, recipients: &[usize]| {
        let mut expected: Vec<_> = recipients
            .iter()
            .map(|i| parties[*i].device_hex())
            .collect();
        expected.sort();
        let sender = &mut parties[0];
        assert_eq!(
            sender.rt.outcome(&sender.ctx, op),
            Some(OutcomeClass::PendingNetwork)
        );
        assert!(
            !sender
                .outbox()
                .iter()
                .any(|i| matches!(*i.wire, GroupWire::App { .. }))
        );
        sender.rt.flush_net(&sender.ctx);
        assert_eq!(
            sender.rt.outcome(&sender.ctx, op),
            Some(OutcomeClass::Committed)
        );
        let mut devices: Vec<_> = sender
            .outbox()
            .iter()
            .filter(|item| matches!(*item.wire, GroupWire::App { .. }))
            .map(|item| match item.to_outbound().unwrap().to {
                Target::Device { device, .. } => hex(&device),
                other => panic!("Unexpected Room destination {other:?}"),
            })
            .collect();
        devices.sort();
        assert_eq!(devices, expected);
        drain(parties, 0);
    };

    start_send(
        &mut ps[0],
        "both-capable",
        Kind::Sticker,
        ExpressiveTarget::Attachment,
    );
    finish_send(&mut ps, "both-capable", &[1]);
    check_last(&mut ps[0], true, Kind::Sticker);
    check_last(&mut ps[1], true, Kind::Sticker);

    // A sticker written in a reply thread arrives in that thread (ADR-0456).
    let GroupView::Messages(before) = ps[1].view(GroupQuery::Messages {
        conversation_id: conv.clone(),
    }) else {
        panic!("Room messages");
    };
    let root = before.last().unwrap().id.clone();
    let blob_id = prepare_room_media(&net, &mut ps[0], Kind::Sticker);
    let ctx = ps[0].ctx.clone();
    ps[0].rt.dispatch(
        &ctx,
        "in-thread",
        IntentBody::SendExpressive {
            conversation_id: hex(&conv),
            target: ExpressiveTarget::Attachment,
            asset: SendFrom::Prepared { blob_id },
            thread_root_id: Some(root.clone()),
        },
    );
    finish_send(&mut ps, "in-thread", &[1]);
    let GroupView::Messages(after) = ps[1].view(GroupQuery::Messages {
        conversation_id: conv.clone(),
    }) else {
        panic!("Room messages");
    };
    assert_eq!(after.last().unwrap().thread_root.as_ref(), Some(&root));

    let relationship_id = ps[0].rels[&2].clone();
    let invite = ps[0]
        .dob(GroupIntent::Invite {
            conversation_id: conv.clone(),
            relationship_id,
        })
        .unwrap();
    ps[0].send_lane(&invite);
    settle_every(&mut ps);
    accept_room_invite(&mut ps[2]);
    settle_every(&mut ps);
    start_send(
        &mut ps[0],
        "join-during-upload",
        Kind::Sticker,
        ExpressiveTarget::Attachment,
    );
    ps[0].pump_lane();
    drain(&mut ps, 0);
    assert_eq!(ps[2].groups(), 1);
    finish_send(&mut ps, "join-during-upload", &[1, 2]);
    check_last(&mut ps[0], false, Kind::Sticker);
    check_last(&mut ps[1], false, Kind::Sticker);
    ps[2].rt.core.enable_expressive_media();
    check_last(&mut ps[2], false, Kind::Sticker);

    start_send(
        &mut ps[0],
        "leave-during-upload",
        Kind::LoopAnimation,
        ExpressiveTarget::Attachment,
    );
    ps[0].restart();
    ps[0].rt.core.enable_expressive_media();
    ps[2]
        .dob(GroupIntent::Leave {
            conversation_id: conv.clone(),
        })
        .unwrap();
    drain(&mut ps, 2);
    drain(&mut ps, 0);
    assert_eq!(ps[2].groups(), 0);
    finish_send(&mut ps, "leave-during-upload", &[1]);
    check_last(&mut ps[1], true, Kind::LoopAnimation);

    start_send(
        &mut ps[0],
        "room-inline",
        Kind::CustomEmoji,
        ExpressiveTarget::Inline,
    );
    assert_eq!(
        ps[0].rt.outcome(&ps[0].ctx, "room-inline"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Unsupported,
        })
    );
    assert_eq!(net.blob_put_count(), 4);

    let sender = &mut ps[0];
    let vectors: serde_json::Value = serde_json::from_str(include_str!(
        "../../../verification/vectors/pack-file-vectors.json"
    ))
    .unwrap();
    let pack_bytes =
        om_core::crypto::unhex(vectors["vectors"][0]["hex"].as_str().unwrap()).unwrap();
    let prepared = sender
        .rt
        .prepare_attachment(
            &sender.ctx,
            &pack_bytes,
            om_core::attach::Meta {
                media_type: om_core::expressive::PACK_MEDIA_TYPE.into(),
                filename: Some("greetings.ompack".into()),
                width: None,
                height: None,
                duration_ms: None,
                piece: false,
            },
        )
        .unwrap();
    sender.rt.dispatch(
        &sender.ctx,
        "room-pack",
        IntentBody::SendAttachments {
            conversation_id: hex(&conv),
            draft: Draft {
                text: String::new(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
            attachments: vec![AttachmentInput {
                blob_id: prepared.blob_id,
                voice_note: None,
                video_note: false,
                piece: false,
            }],
        },
    );
    finish_send(&mut ps, "room-pack", &[1]);
    let receiver = &mut ps[1];
    let GroupView::Messages(messages) = receiver.view(GroupQuery::Messages {
        conversation_id: conv,
    }) else {
        panic!("Room messages");
    };
    let (attachment_id, _) = messages.last().unwrap().attachment_view.as_ref().unwrap();
    let pack = receiver
        .rt
        .fetch_attachment(&receiver.ctx, attachment_id, 0)
        .unwrap();
    assert_eq!(pack.media_type, om_core::expressive::PACK_MEDIA_TYPE);
    assert_eq!(pack.plaintext, pack_bytes);
    assert!(
        receiver
            .rt
            .core
            .review_pack_file(&receiver.ctx, &pack.plaintext)
            .unwrap()
            .is_ok()
    );
}

#[test]
fn a_commit_before_welcome_waits_across_restart() {
    let mut ps = trio_before_delivery("d41", 0);
    let conv = ps[0].conv();
    let carol = hex_dev(&ps[2]);
    let welcome = ps[0]
        .outbox()
        .into_iter()
        .find(|it| matches!(*it.wire, GroupWire::Welcome { .. }))
        .unwrap();
    let welcome = ps[0]
        .seal(&welcome.to_outbound().unwrap())
        .unwrap()
        .remove(0);
    assert_eq!(welcome.device, carol);
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::MembersMayInvite(false),
            confirmed: false,
        })
        .unwrap();
    ps[0].settle_commits();
    let mut commit = ps[0]
        .outbox()
        .into_iter()
        .filter(|it| matches!(*it.wire, GroupWire::Commit { .. }))
        .filter_map(|it| it.to_outbound())
        .find(|o| matches!(&o.to, Target::Device { device, .. } if *device == carol))
        .unwrap();
    let genuine = ps[0].seal(&commit).unwrap().remove(0);
    let GroupWire::Commit { signed_binding, .. } = std::sync::Arc::make_mut(&mut commit.wire)
    else {
        unreachable!()
    };
    let last = signed_binding.pop().unwrap();
    signed_binding.push(if last == '0' { '1' } else { '0' });
    let invalid = ps[0].seal(&commit).unwrap().remove(0);
    assert!(ps[2].open(&invalid.wrapper).is_err());
    assert_eq!(ps[2].pending(), 0);
    let commit = genuine;
    let reply = ps[2].open(&commit.wrapper).unwrap();
    assert!(
        reply
            .events
            .iter()
            .any(|e| matches!(e, GroupEvent::Held(_)))
    );
    ps[2].open(&commit.wrapper).unwrap();
    assert_eq!(ps[2].pending(), 1, "an exact duplicate occupies one slot");
    assert_eq!(ps[2].groups(), 0);
    ps[2].restart();
    ps[2].pending_retry();
    assert_eq!(ps[2].pending(), 1);
    ps[2].open(&welcome.wrapper).unwrap();
    ps[2].pending_retry();
    assert_eq!(ps[2].pending(), 0);
    assert!(!ps[2].detail(&conv).protection.members_may_invite);
}

#[test]
fn an_accept_newer_than_the_pin_waits_for_verified_refresh_across_restart() {
    let net = LoopbackNetwork::default();
    let mut ps = vec![mk(&net, "alice-d40", "Alice"), mk(&net, "bob-d40", "Bob")];
    connect(&mut ps, 0, 1);
    let relationship_id = ps[0].rels[&1].clone();
    let invite = ps[0]
        .dob(GroupIntent::CreateWithProtection {
            name: "Head refresh".into(),
            relationship_ids: vec![relationship_id.clone()],
            protection: room::RECOMMENDED,
            admins_only: false,
        })
        .unwrap();
    ps[0].send_lane(&invite);
    settle_every(&mut ps);
    let bob = &mut ps[1];
    let (_, step) = bob.rt.core.debug_link_messaging_device(&bob.ctx).unwrap();
    assert!(bob.rt.settle(&step));
    let updates = bob.rt.core.net_ops(&bob.ctx).unwrap();
    assert!(!updates.is_empty());
    accept_room_invite(bob);
    // Deliver the Accept before the ACS update, without changing either payload.
    for op in bob.rt.core.net_ops(&bob.ctx).unwrap() {
        if !updates.iter().any(|old| old.id == op.id) {
            let step = bob
                .rt
                .core
                .net_result(&bob.ctx, op.id, net.perform(&op.call))
                .unwrap();
            assert!(bob.rt.settle(&step));
        }
    }
    let alice = &mut ps[0];
    assert!(alice.rt.poll(&alice.ctx) > 0);
    assert!(alice.pump_lane().is_empty());
    assert!(
        alice
            .rt
            .core
            .net_ops(&alice.ctx)
            .unwrap()
            .iter()
            .all(|op| { !matches!(op.call, om_core::host::NetCall::Ack { .. }) }),
        "the relay acknowledgement waits with the reserved Accept"
    );
    let state = alice.rt.core.debug_app_state(&alice.ctx).unwrap();
    assert_eq!(
        state["relationships"][&relationship_id]["held"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    alice.restart();
    settle_every(&mut ps);
    assert!(
        events(&ps[0].pump_lane())
            .iter()
            .any(|e| matches!(e, GroupEvent::CommitPrepared { .. }))
    );
    drain(&mut ps, 0);
    assert_eq!(ps[1].groups(), 1);
}

/// D93: Bob never met Carol; the Add Commit carries Carol's signed head, so Bob applies it at once and the three talk.
#[test]
fn a_member_who_never_met_the_new_person_applies_the_add_on_the_head_the_commit_carries() {
    let (mut ps, bob) = add_carol("d93a", 0);
    assert!(
        !bob.iter().any(|e| matches!(e, GroupEvent::Held(_))),
        "nothing held: {bob:?}"
    );
    assert_eq!(ps[1].pending(), 0);
    let conv = ps[0].conv();
    for p in &ps {
        assert_eq!(p.detail(&conv).summary.members, 3, "all see three people");
    }
    // the head is kept only as the inviter's word, for Carol's account, and only because the Commit used it
    assert_eq!(room_heads(&ps[1]), 1, "Bob holds Carol's vouched head");
    assert_eq!(
        room_heads(&ps[0]),
        0,
        "Alice has a relationship: no vouched head"
    );
    all_talk(&mut ps, &conv);
    for p in &ps {
        let mut t = p.texts(&conv);
        t.sort();
        assert_eq!(t, vec!["from 0", "from 1", "from 2"]);
    }
}

/// D93, fail closed: a Commit with no head, or a head that does not verify, is held, never applied, and it expires.
#[test]
fn an_add_commit_without_a_verifiable_head_is_held_until_it_expires() {
    for heads in [3u8, 4] {
        let (mut ps, bob) = add_carol(&format!("d93b{heads}"), heads);
        assert!(
            bob.iter().any(|e| matches!(e, GroupEvent::Held(_))),
            "held: {bob:?}"
        );
        let conv = ps[0].conv();
        assert_eq!(ps[1].pending(), 1);
        assert_eq!(
            ps[1].detail(&conv).summary.members,
            2,
            "Bob did not apply it"
        );
        assert_eq!(room_heads(&ps[1]), 0, "an unverified head is not kept");
        ps[1].pending_retry();
        assert_eq!(ps[1].pending(), 1);
        ps[1].rt.tick((cg::PENDING_TTL_S + 1) * 1000);
        ps[1].pending_retry();
        assert_eq!(ps[1].pending(), 0, "an expired frame is dropped");
        assert_eq!(ps[1].detail(&conv).summary.members, 2);
    }
}

/// D93: a head the Commit carries for an account no added device belongs to is not kept, even when it is genuine and the
/// receiver holds no head for that account (here: Dave, Alice's contact, whom Bob has never met). The receiver ignores it
/// on arrival and in any case keeps a head only if the applied Commit registered a device of that account, so this
/// pins the outcome (Bob's store), not which of the two rules removed it.
#[test]
fn a_head_for_an_account_no_added_device_belongs_to_is_not_kept() {
    let (ps, bob) = add_carol_with("d93e", 5, true);
    assert!(
        !bob.iter().any(|e| matches!(e, GroupEvent::Held(_))),
        "Carol's own head was enough: {bob:?}"
    );
    let conv = ps[0].conv();
    assert_eq!(
        ps[1].detail(&conv).summary.members,
        3,
        "Bob applied the Add"
    );
    assert_eq!(
        room_heads(&ps[1]),
        1,
        "only Carol's head is kept; Dave's was carried but names nobody who was added"
    );
}

/// D95: a Commit whose heads would not fit one frame is sent without them, never truncated: the receiver then holds it
/// for the missing head (fail closed) and applies it once the head arrives by the normal path.
#[test]
fn an_add_commit_too_large_with_heads_goes_without_them_and_is_held() {
    let (mut ps, bob) = add_carol("d95a", 6);
    assert!(
        bob.iter().any(|e| matches!(e, GroupEvent::Held(_))),
        "sent without heads, so held: {bob:?}"
    );
    let conv = ps[0].conv();
    assert_eq!(ps[1].pending(), 1);
    assert_eq!(ps[1].detail(&conv).summary.members, 2);
    assert_eq!(room_heads(&ps[1]), 0);
    assert_eq!(
        ps[2].groups(),
        1,
        "Carol's Welcome (its own heads) was not affected"
    );
    connect(&mut ps, 1, 2);
    ps[1].pending_refresh();
    settle_every(&mut ps);
    ps[1].pending_retry();
    settle_every(&mut ps);
    assert_eq!(ps[1].pending(), 0);
    assert_eq!(ps[1].detail(&conv).summary.members, 3);
}

/// D93: a held Commit applies once the missing head arrives by the normal path (Bob and Carol meet).
#[test]
fn a_held_add_commit_applies_once_the_head_arrives_by_the_normal_path() {
    let (mut ps, _) = add_carol("d93c", 3);
    connect(&mut ps, 1, 2);
    ps[1].pending_refresh();
    settle_every(&mut ps);
    ps[1].pending_retry();
    settle_every(&mut ps);
    let conv = ps[0].conv();
    assert_eq!(ps[1].pending(), 0);
    assert_eq!(ps[1].detail(&conv).summary.members, 3);
}

/// D93: a head the Commit carries never replaces a head Bob already holds (here: his own relationship with Carol).
#[test]
fn a_head_in_the_commit_never_replaces_a_head_the_receiver_holds() {
    let net = LoopbackNetwork::default();
    let mut ps = vec![
        mk(&net, "alice-d93d", "Alice"),
        mk(&net, "bob-d93d", "Bob"),
        mk(&net, "carol-d93d", "Carol"),
    ];
    connect(&mut ps, 0, 1);
    connect(&mut ps, 0, 2);
    connect(&mut ps, 1, 2); // Bob knows Carol
    let _ = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let conv = ps[0].conv();
    for p in &ps {
        assert_eq!(p.detail(&conv).summary.members, 3);
    }
    assert_eq!(
        room_heads(&ps[1]),
        0,
        "Bob used his own head, not the vouched one"
    );
    assert_eq!(room_heads(&ps[2]), 0);
}

fn hex_dev(p: &P) -> Vec<u8> {
    om_codec::cbor::unhex(&p.device_hex())
}

// ---------------------------------------------------------------------------------------------------------------------
macro_rules! core {
    ($p:expr, $m:ident $(, $a:expr)*) => {{
        let p = &mut $p;
        p.rt.core.$m(&p.ctx $(, $a)*)
    }};
}

// Core owns the relationship-lane items and the route updates until the host has moved them (ADR-0189 1.1 and 1.3,
// ADR-0120 K1; reports D57 and D58). Each person is on a different relay.

/// Three accounts, each on its own relay (home 1, 2, 3), all pairwise connected.
fn trio_apart() -> Vec<P> {
    let net = LoopbackNetwork::default();
    let mut ps = vec![
        mk(&net, "alice-out", "Alice"),
        mk(&net, "bob-out", "Bob"),
        mk(&net, "carol-out", "Carol"),
    ];
    for (i, p) in ps.iter_mut().enumerate() {
        p.rt.homes = vec![i as u8 + 1];
    }
    connect(&mut ps, 0, 1);
    connect(&mut ps, 0, 2);
    connect(&mut ps, 1, 2);
    ps
}

impl P {
    fn status(&self) -> om_core::engine::GroupCarriageStatus {
        self.rt.core.group_carriage_status(&self.ctx).unwrap()
    }
    /// What the driver does: take every kept lane item into the 1:1 queue.
    fn flush_lane(&mut self) -> usize {
        let mut n = 0;
        loop {
            self.rt.supply_routes(4);
            let (r, step) = self.rt.core.group_lane_flush(&self.ctx).unwrap();
            assert!(self.rt.settle(&step));
            match r {
                Ok(true) => n += 1,
                Ok(false) => return n,
                // another device of the same account that has no way in yet: it is tried again
                Err(GroupError("relationship_unavailable")) => return n,
                Err(e) => panic!("lane flush: {e}"),
            }
        }
    }
    fn restart(&mut self) {
        let ctxs = self.rt.restart();
        self.ctx = ctxs.into_iter().next().unwrap();
    }
    fn carriage(&self) -> serde_json::Value {
        self.rt.core.debug_app_state(&self.ctx).unwrap()["groupCarriage"].clone()
    }
    fn account_hex(&self, conv: &[u8]) -> Vec<u8> {
        let d = self.detail(conv);
        om_codec::cbor::unhex(&d.people.iter().find(|m| m.you).unwrap().account)
    }
}

#[test]
fn invitations_are_kept_by_core_across_a_restart_and_leave_exactly_once() {
    let mut ps = trio_apart();
    let rels = vec![ps[0].rels[&1].clone(), ps[0].rels[&2].clone()];
    ps[0]
        .dob(GroupIntent::CreateWithProtection {
            name: "Book club".into(),
            relationship_ids: rels,
            protection: room::RECOMMENDED,
            admins_only: false,
        })
        .unwrap();
    // no driver keeper exists: the two invitations are in Core's own state, in the step's commit
    assert_eq!(ps[0].status().lane_out, 2);
    ps[0].restart();
    assert_eq!(
        ps[0].status().lane_out,
        2,
        "the kept items survive a restart"
    );
    assert_eq!(ps[0].flush_lane(), 2);
    assert_eq!(ps[0].status().lane_out, 0);
    assert_eq!(ps[0].flush_lane(), 0, "nothing is sent twice");
    settle_every(&mut ps);
    for i in [1usize, 2] {
        let reps = ps[i].pump_lane();
        let invites = events(&reps)
            .into_iter()
            .filter(|e| matches!(e, GroupEvent::InviteReceived { .. }))
            .count();
        assert_eq!(invites, 1, "person {i} got exactly one invitation");
    }
}

#[test]
fn a_caller_that_still_sends_the_lane_itself_does_not_duplicate_it() {
    let mut ps = trio_apart();
    let rel = ps[0].rels[&1].clone();
    let rep = ps[0]
        .dob(GroupIntent::CreateWithProtection {
            name: "Book club".into(),
            relationship_ids: vec![rel],
            protection: room::RECOMMENDED,
            admins_only: false,
        })
        .unwrap();
    ps[0].send_lane(&rep);
    assert_eq!(ps[0].status().lane_out, 0, "taken in the same transaction");
    assert_eq!(ps[0].flush_lane(), 0);
    settle_every(&mut ps);
    let reps = ps[1].pump_lane();
    assert_eq!(
        events(&reps)
            .iter()
            .filter(|e| matches!(e, GroupEvent::InviteReceived { .. }))
            .count(),
        1
    );
}

#[test]
fn the_lane_keeper_is_bounded_and_a_full_one_refuses_the_step() {
    let mut ps = trio_apart();
    let rel = ps[0].rels[&1].clone();
    let mut refused = None;
    for i in 0..(MAX_LANE_OUT + 1) {
        match ps[0].dob(GroupIntent::CreateWithProtection {
            name: format!("Room {i}"),
            relationship_ids: vec![rel.clone()],
            protection: room::RECOMMENDED,
            admins_only: false,
        }) {
            Ok(_) => assert!(i < MAX_LANE_OUT),
            Err(e) => {
                refused = Some((i, e.0));
                break;
            }
        }
    }
    assert_eq!(refused, Some((MAX_LANE_OUT, "lane_out_full")));
    assert_eq!(ps[0].status().lane_out, MAX_LANE_OUT);
}

#[test]
fn a_lane_item_that_needs_a_route_offer_waits_and_goes_once() {
    let mut ps = trio_apart();
    let rel = ps[0].rels[&1].clone();
    let rep = ps[0]
        .dob(GroupIntent::CreateWithProtection {
            name: "Book club".into(),
            relationship_ids: vec![rel],
            protection: room::RECOMMENDED,
            admins_only: false,
        })
        .unwrap();
    ps[0].send_lane(&rep);
    settle_every(&mut ps);
    let id = events(&ps[1].pump_lane())
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .unwrap();
    ps[1]
        .dob(GroupIntent::Accept {
            invite_id: id,
            siblings: vec![],
        })
        .unwrap();
    assert_eq!(
        ps[1].status().lane_out,
        1,
        "the Accept is Core's until the lane takes it"
    );
    // a restart empties the in-memory route offers; the Accept releases a route minted for this Room, so it waits
    ps[1].restart();
    assert_eq!(ps[1].status().lane_out, 1);
    let (r, step) = core!(ps[1], group_lane_flush).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(r, Err(GroupError("no_route_offer")));
    assert_eq!(ps[1].status().lane_out, 1, "kept, never invented");
    assert_eq!(ps[1].status().lane_lost, 0);
    // once offers exist it goes, exactly once
    assert_eq!(ps[1].flush_lane(), 1);
    assert_eq!(ps[1].status().lane_out, 0);
    assert_eq!(ps[1].flush_lane(), 0);
}

#[test]
fn a_lane_item_older_than_the_horizon_is_dropped_and_counted() {
    let mut ps = trio_apart();
    let rel = ps[0].rels[&1].clone();
    let rep = ps[0]
        .dob(GroupIntent::CreateWithProtection {
            name: "Book club".into(),
            relationship_ids: vec![rel],
            protection: room::RECOMMENDED,
            admins_only: false,
        })
        .unwrap();
    ps[0].send_lane(&rep);
    settle_every(&mut ps);
    let id = events(&ps[1].pump_lane())
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .unwrap();
    ps[1]
        .dob(GroupIntent::Accept {
            invite_id: id,
            siblings: vec![],
        })
        .unwrap();
    ps[1].restart();
    ps[1].rt.tick((LANE_OUT_TTL_S + 1) * 1000);
    let (r, step) = core!(ps[1], group_lane_flush).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(r, Ok(true));
    assert_eq!(ps[1].status().lane_out, 0);
    assert_eq!(
        ps[1].status().lane_lost,
        1,
        "counted, so the person is told"
    );
}

/// Alice removes Carol from a three-person Room (three relays): returns the Room id.
fn remove_carol() -> (Vec<P>, Vec<u8>) {
    let mut ps = trio_apart();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let carol = ps[2].account_hex(&conv);
    let rep = ps[0]
        .dob(GroupIntent::Remove {
            conversation_id: conv.clone(),
            account: carol,
        })
        .unwrap();
    assert!(
        events(std::slice::from_ref(&rep))
            .iter()
            .any(|e| matches!(e, GroupEvent::CommitPrepared { .. }))
    );
    // the Commit reaches Bob; Carol's copy may or may not apply, she is out either way
    for it in ps[0].outbox() {
        let o = it.to_outbound().unwrap();
        for s in ps[0].seal(&o).unwrap() {
            let to = (0..3)
                .find(|i| ps[*i].device_hex() == hex(&s.device))
                .unwrap();
            let _ = ps[to].open(&s.wrapper);
        }
        let step = core!(ps[0], group_outbox_done, &[it.id]).unwrap();
        assert!(ps[0].rt.settle(&step));
    }
    (ps, conv)
}

#[test]
fn a_route_update_is_queued_in_cores_outbox_survives_a_restart_and_is_retried_until_deposited() {
    let (mut ps, conv) = remove_carol();
    let hexconv = hex(&conv);
    for i in [0usize, 1] {
        assert!(
            ps[i].status().route_owed.contains(&hexconv),
            "member {i} owes a route"
        );
    }
    // Bob mints and queues in one transaction: the owed mark and the frame move together
    ps[1].rt.tick(2000); // a route must outlive the one it replaces (route_not_newer)
    ps[1].rt.supply_routes(4);
    let (r, step) = core!(ps[1], group_route_update, &conv).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(
        r,
        Ok(1),
        "one frame, for Alice: Carol is no longer in the roster"
    );
    assert!(ps[1].status().route_owed.is_empty());
    let queued: Vec<OutItem> = ps[1]
        .outbox()
        .into_iter()
        .filter(|o| matches!(*o.wire, GroupWire::RouteUpdate { .. }))
        .collect();
    assert_eq!(queued.len(), 1);
    // a crash before the host touched it: nothing is lost
    ps[1].restart();
    let queued2: Vec<OutItem> = ps[1]
        .outbox()
        .into_iter()
        .filter(|o| matches!(*o.wire, GroupWire::RouteUpdate { .. }))
        .collect();
    assert_eq!(queued2, queued);
    // the deposit failed (the host never reports done), so the item is sealed again on the next pass and still reaches Alice
    let o = queued2[0].to_outbound().unwrap();
    let first = ps[1].seal(&o).unwrap();
    let second = ps[1].seal(&o).unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(second.len(), 1);
    assert_eq!(
        ps[1]
            .outbox()
            .iter()
            .filter(|x| x.id == queued2[0].id)
            .count(),
        1,
        "still owned until reported deposited"
    );
    let before = ps[0].carriage()["peers"].clone();
    ps[0].open(&second[0].wrapper).unwrap();
    let after = ps[0].carriage()["peers"].clone();
    assert_ne!(before, after, "Alice learned Bob's fresh route");
    // the same wrapper again (a replay, or a double deposit) changes nothing
    let snap = ps[0].carriage();
    let _ = ps[0].open(&second[0].wrapper);
    assert_eq!(ps[0].carriage()["peers"], snap["peers"]);
    // reported deposited: gone
    let step = core!(ps[1], group_outbox_done, &[queued2[0].id]).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(
        ps[1]
            .outbox()
            .iter()
            .all(|x| !matches!(*x.wire, GroupWire::RouteUpdate { .. }))
    );
}

#[test]
fn a_newer_route_update_replaces_the_queued_one_and_a_stale_one_expires() {
    let (mut ps, conv) = remove_carol();
    ps[1].rt.supply_routes(8);
    let (r, step) = core!(ps[1], group_route_update, &conv).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(r, Ok(1));
    let first: Vec<u64> = ps[1].outbox().iter().map(|o| o.id).collect();
    let (r, step) = core!(ps[1], group_route_update, &conv).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(r, Ok(1));
    let updates: Vec<OutItem> = ps[1]
        .outbox()
        .into_iter()
        .filter(|o| matches!(*o.wire, GroupWire::RouteUpdate { .. }))
        .collect();
    assert_eq!(updates.len(), 1, "only the latest route is worth sending");
    assert!(!first.contains(&updates[0].id));
    // After the overlap the old capability is revoked; a fresh frame still advertises the current route.
    ps[1].rt.tick((ROUTE_OVERLAP_S + 1) * 1000);
    let (_revoke, step) = core!(ps[1], group_routes_expire).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(
        ps[1]
            .outbox()
            .iter()
            .filter(|x| matches!(*x.wire, GroupWire::RouteUpdate { .. }))
            .count(),
        1
    );
}

#[test]
fn a_route_update_that_cannot_be_minted_leaves_the_room_owed() {
    let (mut ps, conv) = remove_carol();
    let hexconv = hex(&conv);
    // no offers left to mint a route with: nothing changes and the call can be repeated
    ps[1].rt.core.supply_routes(vec![]);
    let (r, step) = core!(ps[1], group_route_update, &conv).unwrap();
    assert!(ps[1].rt.settle(&step));
    if let Err(e) = r {
        assert_eq!(e.0, "no_route_offer");
        assert!(ps[1].status().route_owed.contains(&hexconv));
        assert!(
            ps[1]
                .outbox()
                .iter()
                .all(|x| !matches!(*x.wire, GroupWire::RouteUpdate { .. }))
        );
    }
    ps[1].rt.supply_routes(4);
    let (r, step) = core!(ps[1], group_route_update, &conv).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(r.is_ok());
}

#[test]
fn route_distribution_survives_offline_expiry_and_restart_with_two_survivors() {
    let (mut ps, conv) = remove_carol();
    ps[1].rt.tick(2000);
    ps[1].rt.supply_routes(4);
    let (r, step) = core!(ps[1], group_route_update, &conv).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(r, Ok(1));
    let queued = ps[1]
        .outbox()
        .into_iter()
        .find(|o| matches!(*o.wire, GroupWire::RouteUpdate { .. }))
        .unwrap();
    ps[1].rt.tick((ROUTE_OVERLAP_S + 1) * 1000);
    ps[1].restart();
    let (revoke, step) = core!(ps[1], group_routes_expire).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(!revoke.is_empty());
    ps[1].restart();
    let (recovered, step) = core!(ps[1], group_routes_expire).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(
        recovered, revoke,
        "retirement must survive a crash before DELETE"
    );
    let old_cap = [vec![0xc4; 16], om_codec::cbor::unhex(&recovered[0].mailbox)].concat();
    let net = ps[1].rt.net.clone();
    let old_deposit = om_core::host::NetCall::Deposit {
        mailbox: old_cap,
        relay_uri: Some(recovered[0].relay_uri.clone()),
        bytes: vec![1, 2, 3],
        quiet: false,
        or_loud: false,
    };
    assert_eq!(net.perform(&old_deposit), om_core::host::NetResult::Ok);
    for grant in recovered {
        net.revoke_deposit(&grant);
        net.revoke_deposit(&grant); // exact DELETE retry
        let step = core!(ps[1], group_route_revoked, &grant).unwrap();
        assert!(ps[1].rt.settle(&step));
    }
    assert_eq!(
        net.perform(&old_deposit),
        om_core::host::NetResult::Err {
            error: om_core::host::NetError::Rejected {
                reason: RejectReason::Revoked
            },
        }
    );
    let (cleared, step) = core!(ps[1], group_routes_expire).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(cleared.is_empty());
    let retry = ps[1]
        .outbox()
        .into_iter()
        .find(|o| matches!(*o.wire, GroupWire::RouteUpdate { .. }))
        .expect("current route still owed");
    assert_ne!(queued.id, retry.id);
    assert_eq!(queued.wire, retry.wire);
    let sealed = ps[1].seal(&retry.to_outbound().unwrap()).unwrap();
    ps[0].open(&sealed[0].wrapper).unwrap();
    let step = core!(ps[1], group_outbox_done, &[queued.id]).unwrap();
    assert!(ps[1].rt.settle(&step)); // a late completion of the expired item cannot clear the debt
    assert_eq!(ps[1].carriage()["routeDebt"].as_array().unwrap().len(), 1);
    let step = core!(ps[1], group_outbox_done, &[retry.id]).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(ps[1].carriage()["routeDebt"].as_array().unwrap().is_empty());
    // The other surviving device can now advertise its replacement through the route it just learned.
    ps[0].rt.tick((ROUTE_OVERLAP_S + 3) * 1000);
    ps[0].rt.supply_routes(4);
    let (r, step) = core!(ps[0], group_route_update, &conv).unwrap();
    assert!(ps[0].rt.settle(&step));
    assert_eq!(r, Ok(1));
    let update = ps[0]
        .outbox()
        .into_iter()
        .find(|o| matches!(*o.wire, GroupWire::RouteUpdate { .. }))
        .unwrap();
    let sealed = ps[0].seal(&update.to_outbound().unwrap()).unwrap();
    ps[1].open(&sealed[0].wrapper).unwrap();
}

// ADR-0229 section 3 item 2: a dedicated queue is retired at its Home after the ADR-0214 overlap and every grant revocation on
// it are over; the debt is durable, retried with a backoff and the same request id, and cleared only on an acknowledgement.

fn replaced_route_after_overlap() -> Vec<P> {
    let (mut ps, conv) = remove_carol();
    ps[1].rt.supply_routes(8);
    let (r, step) = core!(ps[1], group_route_update, &conv).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(r, Ok(1));
    ps
}

#[test]
fn a_replaced_queue_is_retired_only_after_the_overlap_and_its_grant_debt() {
    let mut ps = replaced_route_after_overlap();
    let (due, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(due.is_empty(), "the overlap has not ended");
    ps[1].rt.tick((ROUTE_OVERLAP_S + 1) * 1000);
    let (revoke, step) = core!(ps[1], group_routes_expire).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(!revoke.is_empty());
    let (due, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(
        due.is_empty(),
        "a grant revocation on the queue is outstanding"
    );
    for grant in &revoke {
        let step = core!(ps[1], group_route_revoked, grant).unwrap();
        assert!(ps[1].rt.settle(&step));
    }
    let (due, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(due.len(), revoke.len());
    for (q, g) in due.iter().zip(&revoke) {
        assert_eq!(
            q.relay_uri, g.relay_uri,
            "only the Home that holds the queue"
        );
        assert_eq!(q.mailbox, g.mailbox);
        assert_eq!(q.request_id.len(), 32);
        assert!(q.request_id.bytes().all(|b| b.is_ascii_hexdigit()));
    }
}

#[test]
fn the_retire_debt_survives_restart_retries_with_backoff_and_the_same_request_id() {
    let mut ps = replaced_route_after_overlap();
    ps[1].rt.tick((ROUTE_OVERLAP_S + 1) * 1000);
    let (revoke, step) = core!(ps[1], group_routes_expire).unwrap();
    assert!(ps[1].rt.settle(&step));
    for grant in &revoke {
        let step = core!(ps[1], group_route_revoked, grant).unwrap();
        assert!(ps[1].rt.settle(&step));
    }
    let (first, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(!first.is_empty());
    // the reply is lost and the device restarts: nothing is repeated before the backoff, and nothing is forgotten
    ps[1].restart();
    let (early, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(early.is_empty());
    assert_eq!(
        ps[1].carriage()["queueRetire"].as_array().unwrap().len(),
        first.len()
    );
    ps[1].rt.tick((cg::QUEUE_RETIRE_BACKOFF_S + 1) * 1000);
    let (again, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(again, first, "an exact retry: the same request id");
    // the backoff doubles
    ps[1].rt.tick((cg::QUEUE_RETIRE_BACKOFF_S + 1) * 1000);
    let (early, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(early.is_empty());
    ps[1].rt.tick((cg::QUEUE_RETIRE_BACKOFF_S + 1) * 1000);
    let (third, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(third, first);
    // only an acknowledgement clears it
    for q in &third {
        let step = core!(ps[1], group_queue_retired, q).unwrap();
        assert!(ps[1].rt.settle(&step));
    }
    assert!(
        ps[1].carriage()["queueRetire"]
            .as_array()
            .is_none_or(|a| a.is_empty())
    );
    ps[1].restart();
    ps[1].rt.tick(cg::QUEUE_RETIRE_BACKOFF_MAX_S * 2 * 1000);
    let (none, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(none.is_empty());
}

#[test]
fn an_acknowledgement_for_another_request_id_does_not_clear_the_debt() {
    let mut ps = replaced_route_after_overlap();
    ps[1].rt.tick((ROUTE_OVERLAP_S + 1) * 1000);
    let (revoke, step) = core!(ps[1], group_routes_expire).unwrap();
    assert!(ps[1].rt.settle(&step));
    for grant in &revoke {
        let step = core!(ps[1], group_route_revoked, grant).unwrap();
        assert!(ps[1].rt.settle(&step));
    }
    let (due, step) = core!(ps[1], group_queue_retires).unwrap();
    assert!(ps[1].rt.settle(&step));
    let mut wrong = due[0].clone();
    wrong.request_id = "00".repeat(16);
    let step = core!(ps[1], group_queue_retired, &wrong).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert_eq!(
        ps[1].carriage()["queueRetire"].as_array().unwrap().len(),
        due.len()
    );
}

/// ADR-0330: the in-place move of ADR-0328 travels as a `migration` frame (kind 7) through real Cores. With larger
/// Rooms off nothing starts; with them on, the coordinator's Core queues one frame per other device, accepts its own
/// move by itself (G10), the others apply it, and all three are at the same new epoch and still talk.
#[test]
fn a_coordinator_raises_a_room_in_place_over_migration_frames() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let raise = || GroupIntent::RaiseLimit {
        conversation_id: conv.clone(),
    };
    assert_eq!(ps[0].dob(raise()).unwrap_err().0, "large_rooms_off");
    let epoch = ps[0].detail(&conv).summary.epoch;
    ps[0].rt.core.enable_large_rooms();
    let rep = ps[0].dob(raise()).unwrap();
    assert!(
        events(std::slice::from_ref(&rep))
            .iter()
            .any(|e| matches!(e, GroupEvent::CommitPrepared { .. }))
    );
    let queued: Vec<_> = ps[0]
        .outbox()
        .into_iter()
        .filter(|o| matches!(*o.wire, GroupWire::Migration { .. }))
        .collect();
    assert_eq!(queued.len(), 2, "one frame per other device");
    drain(&mut ps, 0);
    for p in &ps {
        assert_eq!(p.detail(&conv).summary.epoch, epoch + 1);
    }
    all_talk(&mut ps, &conv);
    for p in &ps {
        let mut t = p.texts(&conv);
        t.retain(|x| x.starts_with("from "));
        t.sort();
        assert_eq!(t, vec!["from 0", "from 1", "from 2"]);
    }
}

/// ADR-0331: in a profile-4 Room the devices that joined refresh their own leaves through real Cores as `key_update`
/// frames (kind 11). `Core::group_key_updates` does nothing with larger Rooms off; with them on it sends one update per
/// due Room, Core accepts it by itself (G10), the others apply it, a second call finds nothing due, and all still talk.
#[test]
fn joined_devices_refresh_their_leaves_over_key_update_frames() {
    let mut ps = trio();
    ps[0].rt.core.enable_large_rooms();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let mut epoch = ps[0].detail(&conv).summary.epoch;
    let refresh = |p: &mut P| -> Vec<GroupReply> {
        let (r, step) = p.rt.core.group_key_updates(&p.ctx).unwrap();
        assert!(p.rt.settle(&step));
        let mut reps = r.unwrap();
        reps.extend(p.settle_commits());
        reps
    };
    assert!(refresh(&mut ps[1]).is_empty(), "switch off: nothing sent");
    assert!(
        refresh(&mut ps[0]).is_empty(),
        "the creator's leaf is fresh"
    );
    for i in [1, 2] {
        ps[i].rt.core.enable_large_rooms();
        let reps = refresh(&mut ps[i]);
        assert!(
            events(&reps)
                .iter()
                .any(|e| matches!(e, GroupEvent::CommitPrepared { .. }))
        );
        let queued = ps[i]
            .outbox()
            .into_iter()
            .filter(|o| matches!(*o.wire, GroupWire::KeyUpdate { .. }))
            .count();
        assert_eq!(queued, 2, "one frame per other device");
        drain(&mut ps, i);
        epoch += 1;
        for p in &ps {
            assert_eq!(p.detail(&conv).summary.epoch, epoch);
        }
        assert!(refresh(&mut ps[i]).is_empty(), "refreshed: nothing due");
    }
    all_talk(&mut ps, &conv);
    for p in &ps {
        let mut t = p.texts(&conv);
        t.retain(|x| x.starts_with("from "));
        t.sort();
        assert_eq!(t, vec!["from 0", "from 1", "from 2"]);
    }
}

/// Carol writes while offline; meanwhile Alice tightens the Room, a Commit that moves its epoch. When Carol comes back she
/// first takes Alice's Commit (the host polls before it drains) and then sends what she wrote: it was encrypted at the
/// old epoch, which nobody opens any more, so Core encrypts it again at the new one as the same message (ADR-0173 rule 3).
fn written_offline_across_an_epoch_move() -> (Vec<P>, Vec<u8>, Vec<OutItem>) {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    drain(&mut ps, 0);
    ps[2]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "written offline".into(),
        })
        .unwrap();
    let before = ps[2].outbox();
    assert_eq!(
        before.len(),
        2,
        "one frame for Alice, one for Bob, both queued"
    );
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::Protection(2),
            confirmed: false,
        })
        .unwrap();
    drain(&mut ps, 0);
    assert!(
        !ps[2].detail(&conv).protection.members_may_invite,
        "Carol took the Commit"
    );
    (ps, conv, before)
}

fn count(p: &P, conv: &[u8], text: &str) -> usize {
    p.texts(conv).iter().filter(|t| *t == text).count()
}

#[test]
fn a_room_message_written_offline_arrives_after_the_epoch_moved() {
    let (mut ps, conv, before) = written_offline_across_an_epoch_move();
    let after = ps[2].outbox();
    assert_eq!(after.len(), 2);
    assert!(
        after
            .iter()
            .zip(&before)
            .all(|(a, b)| a.id == b.id && a.wire != b.wire),
        "the same queued items, encrypted again"
    );
    for (to, r) in flush(&mut ps, 2) {
        r.unwrap_or_else(|e| panic!("destination {to}: {e}"));
    }
    for i in [0usize, 1, 2] {
        assert_eq!(
            count(&ps[i], &conv, "written offline"),
            1,
            "member {i} has it once"
        );
    }
    let st = ps[2].rt.core.debug_app_state(&ps[2].ctx).unwrap();
    assert!(
        st["groupCarriage"].get("appResend").is_none(),
        "nothing kept once the frames left"
    );
}

#[test]
fn a_host_that_read_the_outbox_before_the_epoch_moved_still_sends_the_current_frame() {
    let (mut ps, conv, before) = written_offline_across_an_epoch_move();
    let mut done = vec![];
    for it in &before {
        for s in ps[2].seal(&it.to_outbound().unwrap()).unwrap() {
            let to = (0..3)
                .find(|i| ps[*i].device_hex() == hex(&s.device))
                .unwrap();
            ps[to].open(&s.wrapper).unwrap();
        }
        done.push(it.id);
    }
    let ctx = ps[2].ctx.clone();
    let step = ps[2].rt.core.group_outbox_done(&ctx, &done).unwrap();
    assert!(ps[2].rt.settle(&step));
    for i in [0usize, 1] {
        assert_eq!(
            count(&ps[i], &conv, "written offline"),
            1,
            "member {i} has it"
        );
    }
}

// ADR-0346: each device renews its own per-Room route before it ends (two thirds of its life, plus a spread), and a device
// that comes back after its route ended mints a fresh one; a member that learns a fresh route from a device that may have
// missed its own renewal answers once with its current route.

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

fn tick_all(ps: &mut [P], ms: u64) {
    for p in ps {
        p.rt.tick(ms);
    }
}

impl P {
    /// What the driver does on a pass for each Room in `route_owed`: mint a route and queue its `route_update` frames.
    fn renew_routes(&mut self) -> usize {
        let mut n = 0;
        for room in self.status().route_owed {
            self.rt.supply_routes(4);
            let conv = om_codec::cbor::unhex(&room);
            let (r, step) = self.rt.core.group_route_update(&self.ctx, &conv).unwrap();
            assert!(self.rt.settle(&step));
            n += r.unwrap();
        }
        n
    }
}

/// Seal and deposit everything `from` has queued, but only `online` destinations read their mailbox before the
/// wrappers end; a frame that cannot be sealed (`route_stale`) stays queued.
fn flush_to(ps: &mut [P], from: usize, online: &[usize]) -> Vec<String> {
    let mut refused = vec![];
    let mut done = vec![];
    for it in ps[from].outbox() {
        match ps[from].seal(&it.to_outbound().unwrap()) {
            Ok(sealed) => {
                for s in sealed {
                    let to = (0..ps.len())
                        .find(|i| ps[*i].device_hex() == hex(&s.device))
                        .unwrap();
                    if online.contains(&to) {
                        ps[to]
                            .open(&s.wrapper)
                            .unwrap_or_else(|e| panic!("destination {to}: {e}"));
                    }
                }
                done.push(it.id);
            }
            Err(e) => refused.push(e.0.to_string()),
        }
    }
    let step = core!(ps[from], group_outbox_done, &done).unwrap();
    assert!(ps[from].rt.settle(&step));
    refused
}

fn talk_both_ways(ps: &mut [P], conv: &[u8], tag: &str) {
    for i in 0..ps.len() {
        let text = format!("{tag} {i}");
        ps[i]
            .dob(GroupIntent::SendText {
                conversation_id: conv.to_vec(),
                text: text.clone(),
            })
            .unwrap();
        drain(ps, i);
        for (j, p) in ps.iter().enumerate() {
            assert_eq!(count(p, conv, &text), 1, "member {j} has {text:?}");
        }
    }
}

#[test]
fn a_quiet_room_renews_its_routes_and_still_delivers_after_the_first_ones_end() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let hexconv = hex(&conv);
    tick_all(&mut ps, 10 * DAY_MS);
    for p in &ps {
        assert!(p.status().route_owed.is_empty(), "a young route is kept");
    }
    tick_all(&mut ps, 8 * DAY_MS); // day 18: past every route's renewal point (day 15 to 17)
    for i in 0..3 {
        assert!(
            ps[i].status().route_owed.contains(&hexconv),
            "member {i} renews its route"
        );
        assert_eq!(ps[i].renew_routes(), 2, "one route_update per other device");
        assert!(ps[i].status().route_owed.is_empty());
        drain(&mut ps, i);
    }
    for p in &ps {
        assert!(
            p.outbox().is_empty(),
            "everyone was online: nobody answers or passes a route on"
        );
    }
    // a renewal does not cut the old route short: a sender that has not learned the fresh one still delivers to it
    let mine = ps[1].carriage()["mine"][&hexconv].clone();
    assert_eq!(mine.as_array().unwrap().len(), 2);
    assert!(
        mine.as_array()
            .unwrap()
            .iter()
            .all(|r| r["retiredAt"].is_null())
    );
    tick_all(&mut ps, 13 * DAY_MS); // day 31: every first route has ended, none of the fresh ones is due
    for p in &ps {
        assert!(p.status().route_owed.is_empty());
    }
    talk_both_ways(&mut ps, &conv, "day 31 from");
}

/// ADR-0453: leaving a delivery service (a guest moving to their own) replaces the Room's routes there too.
#[test]
fn leaving_a_delivery_service_replaces_the_rooms_route_there() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let hexconv = hex(&conv);
    let routes = |p: &P| p.carriage()["mine"][&hexconv].as_array().unwrap().clone();
    let old = routes(&ps[1]).last().unwrap()["entries"][0]["relayUri"]
        .as_str()
        .unwrap()
        .to_owned();
    ps[1].rt.homes = vec![1];
    let ctx = ps[1].ctx.clone();
    let (_, step) = ps[1].rt.core.retire_home(&ctx, &old, false).unwrap();
    assert!(ps[1].rt.settle(&step));
    assert!(ps[1].status().route_owed.contains(&hexconv));
    assert_eq!(ps[1].renew_routes(), 2, "one route_update per other device");
    drain(&mut ps, 1);
    let mine = routes(&ps[1]);
    let new = mine.last().unwrap();
    assert!(new["retiredAt"].is_null());
    assert_ne!(new["entries"][0]["relayUri"].as_str(), Some(old.as_str()));
    assert!(
        mine[..mine.len() - 1]
            .iter()
            .all(|r| !r["retiredAt"].is_null())
    );
    talk_both_ways(&mut ps, &conv, "after the move from");
}

/// Bob is away from day 0 to day 26. Alice and Carol renew on day 18; their route_update to Bob ends unread on day 25.
/// Back on day 26, Bob renews through their old routes, and each answers with the route he missed, so on day 32, when
/// every first route has ended, all three still reach each other.
#[test]
fn a_device_away_across_the_others_renewals_comes_back_and_both_ways_deliver() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    tick_all(&mut ps, 18 * DAY_MS);
    for i in [0usize, 2] {
        assert_eq!(ps[i].renew_routes(), 2);
        assert!(flush_to(&mut ps, i, &[0, 2]).is_empty());
    }
    for i in [0usize, 2] {
        assert!(ps[i].outbox().is_empty());
    }
    tick_all(&mut ps, 8 * DAY_MS); // day 26
    assert_eq!(ps[1].renew_routes(), 2);
    drain(&mut ps, 1);
    for i in [0usize, 2] {
        assert!(
            ps[i]
                .outbox()
                .iter()
                .any(|o| matches!(*o.wire, GroupWire::RouteUpdate { .. })),
            "member {i} answers Bob"
        );
        drain(&mut ps, i);
    }
    assert!(ps[1].outbox().is_empty(), "Bob does not answer back");
    tick_all(&mut ps, 6 * DAY_MS); // day 32
    talk_both_ways(&mut ps, &conv, "day 32 from");
}

/// Carol refreshed her route early (day 5), so on day 31 Bob still knows a live route of hers but none of Alice's, and
/// his own route ended on day 30 while he was away (day 6 to 31). He mints a fresh one; Carol passes it on to Alice,
/// both answer with their current routes, and every pair reaches each other again.
#[test]
fn a_device_away_past_its_route_end_comes_back_through_one_member() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let hexconv = hex(&conv);
    tick_all(&mut ps, 5 * DAY_MS);
    ps[2].rt.supply_routes(4);
    let (r, step) = core!(ps[2], group_route_update, &conv).unwrap();
    assert!(ps[2].rt.settle(&step));
    assert_eq!(r, Ok(2));
    drain(&mut ps, 2);
    // Bob goes away; Alice renews on day 18 and Carol on day 22, both unread by Bob
    tick_all(&mut ps, 13 * DAY_MS);
    assert_eq!(ps[0].renew_routes(), 2);
    flush_to(&mut ps, 0, &[0, 2]);
    tick_all(&mut ps, 4 * DAY_MS);
    assert_eq!(ps[2].renew_routes(), 2);
    flush_to(&mut ps, 2, &[0, 2]);
    for i in [0usize, 2] {
        flush_to(&mut ps, i, &[0, 2]);
    }
    tick_all(&mut ps, 9 * DAY_MS); // day 31
    assert!(
        ps[1].status().route_owed.contains(&hexconv),
        "Bob's route ended"
    );
    assert_eq!(ps[1].renew_routes(), 2);
    assert_eq!(
        flush_to(&mut ps, 1, &[0, 2]),
        vec!["route_stale".to_string()],
        "Alice's route Bob knows has ended: that frame waits"
    );
    // Carol answers Bob and passes his route to Alice; Alice then answers Bob
    drain(&mut ps, 2);
    drain(&mut ps, 0);
    drain(&mut ps, 1);
    for i in 0..3 {
        drain(&mut ps, i);
    }
    talk_both_ways(&mut ps, &conv, "day 31 from");
}

/// ADR-0351: Bob is away from day 10 to day 60. Alice and Carol keep renewing their routes; by day 60 every route Bob
/// knows has ended and his own ended on day 30, so his fresh route_update frames can reach nobody. He sends the fresh
/// route to his contacts in the Room over the 1:1 chat; each passes it on and answers, and all three talk again.
#[test]
fn a_device_away_from_day_10_to_day_60_comes_back_over_the_one_to_one_lane() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let hexconv = hex(&conv);
    tick_all(&mut ps, 10 * DAY_MS);
    for _day in 10..60 {
        tick_all(&mut ps, DAY_MS);
        for i in [0usize, 2] {
            ps[i].renew_routes();
            flush_to(&mut ps, i, &[0, 2]);
        }
    }
    assert!(
        ps[1].status().route_owed.contains(&hexconv),
        "Bob's route ended while he was away"
    );
    assert_eq!(ps[1].renew_routes(), 2);
    assert_eq!(
        flush_to(&mut ps, 1, &[0, 2]),
        vec!["route_stale".to_string(); 2],
        "every route Bob knows has ended: both frames wait"
    );
    assert_eq!(
        ps[1].status().lane_out,
        2,
        "the fresh route goes to both contacts in the Room over the 1:1 chat"
    );
    assert_eq!(ps[1].flush_lane(), 2);
    settle_every(&mut ps);
    for i in [0usize, 2] {
        assert!(
            ps[i]
                .outbox()
                .iter()
                .any(|o| matches!(*o.wire, GroupWire::RouteUpdate { .. })),
            "member {i} answers Bob"
        );
    }
    for _ in 0..3 {
        for i in [0usize, 2, 1] {
            drain(&mut ps, i);
        }
    }
    talk_both_ways(&mut ps, &conv, "day 60 from");
    // with everyone online again, ordinary renewals (Bob's is due by day 77) send nothing over the lane
    for _day in 60..80 {
        tick_all(&mut ps, DAY_MS);
        for i in 0..3 {
            ps[i].renew_routes();
            drain(&mut ps, i);
            assert_eq!(ps[i].status().lane_out, 0, "member {i}");
        }
    }
    talk_both_ways(&mut ps, &conv, "day 80 from");
}

fn say(p: &mut P, conv: &[u8], text: &str) -> Result<GroupReply, GroupError> {
    p.dob(GroupIntent::SendText {
        conversation_id: conv.to_vec(),
        text: text.into(),
    })
}

fn sending(conv: &[u8], everyone: bool) -> GroupIntent {
    GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting: Setting::MembersMaySend(everyone),
        confirmed: false,
    }
}

fn message(p: &P, conv: &[u8], text: &str) -> GroupMsg {
    match p.view(GroupQuery::Messages {
        conversation_id: conv.to_vec(),
    }) {
        GroupView::Messages(m) => m.into_iter().find(|x| x.text == text).expect(text),
        _ => unreachable!(),
    }
}

#[test]
fn only_admins_send_is_announced_refuses_a_member_and_can_be_undone() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    say(&mut ps[1], &conv, "before").unwrap();
    drain(&mut ps, 1);
    let first = message(&ps[1], &conv, "before").id;
    // a member may not change it
    assert_eq!(
        ps[1].dob(sending(&conv, false)).unwrap_err().0,
        "not_authorized"
    );
    // neither way is a protection loosening, so no confirmation
    ps[0].dob(sending(&conv, false)).unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        let d = ps[i].detail(&conv);
        assert!(!d.protection.members_may_send, "member {i}");
        assert!(!d.protection.custom, "not a protection field");
        assert_eq!(d.can_post, i == 0, "member {i}");
        assert!(ps[i].notices(&conv).iter().any(|n| {
            n.changes
                .iter()
                .any(|c| c.field == "members_may_send" && c.to == "admins_only" && !c.loosened)
        }));
    }
    assert_eq!(
        say(&mut ps[1], &conv, "no").unwrap_err().0,
        "not_authorized"
    );
    assert_eq!(
        ps[1]
            .dob(GroupIntent::SendReply {
                conversation_id: conv.clone(),
                text: "no".into(),
                reply_to: first.clone(),
            })
            .unwrap_err()
            .0,
        "not_authorized"
    );
    // reacting stays
    ps[1]
        .dob(GroupIntent::SetReaction {
            conversation_id: conv.clone(),
            message_id: first,
            key: "+".into(),
            present: true,
        })
        .unwrap();
    drain(&mut ps, 1);
    say(&mut ps[0], &conv, "admin").unwrap();
    drain(&mut ps, 0);
    assert!(ps[2].texts(&conv).contains(&"admin".to_string()));

    ps[0].dob(sending(&conv, true)).unwrap();
    drain(&mut ps, 0);
    assert!(ps[1].detail(&conv).can_post);
    say(&mut ps[1], &conv, "again").unwrap();
    drain(&mut ps, 1);
    assert!(ps[0].texts(&conv).contains(&"again".to_string()));
}

#[test]
fn a_message_still_queued_when_only_admins_may_send_is_marked_not_sent_and_dropped() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    // Bob writes while offline: the frames stay queued
    say(&mut ps[1], &conv, "queued").unwrap();
    assert!(!ps[1].outbox().is_empty());
    ps[0].dob(sending(&conv, false)).unwrap();
    drain(&mut ps, 0);
    assert!(
        ps[1]
            .outbox()
            .iter()
            .all(|o| !matches!(*o.wire, GroupWire::App { .. })),
        "nothing left to retry"
    );
    assert!(message(&ps[1], &conv, "queued").not_sent);
    drain(&mut ps, 1);
    for i in [0usize, 2] {
        assert!(!ps[i].texts(&conv).contains(&"queued".to_string()));
    }
}

#[test]
fn a_room_created_for_admins_only_starts_that_way() {
    let mut ps = trio();
    let rels = vec![ps[0].rels[&1].clone()];
    ps[0]
        .dob(GroupIntent::CreateWithProtection {
            name: "News".into(),
            relationship_ids: rels,
            protection: room::RECOMMENDED,
            admins_only: true,
        })
        .unwrap();
    let conv = ps[0].conv();
    let d = ps[0].detail(&conv);
    assert!(d.can_post);
    assert!(!d.protection.members_may_send);
}

fn admin(conv: &[u8], account: &str, admin: bool) -> GroupIntent {
    GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting: Setting::Admin {
            account: account.into(),
            admin,
        },
        confirmed: false,
    }
}

/// Each person's account, learnt from a message they send into the Room.
fn accounts(ps: &mut [P], conv: &[u8]) -> Vec<String> {
    (0..ps.len())
        .map(|i| {
            let text = format!("hello from {i}");
            say(&mut ps[i], conv, &text).unwrap();
            drain(ps, i);
            message(&ps[i], conv, &text).sender_account
        })
        .collect()
}

fn person(p: &P, conv: &[u8], account: &str) -> MemberView {
    p.rt.core
        .group_query(
            &p.ctx,
            GroupQuery::Group {
                conversation_id: conv.to_vec(),
            },
        )
        .unwrap()
        .map(|v| match v {
            GroupView::Group(d) => d.people.into_iter().find(|x| x.account == account),
            _ => unreachable!(),
        })
        .unwrap()
        .unwrap()
}

#[test]
fn the_creator_makes_and_removes_admins_within_the_ceiling_and_one_always_remains() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let a = accounts(&mut ps, &conv);
    assert_eq!(person(&ps[0], &conv, &a[0]).roles, ["Admin"]);
    assert!(person(&ps[0], &conv, &a[1]).can_make_admin);
    assert!(!person(&ps[1], &conv, &a[2]).can_make_admin);
    assert_eq!(
        ps[1].dob(admin(&conv, &a[2], true)).unwrap_err().0,
        "not_authorized"
    );
    // the only admin cannot stop being one
    assert_eq!(
        ps[0].dob(admin(&conv, &a[0], false)).unwrap_err().0,
        "last_admin"
    );
    ps[0].dob(admin(&conv, &a[1], true)).unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        assert_eq!(person(&ps[i], &conv, &a[1]).roles, ["Admin"], "member {i}");
        assert!(ps[i].notices(&conv).iter().any(|n| {
            n.changes
                .iter()
                .any(|c| c.field == "admin_added" && c.to == a[1])
        }));
    }
    // an appointed admin holds less than the creator: it can neither appoint nor unseat
    assert_eq!(
        ps[1].dob(admin(&conv, &a[2], true)).unwrap_err().0,
        "role_exceeds_ceiling"
    );
    assert_eq!(
        ps[1].dob(admin(&conv, &a[0], false)).unwrap_err().0,
        "role_exceeds_ceiling"
    );
    assert!(!person(&ps[1], &conv, &a[0]).can_remove_admin);
    assert!(person(&ps[0], &conv, &a[1]).can_remove_admin);

    // the second admin's change reaches everyone (in turn: two changes from one state are the race tests at the end of this file)
    ps[1].dob(sending(&conv, false)).unwrap();
    drain(&mut ps, 1);
    for i in [0usize, 2] {
        assert!(!ps[i].detail(&conv).protection.members_may_send);
    }

    ps[0].dob(admin(&conv, &a[1], false)).unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        assert_eq!(person(&ps[i], &conv, &a[1]).roles, ["Member"], "member {i}");
    }
}

#[test]
fn an_admin_renames_and_describes_the_room_and_every_member_is_told() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let rename = |name: &str, description: &str| GroupIntent::RoomSetting {
        conversation_id: conv.clone(),
        setting: Setting::Profile {
            name: name.into(),
            description: description.into(),
        },
        confirmed: false,
    };
    assert!(ps[0].detail(&conv).can_manage_profile);
    assert!(!ps[1].detail(&conv).can_manage_profile);
    assert_eq!(
        ps[1].dob(rename("Mine", "")).unwrap_err().0,
        "not_authorized"
    );
    assert!(ps[0].dob(rename("", "")).is_err());
    ps[0].dob(rename("Readers", "One book a month")).unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        let d = ps[i].detail(&conv);
        assert_eq!(d.summary.name, "Readers", "member {i}");
        assert_eq!(d.description.as_deref(), Some("One book a month"));
        assert!(ps[i].notices(&conv).iter().any(|n| {
            n.changes
                .iter()
                .any(|c| c.field == "name" && c.from == "Book club" && c.to == "Readers")
        }));
    }
    ps[0].dob(rename("Readers", "")).unwrap();
    drain(&mut ps, 0);
    assert_eq!(ps[2].detail(&conv).description, None);
}

#[test]
fn an_admin_removes_another_members_message_and_everyone_sees_that_it_was_removed() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    say(&mut ps[1], &conv, "regrettable").unwrap();
    drain(&mut ps, 1);
    let id = message(&ps[0], &conv, "regrettable").id;
    let remove = GroupIntent::Redact {
        conversation_id: conv.clone(),
        message_id: id.clone(),
    };
    // a member may not, and the author deletes rather than removes
    assert!(!ps[2].detail(&conv).can_redact);
    assert_eq!(ps[2].dob(remove.clone()).unwrap_err().0, "not_authorized");
    assert_eq!(ps[1].dob(remove.clone()).unwrap_err().0, "own_message");
    assert!(ps[0].detail(&conv).can_redact);
    ps[0].dob(remove.clone()).unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        let GroupView::Messages(m) = ps[i].view(GroupQuery::Messages {
            conversation_id: conv.clone(),
        }) else {
            unreachable!()
        };
        let m = m.into_iter().find(|x| x.id == id).expect("still listed");
        assert!(m.redacted && m.text.is_empty(), "member {i}");
    }
    // a second removal changes nothing
    assert_eq!(ps[0].dob(remove).unwrap_err().0, "not_found");
}

#[test]
fn a_removal_that_arrives_before_the_message_still_removes_it() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    say(&mut ps[1], &conv, "regrettable").unwrap();
    // only the admin gets it for now
    let items = ps[1].outbox();
    let mut late = vec![];
    let mut done = vec![];
    for it in items {
        for s in ps[1].seal(&it.to_outbound().unwrap()).unwrap() {
            if hex(&s.device) == ps[0].device_hex() {
                ps[0].open(&s.wrapper).unwrap();
            } else {
                late.push(s);
            }
        }
        done.push(it.id);
    }
    let bob = &mut ps[1];
    let step = bob.rt.core.group_outbox_done(&bob.ctx, &done).unwrap();
    assert!(bob.rt.settle(&step));
    let id = message(&ps[0], &conv, "regrettable").id;
    ps[0]
        .dob(GroupIntent::Redact {
            conversation_id: conv.clone(),
            message_id: id.clone(),
        })
        .unwrap();
    drain(&mut ps, 0);
    for s in late {
        ps[2].open(&s.wrapper).unwrap();
    }
    assert!(!ps[2].texts(&conv).contains(&"regrettable".to_string()));
}

fn pinned(p: &P, conv: &[u8], text: &str) -> bool {
    message(p, conv, text).pin.is_some_and(|x| x.present)
}

#[test]
fn a_pin_reaches_everyone_and_needs_the_capability() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    say(&mut ps[0], &conv, "meet at six").unwrap();
    drain(&mut ps, 0);
    let id = message(&ps[0], &conv, "meet at six").id;
    let pin = |present| GroupIntent::SetPin {
        conversation_id: conv.clone(),
        message_id: id.clone(),
        present,
    };
    // the Member role holds `room.pin`
    assert!(ps[1].detail(&conv).can_pin);
    ps[1].dob(pin(true)).unwrap();
    drain(&mut ps, 1);
    for i in [0usize, 1, 2] {
        assert!(pinned(&ps[i], &conv, "meet at six"), "member {i}");
    }
    // two changes made at once settle alike for everyone, whatever order they arrive in
    ps[0].dob(pin(false)).unwrap();
    ps[2].dob(pin(true)).unwrap();
    drain(&mut ps, 2);
    drain(&mut ps, 0);
    let states: Vec<bool> = ps.iter().map(|p| pinned(p, &conv, "meet at six")).collect();
    assert!(states.windows(2).all(|w| w[0] == w[1]), "{states:?}");
    // a device that does not know the message yet, or has lost the capability, is refused
    let mut unknown = pin(true);
    if let GroupIntent::SetPin { message_id, .. } = &mut unknown {
        *message_id = "00".repeat(16);
    }
    assert_eq!(ps[1].dob(unknown).unwrap_err().0, "not_found");
}

#[test]
fn a_removed_message_cannot_be_pinned() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    say(&mut ps[1], &conv, "noise").unwrap();
    drain(&mut ps, 1);
    let noise = message(&ps[0], &conv, "noise").id;
    ps[0]
        .dob(GroupIntent::Redact {
            conversation_id: conv.clone(),
            message_id: noise.clone(),
        })
        .unwrap();
    drain(&mut ps, 0);
    let pin = GroupIntent::SetPin {
        conversation_id: conv.clone(),
        message_id: noise,
        present: true,
    };
    assert_eq!(ps[0].dob(pin).unwrap_err().0, "not_found");
}

fn successor(conv: &[u8], account: &str) -> GroupIntent {
    GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting: Setting::Successor {
            account: account.into(),
        },
        confirmed: false,
    }
}

fn leave(conv: &[u8]) -> GroupIntent {
    GroupIntent::Leave {
        conversation_id: conv.to_vec(),
    }
}

#[test]
fn the_creator_hands_the_group_over_and_then_leaves() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let a = accounts(&mut ps, &conv);
    // the only person in charge cannot leave yet, and asking does not close the group on this device
    assert!(ps[0].detail(&conv).leave_needs_successor);
    assert!(!ps[1].detail(&conv).leave_needs_successor);
    assert_eq!(
        ps[0].dob(leave(&conv)).unwrap_err().0,
        "governance_would_empty"
    );
    say(&mut ps[0], &conv, "still here").unwrap();
    drain(&mut ps, 0);
    // nobody else can appoint, and nobody can appoint themselves or a stranger
    assert_eq!(
        ps[1].dob(successor(&conv, &a[2])).unwrap_err().0,
        "not_authorized"
    );
    for who in [a[0].clone(), "00".repeat(32)] {
        assert_eq!(
            ps[0].dob(successor(&conv, &who)).unwrap_err().0,
            "not_a_member"
        );
    }

    ps[0].dob(successor(&conv, &a[1])).unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        assert_eq!(person(&ps[i], &conv, &a[1]).roles, ["Admin"], "member {i}");
        assert!(!ps[i].detail(&conv).leave_needs_successor, "member {i}");
        assert!(ps[i].notices(&conv).iter().any(|n| {
            n.changes
                .iter()
                .any(|c| c.field == "in_charge_added" && c.to == a[1])
        }));
    }
    // handing over twice changes nothing
    ps[0].dob(successor(&conv, &a[1])).unwrap();
    assert!(ps[0].outbox().is_empty());

    ps[0].dob(leave(&conv)).unwrap();
    drain(&mut ps, 0);
    drain(&mut ps, 1);
    assert_eq!(ps[0].groups(), 0);
    for i in [1usize, 2] {
        assert_eq!(ps[i].detail(&conv).summary.members, 2, "member {i}");
    }
    // Bob holds everything the creator held: he can appoint an admin, and hand over in turn
    ps[1].dob(admin(&conv, &a[2], true)).unwrap();
    drain(&mut ps, 1);
    assert_eq!(person(&ps[2], &conv, &a[2]).roles, ["Admin"]);
    assert!(ps[1].detail(&conv).leave_needs_successor);
}

#[test]
fn a_handover_left_half_done_leaves_both_in_charge_and_can_be_finished() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let a = accounts(&mut ps, &conv);
    // the first step alone (the admin role), as if the app closed there
    ps[0].dob(admin(&conv, &a[1], true)).unwrap();
    drain(&mut ps, 0);
    assert!(ps[0].detail(&conv).leave_needs_successor);
    ps[0].dob(successor(&conv, &a[1])).unwrap();
    drain(&mut ps, 0);
    // both are in charge: either may go
    assert!(!ps[0].detail(&conv).leave_needs_successor);
    ps[1].dob(leave(&conv)).unwrap();
    drain(&mut ps, 1);
    drain(&mut ps, 0);
    assert_eq!(ps[1].groups(), 0);
    assert_eq!(ps[2].detail(&conv).summary.members, 2);
    assert!(ps[0].detail(&conv).leave_needs_successor);
}

#[test]
fn the_last_person_in_a_group_ends_it_by_leaving() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    let a = {
        say(&mut ps[1], &conv, "hi").unwrap();
        drain(&mut ps, 1);
        message(&ps[1], &conv, "hi").sender_account
    };
    ps[0]
        .dob(GroupIntent::Remove {
            conversation_id: conv.clone(),
            account: om_core::crypto::unhex(&a).unwrap(),
        })
        .unwrap();
    drain(&mut ps, 0);
    assert!(!ps[0].detail(&conv).leave_needs_successor);
    let r = ps[0].dob(leave(&conv)).unwrap();
    assert!(r.out.is_empty());
    assert!(
        r.events
            .iter()
            .any(|e| matches!(e, GroupEvent::NoLongerMember { .. }))
    );
    assert_eq!(ps[0].groups(), 0);
}

// ---- two changes from one state (ADR-0367) ---------------------------------------------------------------------

/// `from`'s outbox sealed and taken, not yet delivered: `(destination, wrapper)`.
fn pack(ps: &mut [P], from: usize) -> Vec<(usize, Vec<u8>)> {
    let mut out = vec![];
    let mut done = vec![];
    for it in ps[from].outbox() {
        for s in ps[from].seal(&it.to_outbound().unwrap()).unwrap() {
            let to = (0..ps.len())
                .find(|i| ps[*i].device_hex() == hex(&s.device))
                .expect("a destination Core");
            out.push((to, s.wrapper));
        }
        done.push(it.id);
    }
    let step = core!(ps[from], group_outbox_done, &done).unwrap();
    assert!(ps[from].rt.settle(&step));
    out
}

fn deliver(ps: &mut [P], frames: &[(usize, Vec<u8>)], to: usize) -> Vec<GroupEvent> {
    let mut all = vec![];
    for (_, w) in frames.iter().filter(|(t, _)| *t == to) {
        all.extend(ps[to].open(w).unwrap().events);
    }
    all
}

/// What this device keeps about the group's recent past (`GroupPast`).
fn past(p: &P, conv: &[u8]) -> serde_json::Value {
    p.rt.core.debug_app_state(&p.ctx).unwrap()["groupPast"][hex(conv)].clone()
}

fn behind(p: &P, conv: &[u8]) -> bool {
    // asked for in vain six times, a Commit is not waited for any more
    (past(p, conv)["wanted"].as_array())
        .is_some_and(|w| w.iter().any(|w| w["tries"].as_u64().unwrap() < 6))
}

fn person_out(conv: &[u8], account: &str) -> GroupIntent {
    GroupIntent::Remove {
        conversation_id: conv.to_vec(),
        account: om_codec::cbor::unhex(account),
    }
}

/// Alice, Bob and Carol in one group with Bob an admin; their accounts.
fn two_admins() -> (Vec<P>, Vec<u8>, Vec<String>) {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let a = accounts(&mut ps, &conv);
    ps[0].dob(admin(&conv, &a[1], true)).unwrap();
    drain(&mut ps, 0);
    (ps, conv, a)
}

#[test]
fn the_side_that_lost_a_race_knows_it_in_either_order_and_after_a_restart() {
    for alice_first in [true, false] {
        let (mut ps, conv, _) = two_admins();
        ps[0].dob(sending(&conv, false)).unwrap();
        ps[1].dob(sending(&conv, false)).unwrap();
        let from_alice = pack(&mut ps, 0);
        let from_bob = pack(&mut ps, 1);
        deliver(&mut ps, &from_bob, 0);
        assert!(!behind(&ps[0], &conv), "the coordinator's change stands");
        let told = deliver(&mut ps, &from_alice, 1);
        assert!(
            told.iter().any(|e| matches!(e, GroupEvent::Behind { .. })),
            "{told:?}"
        );
        assert!(behind(&ps[1], &conv));
        // Carol only receives: she is behind exactly when the losing change came first
        let (first, second) = if alice_first {
            (&from_alice, &from_bob)
        } else {
            (&from_bob, &from_alice)
        };
        deliver(&mut ps, first, 2);
        deliver(&mut ps, second, 2);
        assert_eq!(behind(&ps[2], &conv), !alice_first);

        ps[1].restart();
        assert!(behind(&ps[1], &conv), "kept across a restart");
        // the same Commit again changes nothing and is no error
        let kept = past(&ps[1], &conv);
        ps[0].restart();
        assert!(!behind(&ps[0], &conv));
        assert_eq!(past(&ps[1], &conv), kept);
        // a device that is behind goes on working in its branch
        say(&mut ps[1], &conv, "still writing").unwrap();
    }
}

#[test]
fn a_removal_beats_a_settings_change_made_at_the_same_time() {
    let (mut ps, conv, a) = two_admins();
    ps[0].dob(sending(&conv, false)).unwrap();
    ps[1].dob(person_out(&conv, &a[2])).unwrap();
    let from_alice = pack(&mut ps, 0);
    let from_bob = pack(&mut ps, 1);
    deliver(&mut ps, &from_bob, 0);
    deliver(&mut ps, &from_alice, 1);
    assert!(behind(&ps[0], &conv), "even the coordinator's");
    assert!(!behind(&ps[1], &conv));
}

#[test]
fn a_late_change_is_judged_two_changes_later_and_not_after_that() {
    for later in [1usize, 2] {
        let (mut ps, conv, _) = two_admins();
        ps[0].dob(sending(&conv, false)).unwrap();
        let late = pack(&mut ps, 0);
        // Bob and Carol go on without it
        for i in 0..=later {
            ps[1].dob(sending(&conv, i % 2 == 1)).unwrap();
            let f = pack(&mut ps, 1);
            deliver(&mut ps, &f, 2);
        }
        let kept = past(&ps[2], &conv)["parents"].as_array().unwrap().len();
        assert!(
            kept <= 2,
            "the group's past_epoch_window bounds what is kept"
        );
        for (_, w) in late.iter().filter(|(t, _)| *t == 2) {
            let _ = ps[2].open(w);
        }
        assert_eq!(behind(&ps[2], &conv), later == 1, "{later} later");
    }
}

#[test]
fn an_altered_late_change_is_refused_and_leaves_no_trace() {
    let (mut ps, conv, _) = two_admins();
    ps[0].dob(sending(&conv, false)).unwrap();
    ps[1].dob(sending(&conv, false)).unwrap();
    pack(&mut ps, 1);
    let real = ps[0].outbox()[0].to_outbound().unwrap();
    let flip = |x: &str| {
        let mut b = om_codec::cbor::unhex(x);
        let n = b.len() - 1;
        b[n] ^= 1;
        hex(&b)
    };
    let before = past(&ps[1], &conv);
    for field in 0..3 {
        let mut forged = real.clone();
        if let GroupWire::Commit {
            signed_binding,
            commit,
            signed_intent,
            ..
        } = std::sync::Arc::make_mut(&mut forged.wire)
        {
            match field {
                0 => *signed_binding = flip(signed_binding),
                1 => *commit = flip(commit),
                _ => *signed_intent = signed_intent.as_deref().map(flip),
            }
        }
        for s in ps[0].seal(&forged).unwrap_or_default() {
            if hex(&s.device) == ps[1].device_hex() {
                assert!(ps[1].open(&s.wrapper).is_err(), "field {field}");
            }
        }
        assert_eq!(past(&ps[1], &conv), before, "field {field}");
    }
    let good = pack(&mut ps, 0);
    deliver(&mut ps, &good, 1);
    assert!(behind(&ps[1], &conv));
}

/// Everything every `online` device has to send reaches every online device, in rounds, until nothing moves. What a
/// device refuses is returned as `(destination, reason)`.
fn talk_it_out(ps: &mut [P], online: &[usize]) -> Vec<(usize, String)> {
    talk_it_out_keeping(ps, online, &mut vec![])
}

/// [`talk_it_out`]; what goes to a device that is not online is added to `kept`, as its Home would keep it.
fn talk_it_out_keeping(
    ps: &mut [P],
    online: &[usize],
    kept: &mut Vec<(usize, Vec<u8>)>,
) -> Vec<(usize, String)> {
    let mut refused = vec![];
    let mut later = false;
    for _ in 0..30 {
        let mut moved = false;
        for from in online.iter().copied() {
            let _ = ps[from].settle_commits();
            ps[from].renew_routes();
            moved |= ps[from].flush_lane() > 0;
            for (to, w) in pack(ps, from) {
                moved = true;
                if !online.contains(&to) {
                    kept.push((to, w));
                } else if let Err(e) = ps[to].open(&w) {
                    refused.push((to, e.0.to_string()));
                }
            }
        }
        settle_every(ps);
        for i in online.iter().copied() {
            moved |= !ps[i].pump_lane().is_empty();
            ps[i].pending_refresh();
            let _ = ps[i].pending_retry();
        }
        if !moved && online.iter().all(|i| ps[*i].outbox().is_empty()) {
            if later {
                return refused;
            }
            // A device that came back waits a minute before it asks again for its lost changes.
            later = true;
            tick_all(ps, 61_000);
        } else {
            later = false;
        }
    }
    panic!("still talking after 30 rounds: {refused:?}");
}

fn head(p: &P, conv: &[u8]) -> serde_json::Value {
    p.rt.core.debug_app_state(&p.ctx).unwrap()["groups"][hex(conv)].clone()
}

/// One group again: the same state, nobody waiting, and everyone hears everyone.
fn one_group(ps: &mut [P], conv: &[u8], members: &[usize], tag: &str) {
    for i in members {
        assert!(!behind(&ps[*i], conv), "{tag}: member {i} still waits");
        assert_eq!(
            head(&ps[*i], conv),
            head(&ps[members[0]], conv),
            "{tag}: member {i}"
        );
    }
    for i in members {
        let text = format!("{tag} from {i}");
        say(&mut ps[*i], conv, &text).unwrap();
        let refused = talk_it_out(ps, members);
        assert!(refused.is_empty(), "{tag}: {refused:?}");
        for j in members {
            assert_eq!(count(&ps[*j], conv, &text), 1, "{tag}: {j} has {text:?}");
        }
    }
}

fn rename(conv: &[u8], name: &str) -> GroupIntent {
    GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting: Setting::Profile {
            name: name.into(),
            description: String::new(),
        },
        confirmed: false,
    }
}

fn admins_invite(conv: &[u8]) -> GroupIntent {
    GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting: Setting::MembersMayInvite(false),
        confirmed: false,
    }
}

#[test]
fn a_group_that_split_is_one_group_again_and_nothing_written_is_lost() {
    for alice_first in [true, false] {
        let (mut ps, conv, _) = two_admins();
        ps[0].dob(admins_invite(&conv)).unwrap();
        ps[1].dob(rename(&conv, "Reading circle")).unwrap();
        let from_alice = pack(&mut ps, 0);
        let from_bob = pack(&mut ps, 1);
        // Both sides write before they know of each other; Carol only ever receives.
        say(&mut ps[0], &conv, "alice, meanwhile").unwrap();
        say(&mut ps[1], &conv, "bob, meanwhile").unwrap();
        let (a2, b2) = (pack(&mut ps, 0), pack(&mut ps, 1));
        let (first, second) = if alice_first {
            ([&from_alice, &a2], [&from_bob, &b2])
        } else {
            ([&from_bob, &b2], [&from_alice, &a2])
        };
        for f in first.into_iter().chain(second) {
            for (to, w) in f.iter().filter(|(t, _)| *t == 2) {
                let _ = ps[*to].open(w);
            }
        }
        for (to, w) in from_alice.iter().chain(&a2).filter(|(t, _)| *t == 1) {
            let _ = ps[*to].open(w);
        }
        for (to, w) in from_bob.iter().chain(&b2).filter(|(t, _)| *t == 0) {
            let _ = ps[*to].open(w);
        }
        assert!(behind(&ps[1], &conv));
        // A stop between noticing and repairing loses nothing.
        ps[1].restart();
        ps[2].restart();
        say(&mut ps[1], &conv, "bob, after noticing").unwrap();
        talk_it_out(&mut ps, &[0, 1, 2]);
        one_group(&mut ps, &conv, &[0, 1, 2], "after the split");
        for (i, p) in ps.iter().enumerate() {
            for t in ["alice, meanwhile", "bob, meanwhile", "bob, after noticing"] {
                assert_eq!(count(p, &conv, t), 1, "{i} {t:?} {alice_first}");
            }
            assert_eq!(
                p.detail(&conv).summary.name,
                "Reading circle",
                "asked again"
            );
        }
    }
}

/// Four people, Alice and Bob admins.
fn four(invited: &[usize]) -> (Vec<P>, Vec<u8>) {
    let net = LoopbackNetwork::default();
    let mut ps: Vec<P> = ["Alice", "Bob", "Carol", "Dave"]
        .iter()
        .map(|n| mk(&net, &format!("{}-split", n.to_lowercase()), n))
        .collect();
    for i in 0..4 {
        for j in i + 1..4 {
            connect(&mut ps, i, j);
        }
    }
    let conv = join_all(&mut ps, 0, invited, room::RECOMMENDED);
    let bob = account_of(&ps[1]);
    ps[0].dob(admin(&conv, &bob, true)).unwrap();
    drain(&mut ps, 0);
    (ps, conv)
}

/// The account of `p` (hex), as its own directory of the group has it.
fn account_of(p: &P) -> String {
    p.rt.core.debug_app_state(&p.ctx).unwrap()["groupDevices"][hex(&p.conv())][p.device_hex()]
        ["account"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn two_removals_at_once_both_hold_in_the_end() {
    for order in [[0usize, 1], [1, 0]] {
        let (mut ps, conv) = four(&[1, 2, 3]);
        let (carol, dave) = (account_of(&ps[2]), account_of(&ps[3]));
        ps[0].dob(person_out(&conv, &carol)).unwrap();
        ps[1].dob(person_out(&conv, &dave)).unwrap();
        let f = [pack(&mut ps, 0), pack(&mut ps, 1)];
        for i in order {
            for (to, w) in &f[i] {
                let _ = ps[*to].open(w);
            }
        }
        talk_it_out(&mut ps, &[0, 1, 2, 3]);
        for i in [0, 1] {
            assert_eq!(ps[i].detail(&conv).summary.members, 2, "{order:?} {i}");
        }
        assert_eq!((ps[2].groups(), ps[3].groups()), (0, 0), "{order:?}");
        one_group(&mut ps, &conv, &[0, 1], "both removed");
    }
}

#[test]
fn a_person_added_on_the_losing_branch_is_added_again_by_the_same_invitation() {
    for order in [[0usize, 1], [1, 0]] {
        let (mut ps, conv) = four(&[1, 2]);
        let carol = account_of(&ps[2]);
        let rel = ps[0].rels[&3].clone();
        let rep = ps[0]
            .dob(GroupIntent::Invite {
                conversation_id: conv.clone(),
                relationship_id: rel,
            })
            .unwrap();
        ps[0].send_lane(&rep);
        settle_every(&mut ps);
        accept_room_invite(&mut ps[3]);
        settle_every(&mut ps);
        // Alice adds Dave while Bob removes Carol: the removal counts.
        ps[0].pump_lane();
        ps[1].dob(person_out(&conv, &carol)).unwrap();
        let f = [pack(&mut ps, 0), pack(&mut ps, 1)];
        for i in order {
            for (to, w) in &f[i] {
                let _ = ps[*to].open(w);
            }
        }
        assert_eq!(ps[3].groups(), 1, "Dave is in, on Alice's branch");
        say(&mut ps[3], &conv, "hello from Dave").unwrap();
        talk_it_out(&mut ps, &[0, 1, 2, 3]);
        assert_eq!(ps[2].groups(), 0, "{order:?}");
        assert_eq!(ps[1].detail(&conv).summary.members, 3, "{order:?}");
        one_group(&mut ps, &conv, &[0, 1, 3], "added again");
    }
}

#[test]
fn a_removal_that_lost_is_no_removal_and_the_removed_admin_stays_out() {
    let (mut ps, conv) = four(&[1, 2, 3]);
    let (bob, carol) = (account_of(&ps[1]), account_of(&ps[2]));
    ps[0].dob(person_out(&conv, &bob)).unwrap();
    ps[1].dob(person_out(&conv, &carol)).unwrap();
    let (a, b) = (pack(&mut ps, 0), pack(&mut ps, 1));
    deliver(&mut ps, &b, 2);
    deliver(&mut ps, &b, 3);
    assert_eq!(ps[2].groups(), 0, "Bob's removal came first");
    for (to, w) in &a {
        let _ = ps[*to].open(w);
    }
    for (to, w) in &b {
        if *to == 0 {
            let _ = ps[0].open(w);
        }
    }
    talk_it_out(&mut ps, &[0, 1, 2, 3]);
    assert_eq!(
        ps[2].groups(),
        1,
        "Carol is back: that removal never counted"
    );
    assert_eq!(ps[0].detail(&conv).summary.members, 3);
    one_group(&mut ps, &conv, &[0, 2, 3], "without Bob");
    // Bob is out, and asking does not bring him in.
    assert!(
        past(&ps[1], &conv)["wanted"]
            .as_array()
            .is_none_or(|w| { w.iter().all(|w| w["asked"].as_array().unwrap().is_empty()) })
    );
    let before = head(&ps[0], &conv);
    let wanted = past(&ps[0], &conv)["trail"].as_array().unwrap().clone();
    let last = wanted.last().unwrap();
    let alice = ps[0].device_hex();
    let ask = Outbound {
        to: Target::Device {
            account: om_codec::cbor::unhex(&account_of(&ps[0])),
            device: om_codec::cbor::unhex(&alice),
        },
        wire: GroupWire::ReaddRequest {
            conversation_id: hex(&conv),
            request_id: "11".repeat(16),
            parent_epoch: last["parent_epoch"].as_u64().unwrap(),
            wanted: last["commit"].as_str().unwrap().into(),
            key_package: "00".into(),
        }
        .into(),
    };
    for s in ps[1].seal(&ask).unwrap() {
        assert_eq!(
            ps[0].open(&s.wrapper).map(|_| ()),
            Err(GroupError("non_roster_sender"))
        );
    }
    assert_eq!(head(&ps[0], &conv), before);
}

#[test]
fn a_device_nobody_answers_asks_a_few_times_and_goes_on() {
    let (mut ps, conv, _) = two_admins();
    ps[0].dob(sending(&conv, false)).unwrap();
    ps[1].dob(rename(&conv, "Elsewhere")).unwrap();
    let from_alice = pack(&mut ps, 0);
    pack(&mut ps, 1);
    deliver(&mut ps, &from_alice, 1);
    assert!(behind(&ps[1], &conv));
    let mut asked = 0;
    // two hours, a look every minute
    for _ in 0..120 {
        ps[1].settle_commits();
        asked += pack(&mut ps, 1).len();
        tick_all(&mut ps, 60_000);
    }
    assert_eq!(asked, 6, "six requests, then it stops waiting");
    assert!(!behind(&ps[1], &conv));
    say(&mut ps[1], &conv, "still here").unwrap();
    pack(&mut ps, 1);
    for _ in 0..20 {
        ps[1].settle_commits();
        asked += pack(&mut ps, 1).len();
        tick_all(&mut ps, DAY_MS);
    }
    assert!((15..=21).contains(&asked), "about one a day, {asked}");
    assert!(past(&ps[1], &conv)["wanted"].is_null(), "and then none");
}

#[test]
fn a_request_is_answered_once_and_a_device_only_so_often() {
    let (mut ps, conv, _) = two_admins();
    ps[0].dob(sending(&conv, false)).unwrap();
    ps[1].dob(sending(&conv, false)).unwrap();
    let from_alice = pack(&mut ps, 0);
    pack(&mut ps, 1);
    deliver(&mut ps, &from_alice, 1);
    let ask = ps[1].outbox()[0].to_outbound().unwrap();
    let mut answered = 0;
    for i in 0..6 {
        let mut again = ask.clone();
        if let GroupWire::ReaddRequest { request_id, .. } =
            std::sync::Arc::make_mut(&mut again.wire)
            && i > 1
        {
            *request_id = format!("{i:032x}");
        }
        for s in ps[1].seal(&again).unwrap() {
            let r = ps[0].open(&s.wrapper).unwrap();
            answered += usize::from(
                r.events
                    .iter()
                    .any(|e| matches!(e, GroupEvent::CommitPrepared { .. })),
            );
        }
        pack(&mut ps, 0);
    }
    assert_eq!(
        answered, 3,
        "the repeat is dropped, and three an hour is the most"
    );
}

#[test]
fn a_better_change_that_arrives_two_changes_later_brings_everyone_over() {
    let (mut ps, conv) = four(&[1, 2, 3]);
    let dave = account_of(&ps[3]);
    ps[1].dob(person_out(&conv, &dave)).unwrap();
    let late = pack(&mut ps, 1);
    say(&mut ps[1], &conv, "from the other side").unwrap();
    let late2 = pack(&mut ps, 1);
    for name in ["One", "Two"] {
        ps[0].dob(rename(&conv, name)).unwrap();
        let f = pack(&mut ps, 0);
        deliver(&mut ps, &f, 2);
        deliver(&mut ps, &f, 3);
    }
    say(&mut ps[2], &conv, "from Carol").unwrap();
    let c = pack(&mut ps, 2);
    deliver(&mut ps, &c, 0);
    deliver(&mut ps, &c, 3);
    for (to, w) in late.iter().chain(&late2) {
        let _ = ps[*to].open(w);
    }
    talk_it_out(&mut ps, &[0, 1, 2, 3]);
    assert_eq!(ps[3].groups(), 0, "Dave is out");
    one_group(&mut ps, &conv, &[0, 1, 2], "late");
    for i in [0, 1, 2] {
        assert_eq!(ps[i].detail(&conv).summary.name, "Two");
        assert_eq!(count(&ps[i], &conv, "from the other side"), 1, "{i}");
        assert_eq!(count(&ps[i], &conv, "from Carol"), 1, "{i}");
    }
}

#[test]
fn a_member_that_floods_the_past_with_better_changes_costs_a_bounded_amount() {
    let (mut ps, conv) = four(&[1, 2, 3]);
    let dave = account_of(&ps[3]);
    ps[0].dob(rename(&conv, "Ours")).unwrap();
    pack(&mut ps, 0);
    let profile = ps[1].ctx.profile_id.clone();
    let before = ps[1].rt.store.records(&profile);
    let mut size = 0;
    for i in 0..12 {
        // Bob changes his own past: the same parent, another valid Commit each time.
        ps[1].dob(person_out(&conv, &dave)).unwrap();
        let f = pack(&mut ps, 1);
        for (_, w) in f.iter().filter(|(to, _)| *to == 0) {
            let _ = ps[0].open(w);
        }
        for r in &before {
            ps[1]
                .rt
                .store
                .replace_record(&profile, &r.key, r.value.clone());
        }
        ps[1].restart();
        let kept = past(&ps[0], &conv);
        assert!(kept["wanted"].as_array().unwrap().len() <= 4);
        let now = kept.to_string().len();
        if i == 4 {
            size = now;
        }
        assert!(i <= 4 || now <= size + 64, "{now} after {i}, was {size}");
    }
    pack(&mut ps, 0);
    say(&mut ps[0], &conv, "still working").unwrap();
    // Nobody is on those branches: a device stops waiting for all of them within a day.
    let mut asked = 0;
    for _ in 0..24 * 4 {
        ps[0].settle_commits();
        asked += pack(&mut ps, 0).len();
        tick_all(&mut ps, 15 * 60_000);
    }
    assert!(!behind(&ps[0], &conv));
    assert!(asked <= 4 * 7 + 4, "{asked}");
}

#[test]
fn a_welcome_nobody_asked_for_does_not_move_a_group() {
    let (mut ps, conv, _) = two_admins();
    ps[0].dob(sending(&conv, false)).unwrap();
    ps[1].dob(sending(&conv, false)).unwrap();
    let from_alice = pack(&mut ps, 0);
    pack(&mut ps, 1);
    deliver(&mut ps, &from_alice, 1);
    let ask = pack(&mut ps, 1);
    for (_, w) in &ask {
        ps[0].open(w).unwrap();
    }
    // Alice's answer, but for another request than the one Bob made.
    let real = (ps[0].outbox().iter())
        .map(|o| o.to_outbound().unwrap())
        .find(|o| matches!(*o.wire, GroupWire::ReaddWelcome { .. }))
        .unwrap();
    let before = head(&ps[1], &conv);
    let mut other = real.clone();
    if let GroupWire::ReaddWelcome { request_id, .. } = std::sync::Arc::make_mut(&mut other.wire) {
        *request_id = "22".repeat(16);
    }
    for s in ps[0].seal(&other).unwrap() {
        assert_eq!(
            ps[1].open(&s.wrapper).map(|_| ()),
            Err(GroupError("welcome_without_request"))
        );
    }
    // The right request, but a state that is not the wanted one (Carol's, who has not seen Alice's change).
    let mut other = real.clone();
    if let GroupWire::ReaddWelcome { state, .. } = std::sync::Arc::make_mut(&mut other.wire) {
        *state = "00".into();
    }
    for s in ps[0].seal(&other).unwrap_or_default() {
        assert!(ps[1].open(&s.wrapper).is_err());
    }
    assert_eq!(head(&ps[1], &conv), before);
    assert!(behind(&ps[1], &conv));
    for s in ps[0].seal(&real).unwrap() {
        ps[1].open(&s.wrapper).unwrap();
    }
    assert!(!behind(&ps[1], &conv), "the real one does");
}

/// Bob is behind, Carol and Dave (ordinary members) hold Alice's better change, and Alice, asked first, is away. Returns
/// the one Bob asks next, with its real answer still in its outbox, and the other one.
fn asks_an_ordinary_member(rename_too: bool) -> (Vec<P>, Vec<u8>, usize, usize) {
    let (mut ps, conv) = four(&[1, 2, 3]);
    ps[0].dob(rename(&conv, "Sooner")).unwrap();
    ps[1].dob(admins_invite(&conv)).unwrap();
    let from_alice = pack(&mut ps, 0);
    pack(&mut ps, 1);
    for to in [1, 2, 3] {
        deliver(&mut ps, &from_alice, to);
    }
    if rename_too {
        ps[0].dob(rename(&conv, "Later")).unwrap();
        let f = pack(&mut ps, 0);
        deliver(&mut ps, &f, 2);
        deliver(&mut ps, &f, 3);
    }
    let first = pack(&mut ps, 1);
    assert_eq!(first.iter().map(|x| x.0).collect::<Vec<_>>(), [0]);
    tick_all(&mut ps, 61_000);
    ps[1].settle_commits();
    let ask = pack(&mut ps, 1);
    let [(asked, w)] = &ask[..] else {
        panic!("one request, {}", ask.len())
    };
    ps[*asked].open(w).unwrap();
    (ps, conv, *asked, 5 - *asked)
}

fn readd_answer(p: &P) -> Outbound {
    (p.outbox().iter())
        .map(|o| o.to_outbound().unwrap())
        .find(|o| matches!(*o.wire, GroupWire::ReaddWelcome { .. }))
        .expect("an answer")
}

/// The answer of `by` with its state changed by `f` and signed by `by`, as a member with its own client could send it.
fn forged_answer(ps: &mut [P], by: usize, f: impl Fn(&mut GroupState, &Principal)) -> Vec<u8> {
    let me = Principal::account(om_codec::cbor::unhex(&account_of(&ps[by])));
    let mut out = readd_answer(&ps[by]);
    if let GroupWire::ReaddWelcome { state, .. } = std::sync::Arc::make_mut(&mut out.wire) {
        let mut st = GroupState::decode(&om_codec::cbor::unhex(state)).unwrap();
        st.previous_state_hash = Some(st.hash().to_vec());
        st.state_version += 1;
        f(&mut st, &me);
        *state = hex(&st.encode());
    }
    ps[by].seal(&out).unwrap().remove(0).wrapper
}

/// ADR-0367 section 5, rule 4: a later state is believed only as far as its signer could have made it alone.
#[test]
fn an_ordinary_member_cannot_answer_with_a_state_it_could_not_have_made() {
    type Forge = fn(&mut GroupState, &Principal);
    let forgeries: [(&str, Forge); 7] = [
        ("themselves as admin", |g, me| {
            let id = room::admin_role(g).unwrap().id.clone();
            let m = g.membership.iter_mut().find(|m| m.principal == *me);
            m.unwrap().role_ids = vec![id];
        }),
        ("themselves in governance", |g, me| {
            g.governance.principals.push(me.clone());
            g.governance.principals.sort();
        }),
        ("someone removed", |g, me| {
            let admin = room::admin_role(g).unwrap().id.clone();
            let i = (g.membership.iter())
                .position(|m| m.principal != *me && !m.role_ids.contains(&admin))
                .unwrap();
            g.membership.remove(i);
        }),
        ("someone as another member", |g, me| {
            let m = g.membership.iter_mut().find(|m| m.principal != *me);
            m.unwrap().incarnation = vec![0x5a; 16];
        }),
        ("another coordinator", |g, _| {
            g.coordinator_succession.insert(0, vec![0x5c; 16]);
        }),
        // Members may invite here, but an invitation is completed by someone who may admit.
        ("someone new", |g, me| {
            let mut m = g.member(me).unwrap().clone();
            m.principal = Principal::account(vec![0xee; 32]);
            m.incarnation = vec![0x5b; 16];
            g.membership.push(m);
            g.membership.sort_by(|a, b| a.principal.cmp(&b.principal));
        }),
        ("a new admin", |g, _| {
            let id = room::admin_role(g).unwrap().id.clone();
            let mut m = g.membership[0].clone();
            m.principal = Principal::account(vec![0xee; 32]);
            m.incarnation = vec![0x5b; 16];
            m.role_ids = vec![id];
            g.membership.push(m);
            g.membership.sort_by(|a, b| a.principal.cmp(&b.principal));
        }),
    ];
    for (what, f) in forgeries {
        let (mut ps, conv, hostile, honest) = asks_an_ordinary_member(false);
        let before = head(&ps[1], &conv);
        let w = forged_answer(&mut ps, hostile, f);
        let r = ps[1].open(&w).unwrap_or_else(|e| panic!("{what}: {}", e.0));
        assert!(
            (r.events.iter()).any(|e| matches!(e, GroupEvent::Dropped("welcome_state_unproven"))),
            "{what}: {:?}",
            r.events
        );
        assert_eq!(head(&ps[1], &conv), before, "{what}: nothing moved");
        assert!(behind(&ps[1], &conv), "{what}");
        say(&mut ps[1], &conv, "still writing here").unwrap();
        // The same answer again is no answer any more, also after a restart.
        ps[1].restart();
        assert!(ps[1].open(&w).is_err(), "{what}");
        // The next one asked is somebody else, at once, and that answer counts.
        ps[1].settle_commits();
        let next = pack(&mut ps, 1);
        let asked: Vec<_> = next.iter().map(|x| x.0).collect();
        assert!(asked.contains(&honest), "{what}: {asked:?}");
        for (to, w) in next.iter().filter(|x| x.0 == honest) {
            let _ = ps[*to].open(w);
        }
        talk_it_out(&mut ps, &[0, 1, honest]);
        one_group(&mut ps, &conv, &[0, 1, honest], what);
        assert_eq!(ps[1].detail(&conv).summary.members, 4, "{what}");
    }
}

/// An honest ordinary member cannot vouch for what an admin changed since; the device gets back through that admin.
#[test]
fn a_later_change_by_an_admin_is_not_taken_from_an_ordinary_member() {
    let (mut ps, conv, asked, other) = asks_an_ordinary_member(true);
    for by in [asked, other] {
        let f = pack(&mut ps, by);
        let told = deliver(&mut ps, &f, 1);
        assert!(
            told.iter()
                .any(|e| matches!(e, GroupEvent::Dropped("welcome_state_unproven"))),
            "{told:?}"
        );
        assert!(behind(&ps[1], &conv));
        for to in [0, 5 - by] {
            deliver(&mut ps, &f, to);
        }
        ps[1].settle_commits();
        if by == asked {
            let next = pack(&mut ps, 1);
            deliver(&mut ps, &next, other);
        }
    }
    talk_it_out(&mut ps, &[0, 1, 2, 3]);
    one_group(&mut ps, &conv, &[0, 1, 2, 3], "through the admin");
    assert_eq!(ps[1].detail(&conv).summary.name, "Later");
}

/// The host's steps for a body too large for one frame: seal, upload, send the pointer. The wrapper and the blobs.
fn send_large(p: &mut P, out: &Outbound) -> (Vec<u8>, Vec<Vec<u8>>) {
    let (r, step) = core!(*p, group_large_prepare, out).unwrap();
    assert!(p.rt.settle(&step));
    let (_, pieces) = r.unwrap();
    assert!(!pieces.is_empty());
    for (id, ct) in &pieces {
        let receipt = om_core::host::BlobReceipt {
            read_cap: vec![1; 32],
            locations: vec!["https://home.example/v1/blobs/b".into()],
            digest: om_core::attach::ciphertext_digest(ct),
            expires_at: None,
        };
        let (r, step) = core!(*p, group_large_receipt, id, &receipt).unwrap();
        assert!(p.rt.settle(&step));
        r.unwrap();
    }
    let (r, step) = core!(*p, group_large_send, out).unwrap();
    assert!(p.rt.settle(&step));
    let mut sealed = r.unwrap();
    assert_eq!(sealed.len(), 1);
    let blobs = pieces.into_iter().map(|(_, ct)| ct).collect();
    (sealed.remove(0).wrapper, blobs)
}

/// ADR-0317, ADR-0336: the Welcome of a big group does not fit in one frame. The answer then goes through a BlobStore
/// like an invitation's Welcome. The size limit is lowered here instead of building a group of that size.
#[test]
fn a_recovery_welcome_too_large_for_one_frame_goes_through_a_blob() {
    let (mut ps, conv, _) = two_admins();
    ps[0].dob(rename(&conv, "Sooner")).unwrap();
    ps[1].dob(admins_invite(&conv)).unwrap();
    let from_alice = pack(&mut ps, 0);
    pack(&mut ps, 1);
    deliver(&mut ps, &from_alice, 1);
    deliver(&mut ps, &from_alice, 2);
    let ask = pack(&mut ps, 1);
    deliver(&mut ps, &ask, 0);
    let out = readd_answer(&ps[0]);
    cg::set_direct_limit_for_test(Some(2_000));
    assert_eq!(ps[0].seal(&out).unwrap_err().0, "large_frame");
    let (wrapper, pieces) = send_large(&mut ps[0], &out);
    let before = head(&ps[1], &conv);
    assert_eq!(ps[1].open(&wrapper).unwrap_err().0, "large_frame_fetch");
    assert_eq!(
        head(&ps[1], &conv),
        before,
        "without the blob nothing moves"
    );
    let blobs: Vec<&[u8]> = pieces.iter().map(Vec::as_slice).collect();
    let (r, step) = core!(ps[1], group_frame_receive_large, &wrapper, &blobs).unwrap();
    assert!(ps[1].rt.settle(&step));
    cg::set_direct_limit_for_test(None);
    let r = r.unwrap();
    assert!(
        (r.events.iter()).any(|e| matches!(e, GroupEvent::CaughtUp { .. })),
        "{:?}",
        r.events
    );
    talk_it_out(&mut ps, &[0, 1, 2]);
    one_group(&mut ps, &conv, &[0, 1, 2], "through a blob");
}

/// ADR-0367: the recovery Commit itself may not fit one frame either. It takes the same path, to the other members too.
#[test]
fn a_recovery_commit_too_large_for_one_frame_goes_through_a_blob() {
    let (mut ps, conv, _) = two_admins();
    ps[0].dob(rename(&conv, "Sooner")).unwrap();
    ps[1].dob(admins_invite(&conv)).unwrap();
    let from_alice = pack(&mut ps, 0);
    pack(&mut ps, 1);
    deliver(&mut ps, &from_alice, 1);
    deliver(&mut ps, &from_alice, 2);
    let ask = pack(&mut ps, 1);
    cg::set_direct_limit_for_test(Some(600));
    deliver(&mut ps, &ask, 0);
    let third = hex_dev(&ps[2]);
    let out = (ps[0].outbox().iter())
        .map(|o| o.to_outbound().unwrap())
        .find(|o| {
            matches!(*o.wire, GroupWire::Recovery { .. })
                && matches!(&o.to, Target::Device { device, .. } if *device == third)
        })
        .expect("the recovery Commit for the third member");
    assert_eq!(ps[0].seal(&out).unwrap_err().0, "large_frame");
    let (wrapper, pieces) = send_large(&mut ps[0], &out);
    let before = head(&ps[2], &conv);
    assert_eq!(ps[2].open(&wrapper).unwrap_err().0, "large_frame_fetch");
    assert_eq!(
        head(&ps[2], &conv),
        before,
        "without the blob nothing moves"
    );
    let blobs: Vec<&[u8]> = pieces.iter().map(Vec::as_slice).collect();
    let (r, step) = core!(ps[2], group_frame_receive_large, &wrapper, &blobs).unwrap();
    assert!(ps[2].rt.settle(&step));
    cg::set_direct_limit_for_test(None);
    r.unwrap();
    assert_ne!(head(&ps[2], &conv), before, "the Commit was merged");
}

#[test]
fn a_message_deleted_after_a_split_is_not_sent_again() {
    let (mut ps, conv, _) = two_admins();
    say(&mut ps[1], &conv, "a slip").unwrap();
    let id = message(&ps[1], &conv, "a slip").id;
    assert!(past(&ps[1], &conv)["sent"].to_string().contains(&id));
    ps[1]
        .dob(GroupIntent::DeleteMessage {
            conversation_id: conv.clone(),
            message_id: id.clone(),
        })
        .unwrap();
    let sent = past(&ps[1], &conv)["sent"].clone();
    assert!((sent.as_array().unwrap().iter()).all(|s| s["id"] != id.as_str()));
}

/// ADR-0369: an admin's chosen rights reach everyone, the person who gets them last included, and hold under MLS.
#[test]
fn chosen_admin_rights_hold_for_a_device_that_gets_them_late() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let a = accounts(&mut ps, &conv);
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::AdminRights {
                account: a[1].clone(),
                rights: vec![room::AdminRight::ChangeInfo],
                title: "Host".into(),
            },
            confirmed: false,
        })
        .unwrap();
    // two Commits (the role, then who holds it); carol's copies wait
    let mut late = vec![];
    for _ in 0..3 {
        let frames = pack(&mut ps, 0);
        deliver(&mut ps, &frames, 1);
        late.extend(frames.into_iter().filter(|(to, _)| *to == 2));
        ps[0].settle_commits();
    }
    let title = |p: &P| {
        let people = p.detail(&conv).people;
        let found = people.into_iter().find(|m| m.account == a[1]);
        found.unwrap().title
    };
    assert_eq!(title(&ps[1]).as_deref(), Some("Host"));
    assert_eq!(title(&ps[2]), None);
    deliver(&mut ps, &late, 2);
    assert_eq!(title(&ps[2]).as_deref(), Some("Host"));
    assert_eq!(head(&ps[2], &conv), head(&ps[0], &conv));
    ps[1].dob(rename(&conv, "Hosted")).unwrap();
    drain(&mut ps, 1);
    assert_eq!(ps[2].detail(&conv).summary.name, "Hosted");
    assert_eq!(
        ps[2].dob(rename(&conv, "Mine")).unwrap_err().0,
        "not_authorized"
    );
}

#[path = "groups_carriage_2b/group_links.rs"]
mod group_links;

#[path = "groups_carriage_2b/member_invite.rs"]
mod member_invite;

#[path = "groups_carriage_2b/moderation.rs"]
mod moderation;

#[path = "groups_carriage_2b/files.rs"]
mod files;

#[path = "groups_carriage_2b/own_devices.rs"]
mod own_devices;

#[path = "groups_carriage_2b/mid_call.rs"]
mod mid_call;

/// Bob, a Room Alice made with him, and Carol, whose account crosses a recovery that her surviving controller signed.
/// Alice met Carol after it. Bob never met her.
fn with_a_recovered_person(tag: &str) -> Vec<P> {
    use common::recovery_world::{adopt_via_approval, fresh, world};
    let mut w = world();
    let mut f = fresh(&w.net);
    f.begin(&w.sheet);
    adopt_via_approval(&mut w, &mut f);
    assert!(f.view().is_none(), "account recovery finished");
    let mut ps = vec![
        mk(&w.net, &format!("alice-{tag}"), "Alice"),
        mk(&w.net, &format!("bob-{tag}"), "Bob"),
        P {
            rt: f.rt,
            ctx: f.ctx,
            rels: BTreeMap::new(),
        },
    ];
    connect(&mut ps, 0, 1);
    connect(&mut ps, 0, 2);
    ps
}

fn invite_and_add(ps: &mut [P], conv: &[u8], who: usize) {
    let relationship_id = ps[0].rels[&who].clone();
    let invite = ps[0]
        .dob(GroupIntent::Invite {
            conversation_id: conv.to_vec(),
            relationship_id,
        })
        .unwrap();
    ps[0].send_lane(&invite);
    settle_every(ps);
    accept_room_invite(&mut ps[who]);
    settle_every(ps);
    ps[0].pump_lane();
    drain(ps, 0);
}

/// ADR-0374: a group carries no proof that crosses a recovery (ADR-0229 section 2). Whoever never met the person holds the
/// Add, changes nothing, and follows once the two are contacts.
#[test]
fn someone_who_never_met_a_recovered_person_waits_until_they_are_contacts() {
    let mut ps = with_a_recovered_person("rec-a");
    let conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    invite_and_add(&mut ps, &conv, 2);
    assert_eq!(ps[1].pending(), 1, "Bob holds the Add");
    assert_eq!(ps[1].detail(&conv).summary.members, 2);
    assert_eq!(room_heads(&ps[1]), 0, "nothing unproven is kept");
    connect(&mut ps, 1, 2);
    ps[1].pending_retry();
    assert_eq!(ps[1].pending(), 0);
    all_talk(&mut ps, &conv);
    for p in &ps {
        assert_eq!(p.texts(&conv).len(), 3);
    }
}

/// The same for a newcomer to a group a recovered person is in.
#[test]
fn a_newcomer_waits_until_a_recovered_member_is_a_contact() {
    let mut ps = with_a_recovered_person("rec-b");
    let conv = join_all(&mut ps, 0, &[2], room::RECOMMENDED);
    invite_and_add(&mut ps, &conv, 1);
    assert_eq!(
        (ps[1].groups(), ps[1].pending()),
        (0, 1),
        "the Welcome waits"
    );
    connect(&mut ps, 1, 2);
    ps[1].pending_retry();
    assert_eq!((ps[1].groups(), ps[1].pending()), (1, 0));
}

/// `from` starts a call, `online` are in the group: each of them learns of it and joins (ADR-0382).
fn starts_a_call(ps: &mut [P], from: usize, conv: &[u8], online: &[usize]) {
    for i in online {
        ps[*i].rt.core.enable_group_calls();
    }
    let join = |call_id| GroupIntent::JoinCall {
        conversation_id: conv.to_vec(),
        call_id,
        media_flags: None,
    };
    let rep = ps[from].dob(join(None)).unwrap();
    let id = (rep.events.iter())
        .find_map(|e| match e {
            GroupEvent::CallChanged { call_id, .. } => Some(call_id.as_slice().try_into().unwrap()),
            _ => None,
        })
        .unwrap();
    talk_it_out(ps, online);
    for i in online.iter().filter(|i| **i != from) {
        // refused `unknown_call` where the start was dropped
        ps[*i].dob(join(Some(id))).unwrap();
    }
    talk_it_out(ps, online);
}

fn picture(fill: u8, len: usize) -> Vec<u8> {
    let mut b = b"RIFF\0\0\0\0WEBPVP8 ".to_vec();
    b.resize(len, fill);
    b
}

fn set_photo(conv: &[u8], bytes: Option<&[u8]>) -> GroupIntent {
    GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting: Setting::Photo {
            media_type: bytes.map(|_| "image/webp".into()),
            data: bytes.map(hex),
        },
        confirmed: false,
    }
}

/// The photo this device shows for the group, as the app asks for it, and the tag its summary carries.
fn group_photo(p: &P, conv: &[u8]) -> (Option<String>, Option<String>) {
    let url: Option<String> = p.rt.query(Query::GetPhoto {
        ctx: p.ctx.clone(),
        conversation_id: Some(hex(conv)),
    });
    (url, p.detail(conv).summary.photo_tag)
}

/// ADR-0437: an admin's photo reaches every member inside the group, someone let in later gets it from who let them in,
/// a member may not set one, a new one replaces it and removing it leaves initials everywhere.
#[test]
fn a_group_photo_reaches_members_and_newcomers_and_only_who_may_sets_it() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    let first = picture(1, 32 * 1024);
    assert_eq!(
        ps[1].dob(set_photo(&conv, Some(&first))).unwrap_err().0,
        "not_authorized"
    );
    assert_eq!(
        ps[0]
            .dob(set_photo(&conv, Some(&picture(1, 32 * 1024 + 1))))
            .unwrap_err()
            .0,
        "bad_photo"
    );
    let forged = GroupIntent::RoomSetting {
        conversation_id: conv.clone(),
        setting: Setting::AvatarRef(Some("anything".into())),
        confirmed: false,
    };
    assert_eq!(ps[0].dob(forged).unwrap_err().0, "bad_photo");
    assert_eq!(group_photo(&ps[0], &conv), (None, None));

    ps[0].dob(set_photo(&conv, Some(&first))).unwrap();
    drain(&mut ps, 0);
    let shown = group_photo(&ps[0], &conv);
    assert!(
        shown
            .0
            .as_deref()
            .unwrap()
            .starts_with("data:image/webp;base64,UklGR")
    );
    assert!(shown.1.is_some());
    assert_eq!(group_photo(&ps[1], &conv), shown);
    assert!(
        ps[1]
            .notices(&conv)
            .iter()
            .any(|n| n.changes.iter().any(|c| c.field == "photo"))
    );
    // a rename keeps the photo
    let rename = GroupIntent::RoomSetting {
        conversation_id: conv.clone(),
        setting: Setting::Profile {
            name: "Readers".into(),
            description: String::new(),
        },
        confirmed: false,
    };
    ps[0].dob(rename).unwrap();
    drain(&mut ps, 0);
    assert_eq!(group_photo(&ps[1], &conv), shown);

    invite_and_add(&mut ps, &conv, 2);
    assert_eq!(group_photo(&ps[2], &conv), shown, "the newcomer");

    let second = picture(2, 500);
    ps[0].dob(set_photo(&conv, Some(&second))).unwrap();
    drain(&mut ps, 0);
    let next = group_photo(&ps[0], &conv);
    assert_ne!(next, shown);
    for i in [1usize, 2] {
        assert_eq!(group_photo(&ps[i], &conv), next, "member {i}");
    }
    ps[0].dob(set_photo(&conv, None)).unwrap();
    drain(&mut ps, 0);
    for i in [0usize, 1, 2] {
        assert_eq!(group_photo(&ps[i], &conv), (None, None), "member {i}");
    }
}

/// ADR-0457: a member who missed the photo asks for it after a while, and a member who holds it answers.
#[test]
fn a_missed_group_photo_is_asked_for_again() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let sent = picture(3, 500);
    ps[0].dob(set_photo(&conv, Some(&sent))).unwrap();
    // the change reaches everyone; the picture's own frames are lost on the way
    let mut lost = vec![];
    for it in ps[0].outbox() {
        let o = it.to_outbound().unwrap();
        if !matches!(*o.wire, GroupWire::App { .. }) {
            for s in ps[0].seal(&o).unwrap() {
                let to = (1..3).find(|i| ps[*i].device_hex() == hex(&s.device));
                ps[to.unwrap()].open(&s.wrapper).unwrap();
            }
        }
        lost.push(it.id);
    }
    let step = core!(ps[0], group_outbox_done, &lost).unwrap();
    assert!(ps[0].rt.settle(&step));
    let shown = group_photo(&ps[0], &conv);
    assert_eq!(group_photo(&ps[1], &conv), (None, None));

    // noticed, and nothing asked at once
    ps[1].settle_commits();
    assert!(ps[1].outbox().is_empty());
    // one device is asked each time, in turn: the admin's or Carol's, and only the admin has it
    let mut asked = 0;
    while group_photo(&ps[1], &conv) != shown && asked < 2 {
        asked += 1;
        ps[1].rt.tick(2 * 60 * 60 * 1000);
        ps[1].settle_commits();
        assert_eq!(ps[1].outbox().len(), 1);
        drain(&mut ps, 1);
        drain(&mut ps, 0);
        drain(&mut ps, 2);
    }
    assert_eq!(group_photo(&ps[1], &conv), shown);
    // once it is here, nothing more is asked
    ps[1].rt.tick(2 * 24 * 60 * 60 * 1000);
    ps[1].settle_commits();
    assert!(ps[1].outbox().is_empty());
}
