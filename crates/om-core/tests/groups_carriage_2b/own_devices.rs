// SPDX-License-Identifier: MPL-2.0
//! ADR-0380: a person's other device joins their groups by itself. Alice (0) made the group and lets people in; Bob (1) is
//! a member; Carol (2) is a member who knows both. Another device of somebody comes last in the list.

use super::*;

const MINUTE: u64 = 60_000;
const HOUR: u64 = 60 * MINUTE;

/// Let `of`'s device link an empty one, which gets the next index.
pub(super) fn link(ps: &mut Vec<P>, net: &LoopbackNetwork, of: usize, name: &str) -> usize {
    let mut rt = Runtime::new(name, net);
    rt.clock.set(ps[of].rt.clock.get());
    let ctx = rt.open(&format!("p-{name}"));
    let new = ps.len();
    ps.push(P {
        rt,
        ctx,
        rels: BTreeMap::new(),
    });
    let (offer, ask, ok) = (
        format!("offer-{name}"),
        format!("ask-{name}"),
        format!("ok-{name}"),
    );
    let octx = ps[of].ctx.clone();
    ps[of]
        .rt
        .dispatch(&octx, &offer, IntentBody::OfferDeviceLink);
    ps[of].rt.flush_net(&octx);
    let link = (ps[of].rt)
        .query::<Option<LinkOfferView>>(Query::GetLinkOffer {
            ctx: octx.clone(),
            operation_id: offer,
        })
        .unwrap()
        .link;
    let nctx = ps[new].ctx.clone();
    ps[new].rt.dispatch(
        &nctx,
        &ask,
        IntentBody::RequestDeviceLink {
            link,
            admission_hash: None,
        },
    );
    settle_every(ps);
    let devices: DevicesView = ps[of].rt.query(Query::GetDevices { ctx: octx.clone() });
    let request_id = devices.link_requests[0].request_id.clone();
    let confirmation =
        common::confirmation(&mut ps[of].rt, &octx, "ApproveDeviceLink", &request_id);
    ps[of].rt.dispatch(
        &octx,
        &ok,
        IntentBody::ApproveDeviceLink {
            request_id,
            confirmation,
        },
    );
    assert_eq!(ps[of].rt.outcome(&octx, &ok), Some(OutcomeClass::Committed));
    settle_every(ps);
    settle_every(ps);
    new
}

/// Take a device out of the account of `of`. The device that is gone hears nothing more in these tests.
fn revoke(ps: &mut [P], of: usize, gone: usize) {
    let id = ps[gone].device_hex();
    let ctx = ps[of].ctx.clone();
    let confirmation = common::confirmation(&mut ps[of].rt, &ctx, "RevokeDevice", &id);
    let op = format!("revoke-{id}");
    ps[of].rt.dispatch(
        &ctx,
        &op,
        IntentBody::RevokeDevice {
            device_id: id,
            confirmation,
        },
    );
    assert_eq!(ps[of].rt.outcome(&ctx, &op), Some(OutcomeClass::Committed));
    settle_every(ps);
}

pub(super) fn world(name: &str) -> (LoopbackNetwork, Vec<P>) {
    let net = LoopbackNetwork::default();
    let mut ps: Vec<P> = ["alice", "bob", "carol"]
        .iter()
        .map(|n| mk(&net, &format!("{n}-{name}"), n))
        .collect();
    connect(&mut ps, 0, 1);
    connect(&mut ps, 0, 2);
    connect(&mut ps, 1, 2);
    (net, ps)
}

/// What people do between two looks at their phones: everybody talks, and a few minutes pass.
pub(super) fn a_while(ps: &mut [P], online: &[usize]) -> Vec<(usize, String)> {
    let mut refused = vec![];
    for _ in 0..4 {
        refused.extend(talk_it_out(ps, online));
        tick_all(ps, 11 * MINUTE);
    }
    refused.extend(talk_it_out(ps, online));
    refused
}

