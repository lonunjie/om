// SPDX-License-Identifier: MPL-2.0
//! Group links (ADR-0373): real Cores over the loopback network, the requests through its introduction service.

use super::member_invite::{ALL, HOUR, four, members};
use super::*;

const DAY: u64 = 24 * HOUR;

/// Alice, Bob and Dan in a group, Carol outside, each at a Home of their own.
fn links(dan_admin: bool) -> (Vec<P>, Vec<u8>, Vec<String>) {
    let (mut ps, conv, a) = four(dan_admin);
    for (i, p) in ps.iter_mut().enumerate() {
        p.rt.homes = vec![i as u8 + 10];
        p.restart(); // offers of the old one are gone
        p.rt.supply_routes(8);
    }
    (ps, conv, a)
}

fn now_s(p: &P) -> u64 {
    p.rt.clock.get() / 1000
}

/// Everybody online talks, collects and asks, a minute at a time.
fn run(ps: &mut [P], online: &[usize], minutes: usize) {
    run_keeping(ps, online, minutes);
}

/// [`run`]; what was sent to whoever is offline is returned, as their Home keeps it for them.
fn run_keeping(ps: &mut [P], online: &[usize], minutes: usize) -> Vec<(usize, Vec<u8>)> {
    let mut kept = vec![];
    for _ in 0..minutes {
        for i in online {
            let ctx = ps[*i].ctx.clone();
            ps[*i].rt.supply_routes(4);
            ps[*i].rt.pump(&ctx);
            ps[*i].rt.pump(&ctx);
        }
        let refused = talk_it_out_keeping(ps, online, &mut kept);
        assert!(refused.is_empty(), "{refused:?}");
        tick_all(ps, 61_000);
    }
    kept
}

fn make(ps: &mut [P], i: usize, conv: &[u8], max_uses: Option<u64>) -> String {
    let expires = now_s(&ps[i]) + 30 * DAY / 1000;
    ps[i]
        .dob(GroupIntent::LinkCreate {
            conversation_id: conv.to_vec(),
            name: "Book club, Tuesdays".into(),
            expires,
            max_uses,
        })
        .unwrap();
    run(ps, &[0, 1, 3], 2);
    text(&ps[i], conv)
}

fn text(p: &P, conv: &[u8]) -> String {
    let l = &p.detail(conv).links[0];
    let text = l.text.clone();
    text.unwrap_or_else(|| panic!("{l:?} {}", state(p)["groupLinks"]))
}

fn ask(p: &mut P, text: &str) -> Result<String, GroupError> {
    let rep = p.dob(GroupIntent::LinkJoin { text: text.into() })?;
    Ok(rep
        .events
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::LinkAsked { invite_id } => Some(invite_id),
            _ => None,
        })
        .unwrap())
}

fn preview(p: &P, text: &str) -> LinkPreview {
    match p.view(GroupQuery::LinkPreview { text: text.into() }) {
        GroupView::LinkPreview(l) => l,
        _ => unreachable!(),
    }
}

fn rule(ps: &mut [P], conv: &[u8], r: u64) {
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.to_vec(),
            setting: Setting::JoinRule(r),
            confirmed: true,
        })
        .unwrap();
    run(ps, &[0, 1, 3], 1);
}

fn asked(p: &P) -> Vec<GroupInviteRec> {
    match p.view(GroupQuery::Invites) {
        GroupView::Invites(v) => v.into_iter().filter(|i| i.link.is_some()).collect(),
        _ => unreachable!(),
    }
}

fn state(p: &P) -> serde_json::Value {
    p.rt.core.debug_app_state(&p.ctx).unwrap()
}

/// Nothing of a request is left on this device: no request, no route, no pin of `account`.
/// ADR-0453: the mailboxes `p`'s host would keep (true) or end (false) the guest places of.
fn places(p: &P, keep: bool) -> Vec<Vec<u8>> {
    let all = p.rt.core.group_guest_places(&p.ctx).unwrap();
    all.into_iter()
        .filter(|x| x.keep == keep)
        .map(|x| x.capability)
        .collect()
}

