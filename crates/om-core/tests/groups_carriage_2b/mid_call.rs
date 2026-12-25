// SPDX-License-Identifier: MPL-2.0
//! ADR-0383: a device that comes to the group, or restarts, while a group call runs learns of the call and can join it.
//! Alice (0) made the group; Bob (1) and Carol (2) know her and each other.

use super::own_devices::{a_while, has, link, world};
use super::*;
use om_core::calls::group_call::{CallView, KeyChange};

type Id = [u8; 16];

/// The media keys one device holds: its own, and those it opened by (sender, key id).
#[derive(Default)]
struct Held {
    send: Option<(u64, [u8; 32])>,
    open: BTreeMap<(Id, u64), [u8; 32]>,
}

struct Calls {
    conv: Vec<u8>,
    held: BTreeMap<usize, Held>,
}

impl Calls {
    fn on(ps: &mut [P], conv: &[u8]) -> Self {
        for p in ps.iter_mut() {
            p.rt.core.enable_group_calls();
        }
        Calls {
            conv: conv.to_vec(),
            held: BTreeMap::new(),
        }
    }

    fn view(&self, p: &P) -> Vec<CallView> {
        p.rt.core.group_call_view(&p.ctx, &self.conv)
    }

    fn join(&self, p: &mut P, call_id: Option<Id>) -> Result<GroupReply, GroupError> {
        p.dob(GroupIntent::JoinCall {
            conversation_id: self.conv.clone(),
            call_id,
            media_flags: None,
        })
    }

    fn leave(&self, p: &mut P, call_id: Id) {
        p.dob(GroupIntent::LeaveCall {
            conversation_id: self.conv.clone(),
            call_id,
        })
        .unwrap();
    }

    /// What the app does every second while it is in a call, for a while.
    fn go_on(&mut self, ps: &mut [P], online: &[usize]) {
        for _ in 0..3 {
            for i in online {
                if self.view(&ps[*i]).iter().any(|v| v.joined) {
                    ps[*i].dob(GroupIntent::CallTick).unwrap();
                }
            }
            talk_it_out(ps, online);
        }
        for i in online {
            let held = self.held.entry(*i).or_default();
            for k in ps[*i].rt.core.group_call_keys(&ps[*i].ctx).unwrap() {
                match k.change {
                    KeyChange::Send { kid, base } => held.send = Some((kid, *base)),
                    KeyChange::Receive { sender, kid, base } => {
                        held.open.insert((sender, kid), *base);
                    }
                    KeyChange::Forget { sender } => held.open.retain(|(s, _), _| *s != sender),
                    _ => {}
                }
            }
        }
    }

    /// Exactly `who` are in the call, each knows the others and opens what they send.
    fn all_talk(&self, ps: &[P], who: &[usize], tag: &str) {
        let ids: Vec<Id> = who.iter().map(|i| id(&ps[*i])).collect();
        for (i, me) in who.iter().zip(&ids) {
            let v = self.view(&ps[*i]);
            assert_eq!(v.len(), 1, "{tag}: {i}");
            assert!(v[0].joined, "{tag}: {i}");
            let mut others: Vec<Id> = ids.iter().filter(|d| *d != me).copied().collect();
            others.sort();
            assert_eq!(v[0].others, others, "{tag}: {i}");
            for (j, them) in who.iter().zip(&ids).filter(|(j, _)| *j != i) {
                let (kid, key) = self.held[j].send.unwrap();
                assert_eq!(
                    self.held[i].open.get(&(*them, kid)),
                    Some(&key),
                    "{tag}: {i} opens {j}"
                );
            }
        }
    }
}

fn id(p: &P) -> Id {
    om_codec::cbor::unhex(&p.device_hex()).try_into().unwrap()
}

/// Alice and Bob are in a call of their group.
fn two_in_a_call(ps: &mut [P], conv: &[u8], online: &[usize]) -> (Calls, Id) {
    let mut calls = Calls::on(ps, conv);
    calls.join(&mut ps[0], None).unwrap();
    talk_it_out(ps, online);
    let call = calls.view(&ps[1])[0].call_id;
    calls.join(&mut ps[1], Some(call)).unwrap();
    calls.go_on(ps, online);
    calls.all_talk(ps, &[0, 1], "two");
    (calls, call)
}

fn restart(p: &mut P) {
    p.restart();
    p.rt.core.enable_group_calls();
}