fn devices_in(p: &P, conv: &[u8]) -> Vec<String> {
    let s = p.rt.core.debug_app_state(&p.ctx).unwrap();
    let dir = s["groupDevices"][hex(conv)].as_object();
    dir.map(|d| d.keys().cloned().collect()).unwrap_or_default()
}

pub(super) fn has(p: &P, conv: &[u8], device: &str) -> bool {
    devices_in(p, conv).iter().any(|d| d == device)
}

fn why(p: &P, conv: &[u8]) -> Option<OwnDeviceState> {
    p.detail(conv).own_device.map(|v| v.state)
}

/// `device` answers as an app from before ADR-0380, until dropped.
struct OldApp(String);
impl OldApp {
    fn on(p: &P) -> Self {
        let id = p.device_hex();
        om_core::runtime::TEST_OLD_GROUP_APPS.with(|o| o.borrow_mut().insert(id.clone()));
        OldApp(id)
    }
}
impl Drop for OldApp {
    fn drop(&mut self) {
        om_core::runtime::TEST_OLD_GROUP_APPS.with(|o| o.borrow_mut().remove(&self.0));
    }
}

/// `n` devices, one group of three people, everybody hears everybody.
fn all_in(ps: &mut [P], conv: &[u8], devices: &[usize], tag: &str) {
    let ids: Vec<String> = devices.iter().map(|i| ps[*i].device_hex()).collect();
    for i in devices {
        let mut had = devices_in(&ps[*i], conv);
        let mut want = ids.clone();
        had.sort();
        want.sort();
        assert_eq!(had, want, "{tag}: device {i}");
        assert_eq!(ps[*i].detail(conv).summary.members, 3, "{tag}: device {i}");
        assert_eq!(why(&ps[*i], conv), None, "{tag}: device {i}");
    }
    one_group(ps, conv, devices, tag);
}

#[test]
fn a_group_joined_before_linking_comes_to_the_new_device() {
    let (net, mut ps) = world("before");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let phone = link(&mut ps, &net, 1, "bob-phone-before");
    let refused = a_while(&mut ps, &[0, 1, 2, phone]);
    assert!(refused.is_empty(), "{refused:?}");
    all_in(&mut ps, &conv, &[0, 1, 2, phone], "before linking");
    // nobody was asked anything
    for p in &ps {
        assert!(matches!(p.view(GroupQuery::Invites), GroupView::Invites(v) if v.is_empty()));
        assert!(p.detail(&conv).join_requests.is_empty());
    }
    ps[phone].restart();
    one_group(&mut ps, &conv, &[0, 1, 2, phone], "after a restart");
}

#[test]
fn a_group_joined_after_linking_comes_to_the_other_device() {
    let (net, mut ps) = world("after");
    let phone = link(&mut ps, &net, 1, "bob-phone-after");
    let pad = link(&mut ps, &net, 0, "alice-pad-after");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    // Two people's devices ask and add at once: a question from before a change is lost, and asked again.
    let mut refused = a_while(&mut ps, &[0, 1, 2, phone, pad]);
    refused.retain(|(_, why)| why != "wrong_epoch");
    assert!(refused.is_empty(), "{refused:?}");
    all_in(&mut ps, &conv, &[0, 1, 2, phone, pad], "after linking");
}