fn nothing_left(p: &P, account: &str) {
    let s = state(p);
    let c = &s["groupCarriage"];
    // The routes of an ordinary invitation stay with it; each of the others belongs to nobody.
    let of_others: Vec<String> = (s["groupInvites"].as_object().unwrap())
        .iter()
        .filter(|(_, i)| i["peerAccount"] != account)
        .map(|(id, _)| format!("invite:{id}"))
        .collect();
    for map in [&c["peers"], &c["roomHeads"]] {
        for k in map.as_object().unwrap().keys() {
            assert!(!k.ends_with(account), "{k}");
            assert!(!k.starts_with("invite:") || of_others.contains(k), "{k}");
        }
    }
    assert!(s["groupLinkIn"].as_array().is_none_or(Vec::is_empty));
}

#[test]
fn whoever_opens_a_link_joins_after_an_admins_yes_and_is_nobodys_contact() {
    let (mut ps, conv, a) = links(false);
    let link = make(&mut ps, 0, &conv, None);
    assert_eq!(
        ps[0].detail(&conv).protection.join_rule,
        2,
        "strangers may come: an admin says yes"
    );
    let contacts = convs(&ps[0]).len();
    let p = preview(&ps[2], &link);
    assert_eq!(
        (p.name.as_str(), p.state),
        ("Book club, Tuesdays", LinkState::Open)
    );
    // every member sees that there is a link; only an answering admin has the text
    let seen = &ps[1].detail(&conv).links[0];
    assert_eq!(
        (seen.text.as_ref(), seen.can_end, seen.can_help),
        (None, false, false)
    );
    let members_before = places(&ps[0], true).len();
    let id = ask(&mut ps[2], &link).unwrap();
    assert_eq!(ask(&mut ps[2], &link).unwrap_err().0, "already_asked");
    assert_eq!(preview(&ps[2], &link).invite_id, Some(id.clone()));
    run(&mut ps, &ALL, 3);
    let r = ps[0].detail(&conv).join_requests;
    assert_eq!(r.len(), 1);
    assert_eq!(r[0].account, a[2]);
    assert_eq!(r[0].claimed_name.as_deref(), Some("Carol"));
    assert!(r[0].link.is_some() && r[0].invited_by.is_none());
    assert_eq!(asked(&ps[2])[0].state, InviteState::Accepted);
    ps[0]
        .dob(GroupIntent::ApproveJoin { invite_id: id })
        .unwrap();
    run(&mut ps, &ALL, 2);
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
        assert_eq!(ps[i].detail(&conv).links[0].uses, 1);
    }
    assert!(asked(&ps[2]).is_empty());
    assert_eq!(places(&ps[0], true).len(), members_before + 1);
    assert!(places(&ps[0], false).is_empty());
    assert_eq!(preview(&ps[2], &link).state, LinkState::AlreadyMember);
    assert_eq!(ask(&mut ps[2], &link).unwrap_err().0, "already_member");
    assert_eq!(convs(&ps[0]).len(), contacts, "no contact came of it");
    let intros: Vec<IntroductionRequest> = ps[0].rt.query(Query::GetIntroductions {
        ctx: ps[0].ctx.clone(),
    });
    assert!(intros.is_empty());
    one_group(&mut ps, &conv, &ALL, "through a link");
    starts_a_call(&mut ps, 2, &conv, &ALL);
    for i in ALL {
        ps[i].restart();
    }
    one_group(&mut ps, &conv, &ALL, "after a restart");
}