#[test]
fn a_member_who_joins_the_group_during_a_call_can_join_the_call() {
    let (_net, mut ps) = world("mid-member");
    let conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    let (mut calls, call) = two_in_a_call(&mut ps, &conv, &[0, 1]);
    invite_and_add(&mut ps, &conv, 2);
    let all = [0, 1, 2];
    calls.go_on(&mut ps, &all);
    let seen = calls.view(&ps[2]);
    assert_eq!(seen.len(), 1, "the call shows");
    assert_eq!((seen[0].call_id, seen[0].joined), (call, false));
    assert_eq!(seen[0].others.len(), 2);
    assert_eq!(seen[0].starter, None);
    assert!(
        calls.held[&2].open.is_empty(),
        "knowing of a call opens nothing"
    );
    // Nothing of it is in the chat.
    assert!(ps[2].texts(&conv).is_empty());
    calls.join(&mut ps[2], Some(call)).unwrap();
    calls.go_on(&mut ps, &all);
    calls.all_talk(&ps, &all, "three");
}

#[test]
fn a_device_linked_during_a_call_can_join_the_call() {
    let (net, mut ps) = world("mid-link");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let (mut calls, call) = two_in_a_call(&mut ps, &conv, &[0, 1, 2]);
    let phone = link(&mut ps, &net, 1, "bob-phone-mid");
    ps[phone].rt.core.enable_group_calls();
    let all = [0, 1, 2, phone];
    a_while(&mut ps, &all);
    let id = ps[phone].device_hex();
    assert!(has(&ps[0], &conv, &id));
    calls.go_on(&mut ps, &all);
    assert_eq!(calls.view(&ps[phone])[0].call_id, call);
    calls.join(&mut ps[phone], Some(call)).unwrap();
    calls.go_on(&mut ps, &all);
    calls.all_talk(&ps, &[0, 1, phone], "with the phone");
    assert_eq!(calls.view(&ps[2])[0].others.len(), 3, "Carol watches");
}

#[test]
fn an_app_that_restarts_during_a_call_still_shows_it() {
    let (_net, mut ps) = world("mid-restart");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let all = [0, 1, 2];
    let (mut calls, call) = two_in_a_call(&mut ps, &conv, &all);
    let before = calls.view(&ps[2]);
    restart(&mut ps[2]);
    assert_eq!(calls.view(&ps[2]), before, "at once, before anything else");
    assert_eq!(before[0].starter, Some(id(&ps[0])));
    calls.join(&mut ps[2], Some(call)).unwrap();
    calls.go_on(&mut ps, &all);
    calls.all_talk(&ps, &all, "after a restart");
    // The call ends while the app is open, and a later restart does not bring it back.
    for i in all {
        calls.leave(&mut ps[i], call);
        talk_it_out(&mut ps, &all);
    }
    restart(&mut ps[2]);
    for i in all {
        assert!(calls.view(&ps[i]).is_empty(), "{i}");
        let kept = ps[i].rt.core.debug_app_state(&ps[i].ctx).unwrap();
        assert!(kept["groupCallsOpen"].is_null(), "{i}");
    }
}

#[test]
fn an_app_that_restarts_while_in_a_call_leaves_it_and_can_join_again() {
    let (_net, mut ps) = world("mid-in-call");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let all = [0, 1, 2];
    let (mut calls, call) = two_in_a_call(&mut ps, &conv, &all);
    // What the profile keeps is who is in the call and their public keys.
    let kept = ps[1].rt.core.debug_app_state(&ps[1].ctx).unwrap()["groupCallsOpen"].clone();
    let one = &kept[hex(&call)];
    let mut fields: Vec<&String> = one.as_object().unwrap().keys().collect();
    fields.sort();
    assert_eq!(
        fields,
        [
            "conversation",
            "heardMs",
            "joined",
            "seats",
            "sinceMs",
            "starter"
        ]
    );
    assert_eq!(one["seats"].as_object().unwrap().len(), 1);

    restart(&mut ps[1]);
    calls.held.remove(&1);
    let v = calls.view(&ps[1]);
    assert_eq!((v[0].call_id, v[0].joined), (call, false));
    // The next start says that it left: nobody keeps a seat for it.
    talk_it_out(&mut ps, &all);
    assert_eq!(calls.view(&ps[0])[0].others, Vec::<Id>::new());
    assert_eq!(calls.view(&ps[2])[0].others, vec![id(&ps[0])]);
    calls.join(&mut ps[1], Some(call)).unwrap();
    calls.go_on(&mut ps, &all);
    calls.all_talk(&ps, &[0, 1], "again");
    assert_eq!(calls.view(&ps[1])[0].join, Some(2));

    // The last one out: the call is over for everybody, also when it was a restart that ended it.
    calls.leave(&mut ps[1], call);
    talk_it_out(&mut ps, &all);
    restart(&mut ps[0]);
    talk_it_out(&mut ps, &all);
    for i in all {
        assert!(calls.view(&ps[i]).is_empty(), "{i}");
    }
}