#[test]
fn several_groups_each_get_the_new_device() {
    let (net, mut ps) = world("several");
    let first = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let rels: Vec<String> = vec![ps[1].rels[&0].clone(), ps[1].rels[&2].clone()];
    let rep = ps[1]
        .dob(GroupIntent::CreateWithProtection {
            name: "Second".into(),
            relationship_ids: rels,
            protection: room::RECOMMENDED,
            admins_only: false,
        })
        .unwrap();
    drop(rep);
    talk_it_out(&mut ps, &[0, 1, 2]);
    for i in [0, 2] {
        let GroupView::Invites(v) = ps[i].view(GroupQuery::Invites) else {
            unreachable!()
        };
        let invite_id = v[0].id.clone();
        ps[i]
            .dob(GroupIntent::Accept {
                invite_id,
                siblings: vec![],
            })
            .unwrap();
    }
    talk_it_out(&mut ps, &[0, 1, 2]);
    let GroupView::Groups(all) = ps[1].view(GroupQuery::Groups) else {
        unreachable!()
    };
    let second = all
        .iter()
        .map(|g| om_codec::cbor::unhex(&g.conversation_id))
        .find(|c| *c != first)
        .unwrap();
    let phone = link(&mut ps, &net, 1, "bob-phone-several");
    a_while(&mut ps, &[0, 1, 2, phone]);
    for conv in [first, second] {
        all_in(&mut ps, &conv, &[0, 1, 2, phone], "several groups");
    }
}

#[test]
fn where_an_admin_approves_new_devices_it_waits_for_the_admin() {
    let (net, mut ps) = world("admin");
    let conv = join_all(&mut ps, 0, &[1, 2], room::MAXIMUM_PRIVACY);
    assert_eq!(ps[1].detail(&conv).protection.new_device_policy, 2);
    let phone = link(&mut ps, &net, 1, "bob-phone-admin");
    let id = ps[phone].device_hex();
    a_while(&mut ps, &[0, 1, 2, phone]);
    for i in [0, 1, 2] {
        assert!(!has(&ps[i], &conv, &id), "nobody said yes yet");
    }
    assert_eq!(ps[phone].groups(), 0);
    assert_eq!(why(&ps[1], &conv), Some(OwnDeviceState::Admin));
    let asked = ps[0].detail(&conv).join_requests;
    assert_eq!(asked.len(), 1);
    assert!(asked[0].own_device, "a device of a member, not a person");
    ps[0]
        .dob(GroupIntent::ApproveJoin {
            invite_id: asked[0].invite_id.clone(),
        })
        .unwrap();
    a_while(&mut ps, &[0, 1, 2, phone]);
    all_in(&mut ps, &conv, &[0, 1, 2, phone], "approved");
    assert!(ps[0].detail(&conv).join_requests.is_empty());
    // the admin's own other device needs nobody else's yes
    let pad = link(&mut ps, &net, 0, "alice-pad-admin");
    a_while(&mut ps, &[0, 1, 2, phone, pad]);
    all_in(&mut ps, &conv, &[0, 1, 2, phone, pad], "the admin's own");
}

#[test]
fn an_admin_who_says_no_is_not_asked_again() {
    let (net, mut ps) = world("no");
    let conv = join_all(&mut ps, 0, &[1, 2], room::MAXIMUM_PRIVACY);
    let phone = link(&mut ps, &net, 1, "bob-phone-no");
    let id = ps[phone].device_hex();
    a_while(&mut ps, &[0, 1, 2, phone]);
    let invite_id = ps[0].detail(&conv).join_requests[0].invite_id.clone();
    ps[0].dob(GroupIntent::DeclineJoin { invite_id }).unwrap();
    a_while(&mut ps, &[0, 1, 2, phone]);
    assert!(!has(&ps[0], &conv, &id));
    assert!(ps[0].detail(&conv).join_requests.is_empty());
    one_group(&mut ps, &conv, &[0, 1, 2], "without the phone");
}