#[test]
fn an_open_group_lets_people_in_at_once_but_not_someone_who_was_taken_out() {
    let (mut ps, conv, a) = links(false);
    let link = make(&mut ps, 0, &conv, None);
    rule(&mut ps, &conv, 3);
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    assert_eq!(members(&ps[2], &conv), 4);
    ps[0].dob(person_out(&conv, &a[2])).unwrap();
    run(&mut ps, &ALL, 2);
    assert_eq!(members(&ps[0], &conv), 3);
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    assert_eq!(members(&ps[0], &conv), 3, "an admin decides about her");
    let r = ps[0].detail(&conv).join_requests;
    assert_eq!(r.len(), 1);
    let yes = GroupIntent::ApproveJoin {
        invite_id: r[0].invite_id.clone(),
    };
    ps[0].dob(yes).unwrap();
    run(&mut ps, &ALL, 2);
    assert_eq!(members(&ps[2], &conv), 4);
}

#[test]
fn a_blocked_person_and_one_the_admin_refused_get_nowhere_and_leave_nothing() {
    let (mut ps, conv, a) = links(false);
    let link = make(&mut ps, 0, &conv, None);
    let block = |banned| GroupIntent::RoomSetting {
        conversation_id: conv.clone(),
        setting: Setting::Ban {
            account: a[2].clone(),
            banned,
            until: None,
        },
        confirmed: false,
    };
    ps[0].dob(block(true)).unwrap();
    run(&mut ps, &[0, 1, 3], 1);
    let id = ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    assert!(ps[0].detail(&conv).join_requests.is_empty());
    nothing_left(&ps[0], &a[2]);
    assert_eq!(
        asked(&ps[2])[0].state,
        InviteState::Accepted,
        "she is not told"
    );
    // lifted, her device's next request arrives; then the admin says no, and that stays
    ps[0].dob(block(false)).unwrap();
    tick_all(&mut ps, HOUR);
    run(&mut ps, &ALL, 3);
    assert_eq!(ps[0].detail(&conv).join_requests.len(), 1);
    let members = places(&ps[0], true);
    assert!(places(&ps[0], false).is_empty());
    ps[0]
        .dob(GroupIntent::DeclineJoin {
            invite_id: id.clone(),
        })
        .unwrap();
    let turned_down = places(&ps[0], false);
    assert_eq!(turned_down.len(), 1);
    assert!(!members.contains(&turned_down[0]));
    for _ in 0..2 {
        tick_all(&mut ps, DAY);
        run(&mut ps, &ALL, 2);
    }
    assert!(ps[0].detail(&conv).join_requests.is_empty());
    ps[2]
        .dob(GroupIntent::LinkCancel { invite_id: id })
        .unwrap();
    assert!(asked(&ps[2]).is_empty());
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    assert!(
        ps[0].detail(&conv).join_requests.is_empty(),
        "nor by asking anew"
    );
}

#[test]
fn an_ended_link_is_over_for_whoever_waits_and_whoever_opens_it() {
    let (mut ps, conv, a) = links(true);
    let link = make(&mut ps, 0, &conv, None);
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    assert_eq!(ps[0].detail(&conv).join_requests.len(), 1);
    let l = ps[3].detail(&conv).links[0].clone();
    assert!(l.can_end && l.can_help && !l.mine);
    // Dan, an admin who did not make it and never answered it, ends it
    ps[3]
        .dob(GroupIntent::LinkEnd {
            conversation_id: conv.clone(),
            join_ref: l.join_ref.clone(),
        })
        .unwrap();
    run(&mut ps, &ALL, 2);
    for i in [0, 1, 3] {
        assert!(ps[i].detail(&conv).links.is_empty(), "member {i}");
    }
    assert!(ps[0].detail(&conv).join_requests.is_empty());
    nothing_left(&ps[0], &a[2]);
    // the next time her device asks, it learns that the link is over
    tick_all(&mut ps, HOUR);
    run(&mut ps, &ALL, 2);
    let r = asked(&ps[2]);
    assert_eq!(r[0].state, InviteState::Expired);
    assert!(r[0].link.as_ref().unwrap().ended);
    let again = GroupIntent::LinkEnd {
        conversation_id: conv.clone(),
        join_ref: l.join_ref,
    };
    assert_eq!(ps[0].dob(again).unwrap_err().0, "link_unknown");
}