#[test]
fn a_call_nobody_was_heard_in_for_half_a_day_does_not_come_back() {
    let (_net, mut ps) = world("mid-quiet");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let (calls, _) = two_in_a_call(&mut ps, &conv, &[0, 1, 2]);
    tick_all(&mut ps, 11 * 60 * 60 * 1000);
    restart(&mut ps[2]);
    assert_eq!(calls.view(&ps[2]).len(), 1);
    tick_all(&mut ps, 2 * 60 * 60 * 1000);
    restart(&mut ps[2]);
    assert!(calls.view(&ps[2]).is_empty());
}

/// Everything queued reaches everybody at once: unlike in [`talk_it_out`], no time passes.
fn send_at_once(ps: &mut [P]) {
    for from in 0..ps.len() {
        let _ = ps[from].settle_commits();
        for (to, w) in pack(ps, from) {
            ps[to].open(&w).unwrap();
        }
    }
}

/// `who` starts at least `tries` calls, until the CallID of one sorts before `call`; the CallID is its maker's choice.
/// How many it takes is chance, so it takes no time: after 12 hours a restart would rightly forget the quiet `call`.
fn start_one_that_sorts_first(calls: &Calls, ps: &mut [P], who: usize, call: Id, tries: usize) {
    let before = ps[who].rt.clock.get();
    let first = |p: &P| calls.view(p).iter().map(|v| v.call_id).min().unwrap();
    let mut tried = 0;
    while tried < tries || first(&ps[who]) >= call {
        calls.join(&mut ps[who], None).unwrap();
        // Sent each time: an unlucky CallID takes more tries than the outbox holds.
        send_at_once(ps);
        tried += 1;
    }
    assert_eq!(ps[who].rt.clock.get(), before, "no time passed");
}

/// Alice's call runs, `quiet_ms` pass, and Carol starts at least `tries` calls: Bob is shown Alice's.
fn the_running_call_stays_first(name: &str, quiet_ms: u64, tries: usize) {
    let (_net, mut ps) = world(name);
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let all = [0, 1, 2];
    let calls = Calls::on(&mut ps, &conv);
    calls.join(&mut ps[0], None).unwrap();
    talk_it_out(&mut ps, &all);
    let call = calls.view(&ps[1])[0].call_id;
    tick_all(&mut ps, quiet_ms);
    start_one_that_sorts_first(&calls, &mut ps, 2, call, tries);
    talk_it_out(&mut ps, &all);
    assert!(calls.view(&ps[1]).len() > 1);
    assert_eq!(calls.view(&ps[1])[0].call_id, call);
    restart(&mut ps[1]);
    assert_eq!(calls.view(&ps[1])[0].call_id, call, "after a restart");
}

#[test]
fn a_later_call_does_not_take_the_place_of_the_running_one() {
    the_running_call_stays_first("mid-later-call", 0, 1);
}

/// The unlucky case of the test above, every time: many tries, and minutes left of the 12 hours.
#[test]
fn many_later_calls_do_not_take_the_place_of_the_running_one() {
    the_running_call_stays_first("mid-many-later", (11 * 60 + 50) * 60 * 1000, 70);
}

#[test]
fn the_call_with_more_people_shows_before_one_persons_older_call() {
    let (net, mut ps) = world("mid-more-people");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let phone = link(&mut ps, &net, 1, "bob-phone-more");
    let all = [0, 1, 2, phone];
    a_while(&mut ps, &all);
    let calls = Calls::on(&mut ps, &conv);
    calls.join(&mut ps[2], None).unwrap();
    talk_it_out(&mut ps, &all);
    calls.join(&mut ps[0], None).unwrap();
    let call = calls.view(&ps[0])[0].call_id;
    start_one_that_sorts_first(&calls, &mut ps, 2, call, 1);
    talk_it_out(&mut ps, &all);
    calls.join(&mut ps[1], Some(call)).unwrap();
    talk_it_out(&mut ps, &all);
    assert_eq!(calls.view(&ps[phone])[0].call_id, call);
    assert_eq!(calls.view(&ps[1])[0].call_id, call, "the one it is in");
}

#[test]
fn a_message_sent_right_after_a_restart_does_not_keep_the_seat_in_the_call() {
    let (_net, mut ps) = world("mid-message-first");
    let conv = join_all(&mut ps, 0, &[1, 2], room::RECOMMENDED);
    let all = [0, 1, 2];
    let (calls, _) = two_in_a_call(&mut ps, &conv, &all);
    restart(&mut ps[1]);
    let text = GroupIntent::SendText {
        conversation_id: conv.clone(),
        text: "hi".into(),
    };
    ps[1].dob(text).unwrap();
    talk_it_out(&mut ps, &all);
    assert_eq!(calls.view(&ps[0])[0].others, Vec::<Id>::new());
    assert_eq!(calls.view(&ps[2])[0].others, vec![id(&ps[0])]);
}