#[test]
fn one_member_with_an_older_app_keeps_the_group_as_it_is_until_they_update() {
    let (net, mut ps) = world("old");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let old = OldApp::on(&ps[2]);
    let phone = link(&mut ps, &net, 1, "bob-phone-old");
    let id = ps[phone].device_hex();
    let before = head(&ps[1], &conv);
    let refused = a_while(&mut ps, &[0, 1, 2, phone]);
    assert!(refused.is_empty(), "{refused:?}");
    assert_eq!(head(&ps[1], &conv), before, "no Commit was made");
    for i in [0, 1, 2] {
        assert!(!has(&ps[i], &conv, &id));
    }
    let v = ps[1].detail(&conv).own_device.unwrap();
    assert_eq!(v.state, OwnDeviceState::Apps);
    assert_eq!(v.waiting_for.len(), 1, "only Carol: {v:?}");
    assert!(v.waiting_for[0].display.is_some() && !v.waiting_for[0].you);
    one_group(&mut ps, &conv, &[0, 1, 2], "with an older app");
    drop(old);
    tick_all(&mut ps, 7 * HOUR);
    a_while(&mut ps, &[0, 1, 2, phone]);
    all_in(&mut ps, &conv, &[0, 1, 2, phone], "updated");
}

#[test]
fn a_device_taken_out_is_not_added_and_does_not_stay() {
    let (net, mut ps) = world("gone");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    // taken out before the group could take it
    let lost = link(&mut ps, &net, 1, "bob-lost");
    let id = ps[lost].device_hex();
    revoke(&mut ps, 1, lost);
    a_while(&mut ps, &[0, 1, 2]);
    for i in [0, 1, 2] {
        assert!(!has(&ps[i], &conv, &id), "never added");
        assert_eq!(why(&ps[i], &conv), None);
    }
    // taken out after it joined: every member's device drops it, and the group goes on
    let phone = link(&mut ps, &net, 1, "bob-phone-gone");
    let id = ps[phone].device_hex();
    a_while(&mut ps, &[0, 1, 2, phone]);
    all_in(&mut ps, &conv, &[0, 1, 2, phone], "in");
    revoke(&mut ps, 1, phone);
    let mut kept = vec![];
    for _ in 0..4 {
        talk_it_out_keeping(&mut ps, &[0, 1, 2], &mut kept);
        tick_all(&mut ps, 11 * MINUTE);
    }
    for i in [0, 1, 2] {
        assert!(!has(&ps[i], &conv, &id), "device {i} dropped it");
    }
    all_in(&mut ps, &conv, &[0, 1, 2], "without it");
}

#[test]
fn a_device_taken_out_while_the_group_was_asked_is_not_added() {
    let (net, mut ps) = world("race");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let old = OldApp::on(&ps[2]);
    let phone = link(&mut ps, &net, 1, "bob-phone-race");
    let id = ps[phone].device_hex();
    a_while(&mut ps, &[0, 1, 2, phone]);
    revoke(&mut ps, 1, phone);
    drop(old);
    tick_all(&mut ps, 7 * HOUR);
    a_while(&mut ps, &[0, 1, 2]);
    for i in [0, 1, 2] {
        assert!(!has(&ps[i], &conv, &id));
    }
    one_group(&mut ps, &conv, &[0, 1, 2], "it never came");
}

#[test]
fn a_change_made_at_the_same_time_does_not_keep_the_device_out() {
    let (net, mut ps) = world("same-time");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let phone = link(&mut ps, &net, 1, "bob-phone-same");
    let online = [0, 1, 2, phone];
    // Alice renames the group whenever Bob's device is about to do something
    for n in 0..6 {
        ps[1].settle_commits();
        let _ = ps[0].dob(rename(&conv, &format!("Name {n}")));
        for i in online {
            let _ = ps[i].flush_lane();
        }
        let frames: Vec<_> = online.iter().flat_map(|i| pack(&mut ps, *i)).collect();
        for (to, w) in frames {
            let _ = ps[to].open(&w);
        }
        settle_every(&mut ps);
        for i in online {
            ps[i].pump_lane();
        }
        tick_all(&mut ps, MINUTE);
    }
    a_while(&mut ps, &online);
    all_in(&mut ps, &conv, &online, "same time");
}

/// Everything until Bob's device has made the Commit that adds `device`; its frames, not delivered.
fn add_under_way(ps: &mut [P], conv: &[u8], device: usize) -> Vec<(usize, Vec<u8>)> {
    add_under_way_by(ps, conv, 1, device)
}