#[test]
fn the_uses_and_the_end_of_a_link_hold_and_it_leaves_the_group() {
    let (mut ps, conv, _) = links(false);
    let net_link = make(&mut ps, 0, &conv, Some(1));
    rule(&mut ps, &conv, 3);
    ask(&mut ps[2], &net_link).unwrap();
    run(&mut ps, &ALL, 5);
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
        assert!(ps[i].detail(&conv).links.is_empty(), "spent: member {i}");
    }
    let soon = now_s(&ps[0]) + 3600;
    let made = |expires| GroupIntent::LinkCreate {
        conversation_id: conv.clone(),
        name: "Again".into(),
        expires,
        max_uses: None,
    };
    let far = made(soon + 400 * DAY / 1000);
    assert_eq!(ps[0].dob(far).unwrap_err().0, "bad_time");
    ps[0].dob(made(soon)).unwrap();
    run(&mut ps, &ALL, 1);
    assert_eq!(ps[1].detail(&conv).links.len(), 1);
    tick_all(&mut ps, HOUR);
    run(&mut ps, &ALL, 4);
    assert!(ps[1].detail(&conv).links.is_empty(), "over");
}

/// Dan helps to answer Alice's link.
fn dan_helps(ps: &mut [P], conv: &[u8]) -> String {
    let join_ref = ps[3].detail(conv).links[0].join_ref.clone();
    ps[3]
        .dob(GroupIntent::LinkHelp {
            conversation_id: conv.to_vec(),
            join_ref,
        })
        .unwrap();
    run(ps, &[0, 1, 3], 3);
    let (x, y) = (text(&ps[0], conv), text(&ps[3], conv));
    assert_eq!(x, y, "both share the same link");
    x
}

#[test]
fn an_admin_who_helps_answers_while_the_maker_is_away() {
    let (mut ps, conv, _) = links(true);
    let first = make(&mut ps, 0, &conv, None);
    let link = dan_helps(&mut ps, &conv);
    assert_ne!(first, link, "it names both services now");
    ask(&mut ps[2], &link).unwrap();
    // Alice is offline; her Home still answers. An hour later Dan's is asked.
    run(&mut ps, &[1, 2, 3], 2);
    assert!(ps[3].detail(&conv).join_requests.is_empty());
    tick_all(&mut ps, HOUR);
    run(&mut ps, &[1, 2, 3], 3);
    let r = ps[3].detail(&conv).join_requests;
    assert_eq!(r.len(), 1);
    let yes = GroupIntent::ApproveJoin {
        invite_id: r[0].invite_id.clone(),
    };
    ps[3].dob(yes).unwrap();
    let kept = run_keeping(&mut ps, &[1, 2, 3], 2);
    assert_eq!(members(&ps[2], &conv), 4);
    deliver(&mut ps, &kept, 0);
    run(&mut ps, &ALL, 3);
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
        assert!(ps[i].detail(&conv).join_requests.is_empty(), "member {i}");
    }
    one_group(&mut ps, &conv, &ALL, "let in by the helper");
}

#[test]
fn when_an_admin_who_knew_the_key_goes_the_link_ends_and_they_hear_nothing_more() {
    let (mut ps, conv, a) = links(true);
    make(&mut ps, 0, &conv, None);
    let link = dan_helps(&mut ps, &conv);
    ps[0].dob(person_out(&conv, &a[3])).unwrap();
    run(&mut ps, &[0, 1, 3], 3);
    for i in [0, 1] {
        assert!(ps[i].detail(&conv).links.is_empty(), "member {i}");
    }
    let dan = state(&ps[3]);
    assert!(
        dan["groupLinks"].as_object().is_none_or(|l| l.is_empty()),
        "Dan's own device forgets it too"
    );
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 2);
    assert!(asked(&ps[2])[0].link.as_ref().unwrap().ended);
    let deposits = state(&ps[2])["groupInvites"].clone();
    let asks = deposits.as_object().unwrap().values().next().unwrap()["link"]["asks"].clone();
    assert_eq!(asks, 0, "her request went to nobody");
}