fn add_under_way_by(ps: &mut [P], conv: &[u8], by: usize, device: usize) -> Vec<(usize, Vec<u8>)> {
    let (id, online) = (ps[device].device_hex(), [0, 1, 2, device]);
    for _ in 0..40 {
        for from in online {
            let _ = ps[from].settle_commits();
            ps[from].renew_routes();
            ps[from].flush_lane();
            let frames = pack(ps, from);
            if from == by && has(&ps[by], conv, &id) {
                return frames;
            }
            for (to, w) in frames {
                ps[to].open(&w).unwrap();
            }
        }
        settle_every(ps);
        for i in online {
            ps[i].pump_lane();
        }
        tick_all(ps, MINUTE);
    }
    panic!("never added");
}

#[test]
fn members_who_already_know_the_next_state_of_the_account_still_follow() {
    let (net, mut ps) = world("next-state");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let phone = link(&mut ps, &net, 1, "bob-phone-next");
    let frames = add_under_way(&mut ps, &conv, phone);
    let pad = link(&mut ps, &net, 1, "bob-pad-next");
    for (to, w) in frames {
        ps[to].open(&w).unwrap();
    }
    a_while(&mut ps, &[0, 1, 2, phone, pad]);
    all_in(&mut ps, &conv, &[0, 1, 2, phone, pad], "two at once");
}

#[test]
fn a_device_taken_out_while_its_add_travels_leaves_again_and_the_group_stays_one() {
    let (net, mut ps) = world("travels");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let phone = link(&mut ps, &net, 1, "bob-phone-travels");
    let id = ps[phone].device_hex();
    let frames = add_under_way(&mut ps, &conv, phone);
    revoke(&mut ps, 1, phone);
    for (to, w) in frames.into_iter().filter(|(to, _)| *to != phone) {
        ps[to].open(&w).unwrap();
    }
    let mut kept = vec![];
    for _ in 0..4 {
        talk_it_out_keeping(&mut ps, &[0, 1, 2], &mut kept);
        tick_all(&mut ps, 11 * MINUTE);
    }
    for i in [0, 1, 2] {
        assert!(!has(&ps[i], &conv, &id), "device {i} dropped it");
    }
    all_in(&mut ps, &conv, &[0, 1, 2], "it left again");
}

#[test]
fn a_device_that_has_not_heard_of_its_new_sibling_waits_for_that_news() {
    let (net, mut ps) = world("sibling");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let phone = link(&mut ps, &net, 1, "bob-phone-sibling");
    a_while(&mut ps, &[0, 1, 2, phone]);
    all_in(&mut ps, &conv, &[0, 1, 2, phone], "the phone");
    // the phone hears nothing from its own account while Bob links a tablet and the group takes it in
    let away = ps.pop().unwrap();
    let pad = link(&mut ps, &net, 1, "bob-pad-sibling");
    ps.push(away);
    let phone = ps.len() - 1;
    let id = ps[pad].device_hex();
    let mut kept = vec![];
    for _ in 0..40 {
        for from in 0..phone {
            let _ = ps[from].settle_commits();
            ps[from].renew_routes();
            ps[from].flush_lane();
            for (to, w) in pack(&mut ps, from) {
                if to == phone {
                    kept.push(w);
                } else {
                    let _ = ps[to].open(&w);
                }
            }
        }
        settle_every(&mut ps[..phone]);
        for p in &mut ps[..phone] {
            p.pump_lane();
            let _ = p.pending_retry();
        }
        // the phone's app answers for it: without its yes nothing is added
        for w in kept.drain(..) {
            let _ = ps[phone].open(&w);
        }
        for (to, w) in pack(&mut ps, phone) {
            let _ = ps[to].open(&w);
        }
        tick_all(&mut ps, 2 * MINUTE);
        if has(&ps[0], &conv, &id) {
            break;
        }
    }
    assert!(has(&ps[0], &conv, &id), "the group took the tablet");
    assert!(!has(&ps[phone], &conv, &id), "not on trust");
    a_while(&mut ps, &[0, 1, 2, pad, phone]);
    all_in(&mut ps, &conv, &[0, 1, 2, pad, phone], "after the news");
}