#[test]
fn the_maker_loses_the_link_with_the_right_to_make_it() {
    let (mut ps, conv, a) = links(true);
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::MembersMayInvite(false),
            confirmed: false,
        })
        .unwrap();
    run(&mut ps, &[0, 1, 3], 1);
    make(&mut ps, 3, &conv, None);
    assert_eq!(ps[1].detail(&conv).links[0].issuer, a[3]);
    ps[0].dob(admin(&conv, &a[3], false)).unwrap();
    run(&mut ps, &[0, 1, 3], 2);
    for i in [0, 1, 3] {
        assert!(ps[i].detail(&conv).links.is_empty(), "member {i}");
    }
}

#[test]
fn who_may_make_a_link_and_what_is_no_link() {
    let (mut ps, conv, _) = links(false);
    let made = GroupIntent::LinkCreate {
        conversation_id: conv.clone(),
        name: "x".into(),
        expires: now_s(&ps[1]) + 3600,
        max_uses: None,
    };
    assert_eq!(ps[1].dob(made).unwrap_err().0, "not_authorized");
    assert!(!ps[1].detail(&conv).can_make_link && ps[0].detail(&conv).can_make_link);
    let raw = GroupIntent::RoomSetting {
        conversation_id: conv.clone(),
        setting: Setting::LinkRevoke {
            join_ref: "00".repeat(16),
        },
        confirmed: true,
    };
    assert_eq!(ps[0].dob(raw).unwrap_err().0, "bad_setting");
    let link = make(&mut ps, 0, &conv, None);
    for bad in ["", "om:group/", "om:invite/AAAA", &link[..link.len() - 4]] {
        assert_eq!(ask(&mut ps[2], bad).unwrap_err().0, "bad_link", "{bad}");
    }
    tick_all(&mut ps, 31 * DAY);
    assert_eq!(preview(&ps[2], &link).state, LinkState::Expired);
    assert_eq!(ask(&mut ps[2], &link).unwrap_err().0, "link_expired");
}

#[test]
fn the_makers_home_out_of_reach_is_tried_again_and_a_request_ends_after_fourteen_days() {
    let (mut ps, conv, _) = links(false);
    let link = make(&mut ps, 0, &conv, None);
    let net = ps[0].rt.net.clone();
    let home = om_core::runtime::loopback_home_uri(10);
    net.block_home(&home);
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &[1, 2, 3], 4);
    assert_eq!(
        asked(&ps[2])[0].state,
        InviteState::Accepted,
        "not taken for an ended link"
    );
    net.unblock_home(&home);
    tick_all(&mut ps, HOUR);
    run(&mut ps, &[1, 2, 3], 2);
    assert_eq!(asked(&ps[2])[0].link.as_ref().unwrap().asks, 1);
    for _ in 0..15 {
        tick_all(&mut ps, DAY);
        run(&mut ps, &[1, 2, 3], 1);
    }
    let r = &asked(&ps[2])[0];
    assert_eq!(r.state, InviteState::Expired);
    assert!(!r.link.as_ref().unwrap().ended, "nobody answered");
}

/// Carol's app does not follow the rules: it changes what it keeps.
fn tamper(p: &mut P, change: impl FnOnce(&mut om_core::state::AppState)) {
    let step = p.rt.core.debug_change_app_state(&p.ctx, change).unwrap();
    assert!(p.rt.settle(&step));
}

/// Carol's app takes her request up again as if it had never been answered, with a yes of `given_at`.
fn asks_again_with(p: &mut P, given_at: u64) {
    // The KeyPackage and the yes are made first.
    let next_ms = p.rt.clock.get() + 30_000;
    tamper(p, |s| {
        let mut all = s.group_invites.values_mut();
        let i = all.find(|i| i.link.is_some()).expect("a request");
        i.state = InviteState::Accepted;
        i.conversation_id = String::new();
        i.given_at = Some(given_at);
        let l = i.link.as_mut().unwrap();
        (l.released_ms, l.next_ms, l.asks, l.turn) = (0, next_ms, 0, 0);
    });
}