/// Carol's account crossed a recovery. Alice and Bob hold no proof of her account they could show, only what they
/// checked themselves, and know her next state before the Commit that names the one before it arrives.
#[test]
fn members_follow_a_recovered_person_whose_account_moved_on() {
    let mut ps = with_a_recovered_person("moved-on");
    connect(&mut ps, 1, 2);
    let net = ps[0].rt.net.clone();
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let phone = link(&mut ps, &net, 2, "carol-phone-moved");
    let frames = add_under_way_by(&mut ps, &conv, 2, phone);
    let id = ps[phone].device_hex();
    let pad = link(&mut ps, &net, 2, "carol-pad-moved");
    for (to, w) in frames {
        ps[to].open(&w).unwrap();
    }
    for i in [0, 1] {
        assert!(has(&ps[i], &conv, &id), "device {i} followed at once");
    }
    a_while(&mut ps, &[0, 1, 2, phone, pad]);
    all_in(&mut ps, &conv, &[0, 1, 2, phone, pad], "recovered");
}

fn block(ps: &mut [P], who: usize, whom: usize) {
    let (ctx, rel) = (ps[who].ctx.clone(), ps[who].rels[&whom].clone());
    let person_id = (ps[who].rt)
        .query::<Vec<ConversationSummary>>(Query::GetConversationList { ctx: ctx.clone() })
        .into_iter()
        .find(|c| c.id == rel)
        .unwrap()
        .person_id;
    let confirmation = common::confirmation(&mut ps[who].rt, &ctx, "BlockPerson", &person_id);
    let body = IntentBody::BlockPerson {
        person_id,
        scope: BlockScope::Local,
        confirmation,
    };
    ps[who].rt.dispatch(&ctx, "block", body);
    assert_eq!(
        ps[who].rt.outcome(&ctx, "block"),
        Some(OutcomeClass::Committed)
    );
}

#[test]
fn a_member_who_blocks_somebody_still_follows_the_changes_they_make() {
    let (net, mut ps) = world("blocked");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let phone = link(&mut ps, &net, 1, "bob-phone-blocked");
    let id = ps[phone].device_hex();
    // Alice's app said yes; then she blocks Bob, and his Commit arrives
    let frames = add_under_way(&mut ps, &conv, phone);
    block(&mut ps, 0, 1);
    for (to, w) in frames {
        ps[to].open(&w).unwrap();
    }
    for i in [0, 2] {
        assert!(has(&ps[i], &conv, &id), "device {i} followed");
    }
    // and somebody who blocks an admin still sees what the admin changes
    block(&mut ps, 2, 0);
    ps[0].dob(rename(&conv, "Still one group")).unwrap();
    a_while(&mut ps, &[0, 1, 2, phone]);
    assert_eq!(ps[2].detail(&conv).summary.name, "Still one group");
    let want = head(&ps[0], &conv);
    for i in [1, 2, phone] {
        assert_eq!(head(&ps[i], &conv), want, "device {i}");
    }
    // the contact itself stays blocked
    let rel = ps[0].rels[&1].clone();
    let ctx = ps[0].ctx.clone();
    let list: Vec<ConversationSummary> = (ps[0].rt).query(Query::GetConversationList { ctx });
    assert!(list.iter().any(|c| c.id == rel && c.blocked));
}

/// The device that lets a member's new device in is often the member's other device, which may not create topics or
/// speak for the group: somebody who may tells it (ADR-0412 rule 6, ADR-0415).
#[test]
fn a_members_new_device_learns_the_topics_and_the_community() {
    let (net, mut ps) = world("told");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    ps[0]
        .dob(GroupIntent::CreateTopic {
            conversation_id: conv.clone(),
            title: "Trip".into(),
        })
        .unwrap();
    ps[0]
        .dob(GroupIntent::CommunityCreate {
            name: "Neighbours".into(),
        })
        .unwrap();
    let communities = |p: &P| match p.view(GroupQuery::Communities) {
        GroupView::Communities(c) => c,
        _ => unreachable!(),
    };
    let space_id = communities(&ps[0])[0].id.clone();
    ps[0]
        .dob(GroupIntent::CommunityAdd {
            space_id,
            conversation_id: conv.clone(),
            announcements: false,
        })
        .unwrap();
    talk_it_out(&mut ps, &[0, 1, 2]);
    ps[1]
        .dob(GroupIntent::CommunityJoin {
            conversation_id: conv.clone(),
        })
        .unwrap();
    talk_it_out(&mut ps, &[0, 1, 2]);
    assert_eq!(communities(&ps[1]).len(), 1);

    let phone = link(&mut ps, &net, 1, "bob-phone-told");
    let refused = a_while(&mut ps, &[0, 1, 2, phone]);
    assert!(refused.is_empty(), "{refused:?}");
    let GroupView::Topics(topics) = ps[phone].view(GroupQuery::Topics {
        conversation_id: conv.clone(),
    }) else {
        unreachable!()
    };
    let titles: Vec<_> = topics.iter().map(|t| t.title.as_str()).collect();
    assert_eq!(titles, ["Trip"]);
    let part = ps[phone].detail(&conv).community.expect("part of one");
    assert_eq!((part.name.as_str(), part.member), ("Neighbours", true));
    assert_eq!(communities(&ps[phone]).len(), 1);
}

/// Out of a community and out of its group in one go (ADR-0441): both wait in the outbox together, and the news that they
/// are out of the community still reaches them ahead of the Commit that takes them out of the only group shared with them.
#[test]
fn someone_removed_from_a_community_and_its_group_at_once_learns_both() {
    let (_net, mut ps) = world("out-of-both");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let communities = |p: &P| match p.view(GroupQuery::Communities) {
        GroupView::Communities(c) => c,
        _ => unreachable!(),
    };
    ps[0]
        .dob(GroupIntent::CommunityCreate {
            name: "School".into(),
        })
        .unwrap();
    let space_id = communities(&ps[0])[0].id.clone();
    ps[0]
        .dob(GroupIntent::CommunityAdd {
            space_id: space_id.clone(),
            conversation_id: conv.clone(),
            announcements: false,
        })
        .unwrap();
    talk_it_out(&mut ps, &[0, 1, 2]);
    ps[1]
        .dob(GroupIntent::CommunityJoin {
            conversation_id: conv.clone(),
        })
        .unwrap();
    talk_it_out(&mut ps, &[0, 1, 2]);
    assert_eq!(communities(&ps[1]).len(), 1);
    let other = |c: &[om_core::groups::flow::CommunityView]| {
        c[0].people.iter().find(|p| !p.me).cloned().unwrap()
    };
    let account = other(&communities(&ps[0])).account;
    // the account the community lists is the one the group's member list names
    assert!(
        ps[0]
            .detail(&conv)
            .people
            .iter()
            .any(|p| p.account == account)
    );

    ps[0]
        .dob(GroupIntent::CommunityRemoveMember {
            space_id,
            account: account.clone(),
        })
        .unwrap();
    ps[0]
        .dob(GroupIntent::Remove {
            conversation_id: conv.clone(),
            account: om_codec::cbor::unhex(&account),
        })
        .unwrap();
    a_while(&mut ps, &[0, 1, 2]);
    assert!(communities(&ps[1]).is_empty(), "told they are out");
    for i in [0, 2] {
        assert!(
            !ps[i]
                .detail(&conv)
                .people
                .iter()
                .any(|p| p.account == account),
            "device {i}"
        );
    }
    assert!(other(&communities(&ps[0])).removed);
}