#[test]
fn an_admins_yes_counts_once_even_if_the_same_request_comes_again() {
    let (mut ps, conv, a) = links(false);
    let link = make(&mut ps, 0, &conv, None);
    let id = ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    let yes = GroupIntent::ApproveJoin {
        invite_id: id.clone(),
    };
    ps[0].dob(yes).unwrap();
    run(&mut ps, &ALL, 2);
    assert_eq!(members(&ps[0], &conv), 4);
    ps[0].dob(person_out(&conv, &a[2])).unwrap();
    run(&mut ps, &ALL, 2);
    let now = now_s(&ps[2]);
    asks_again_with(&mut ps[2], now);
    run(&mut ps, &ALL, 4);
    assert_eq!(members(&ps[0], &conv), 3, "she needs a new yes");
    let r = ps[0].detail(&conv).join_requests;
    assert_eq!((r.len(), &r[0].invite_id), (1, &id));
}

#[test]
fn a_no_lasts_however_old_the_request_says_it_is() {
    let (mut ps, conv, _) = links(false);
    let link = make(&mut ps, 0, &conv, None);
    let home = om_core::runtime::loopback_home_uri(10);
    let net = ps[0].rt.net.clone();
    net.block_home(&home); // nothing leaves before the change
    let id = ask(&mut ps[2], &link).unwrap();
    let old = now_s(&ps[2]) - (13 * DAY + 20 * HOUR) / 1000;
    asks_again_with(&mut ps[2], old);
    run(&mut ps, &[2], 1);
    net.unblock_home(&home);
    tick_all(&mut ps, HOUR);
    run(&mut ps, &ALL, 4);
    assert_eq!(state(&ps[0])["groupInvites"][&id]["givenAt"], old);
    ps[0]
        .dob(GroupIntent::DeclineJoin { invite_id: id })
        .unwrap();
    tick_all(&mut ps, 2 * DAY);
    run(&mut ps, &ALL, 2);
    let now = now_s(&ps[2]);
    asks_again_with(&mut ps[2], now);
    run(&mut ps, &ALL, 3);
    assert!(ps[0].detail(&conv).join_requests.is_empty());
}

#[test]
fn an_admin_who_helps_answers_while_the_makers_home_is_out_of_reach() {
    let (mut ps, conv, _) = links(true);
    make(&mut ps, 0, &conv, None);
    let link = dan_helps(&mut ps, &conv);
    let net = ps[0].rt.net.clone();
    net.block_home(&om_core::runtime::loopback_home_uri(10));
    ask(&mut ps[2], &link).unwrap();
    for _ in 0..3 {
        run(&mut ps, &[1, 2, 3], 5);
        tick_all(&mut ps, HOUR);
    }
    assert_eq!(ps[3].detail(&conv).join_requests.len(), 1);
}

#[test]
fn a_request_withdrawn_before_it_left_is_never_sent() {
    let (mut ps, conv, _) = links(false);
    let link = make(&mut ps, 0, &conv, None);
    let home = om_core::runtime::loopback_home_uri(10);
    let net = ps[0].rt.net.clone();
    net.block_home(&home);
    let id = ask(&mut ps[2], &link).unwrap();
    let waits = |p: &P| {
        let s = state(p)["outbox"].to_string();
        s.contains("resolve_group_link")
    };
    assert!(waits(&ps[2]), "{}", state(&ps[2])["outbox"]);
    ps[2]
        .dob(GroupIntent::LinkCancel { invite_id: id })
        .unwrap();
    assert!(!waits(&ps[2]));
    net.unblock_home(&home);
    run(&mut ps, &ALL, 3);
    assert!(ps[0].detail(&conv).join_requests.is_empty());
}

#[test]
fn a_link_is_shown_only_when_it_can_be_opened_and_an_ended_one_is_not_published_late() {
    let (mut ps, conv, _) = links(false);
    let net = ps[0].rt.net.clone();
    let home = om_core::runtime::loopback_home_uri(10);
    net.block_home(&home);
    let made = GroupIntent::LinkCreate {
        conversation_id: conv.clone(),
        name: "x".into(),
        expires: now_s(&ps[0]) + 3600,
        max_uses: None,
    };
    ps[0].dob(made).unwrap();
    let puts = |p: &P| state(p)["outbox"].to_string().contains("put_invite");
    assert!(puts(&ps[0]), "{}", state(&ps[0])["outbox"]);
    let l = ps[0].detail(&conv).links[0].clone();
    assert!(!l.pending && l.text.is_none(), "nobody could open it yet");
    ps[0]
        .dob(GroupIntent::LinkEnd {
            conversation_id: conv.clone(),
            join_ref: l.join_ref,
        })
        .unwrap();
    assert!(!puts(&ps[0]), "{}", state(&ps[0])["outbox"]);
}

#[test]
fn the_link_follows_the_group_to_another_profile() {
    let (mut ps, conv, _) = links(false);
    let first = make(&mut ps, 0, &conv, None);
    ps[0].rt.core.enable_large_rooms();
    ps[0]
        .dob(GroupIntent::RaiseLimit {
            conversation_id: conv.clone(),
        })
        .unwrap();
    run(&mut ps, &[0, 1, 3], 2);
    let link = text(&ps[0], &conv);
    assert_ne!(first, link, "a new text");
    let id = ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    ps[0]
        .dob(GroupIntent::ApproveJoin { invite_id: id })
        .unwrap();
    run(&mut ps, &ALL, 2);
    assert_eq!(members(&ps[2], &conv), 4);
}

#[test]
fn an_admin_who_leaves_keeps_nothing_of_the_people_who_asked() {
    let (mut ps, conv, a) = links(true);
    let link = make(&mut ps, 3, &conv, None);
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    assert_eq!(ps[3].detail(&conv).join_requests.len(), 1);
    ps[0].dob(person_out(&conv, &a[3])).unwrap();
    run(&mut ps, &[0, 1, 3], 2);
    nothing_left(&ps[3], &a[2]);
}

#[test]
fn an_older_request_that_comes_late_does_not_replace_the_newer_one() {
    let (mut ps, conv, _) = links(false);
    let link = make(&mut ps, 0, &conv, None);
    let old = now_s(&ps[2]) - 3600;
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &ALL, 3);
    let kept = ps[0].detail(&conv).join_requests[0].invite_id.clone();
    // The same person, another request, an hour older.
    tamper(&mut ps[2], |s| {
        let mut i = s.group_invites.remove(&kept).expect("her request");
        i.id = "ab".repeat(16);
        s.group_invites.insert(i.id.clone(), i);
    });
    asks_again_with(&mut ps[2], old);
    run(&mut ps, &ALL, 4);
    let r = ps[0].detail(&conv).join_requests;
    assert_eq!((r.len(), &r[0].invite_id), (1, &kept));
    assert_eq!(
        asked(&ps[2])[0].link.as_ref().unwrap().asks,
        1,
        "it was sent"
    );
}

#[test]
fn a_link_ends_when_a_device_that_holds_its_key_is_taken_out() {
    let (mut ps, conv, a) = links(true);
    make(&mut ps, 0, &conv, None);
    let link = dan_helps(&mut ps, &conv);
    // Dan's device was revoked and taken out; Dan is still in the group with another one.
    for p in &mut ps[..2] {
        tamper(p, |s| {
            let all = s.group_devices.get_mut(&hex(&conv)).expect("the group");
            all.retain(|_, r| r.account != a[3]);
        });
    }
    run(&mut ps, &[0, 1], 2);
    assert!(ps[1].detail(&conv).links.is_empty());
    ask(&mut ps[2], &link).unwrap();
    run(&mut ps, &[0, 1, 2], 2);
    assert!(asked(&ps[2])[0].link.as_ref().unwrap().ended);
}
