// SPDX-License-Identifier: MPL-2.0
//! Live location and status between two people (ADR-0405).

mod common;

use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

struct Pair {
    net: LoopbackNetwork,
    alice: Runtime,
    bob: Runtime,
    a: ProfileExecutionContext,
    b: ProfileExecutionContext,
    a_conv: String,
    b_conv: String,
    n: u32,
}

fn active_pair() -> Pair {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    alice.dispatch(&a, "inv", IntentBody::CreateInvite);
    alice.flush_net(&a);
    let link = alice
        .query::<Option<InviteView>>(Query::GetInvite {
            ctx: a.clone(),
            operation_id: "inv".into(),
        })
        .unwrap()
        .link;
    bob.dispatch(&b, "acc", IntentBody::AcceptInvitation { link });
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let intros: Vec<IntroductionRequest> = alice.query(Query::GetIntroductions { ctx: a.clone() });
    alice.dispatch(
        &a,
        "i",
        IntentBody::AcceptIntroduction {
            request_id: intros[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let conv = |rt: &Runtime, c: &ProfileExecutionContext| summary(rt, c).id;
    let (a_conv, b_conv) = (conv(&alice, &a), conv(&bob, &b));
    Pair {
        net,
        alice,
        bob,
        a,
        b,
        a_conv,
        b_conv,
        n: 0,
    }
}

fn summary(rt: &Runtime, c: &ProfileExecutionContext) -> ConversationSummary {
    let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: c.clone() });
    l[0].clone()
}

fn settle(p: &mut Pair) {
    settle_all(&mut [(&mut p.alice, &p.a), (&mut p.bob, &p.b)]);
}

fn alice_does(p: &mut Pair, intent: IntentBody) {
    p.n += 1;
    p.alice.dispatch(&p.a, &format!("x{}", p.n), intent);
    settle(p);
}

/// A contact without a message says when they came, so a list that also holds groups can put them where they belong.
#[test]
fn a_chat_without_a_message_says_when_it_came_here() {
    let mut p = active_pair();
    let new = summary(&p.alice, &p.a);
    assert_eq!(new.last_message_at, None);
    assert!(new.added_at.is_some_and(|at| at > 0));
    let conversation_id = p.a_conv.clone();
    alice_does(
        &mut p,
        IntentBody::SendMessage {
            conversation_id,
            draft: Draft {
                text: "hi".into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
    let talked = summary(&p.alice, &p.a);
    assert!(talked.last_message_at.is_some());
    assert_eq!(talked.added_at, None);
}

fn timeline(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<TimelineItem> {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    v.timeline
}

fn bobs(p: &Pair) -> Vec<TimelineItem> {
    timeline(&p.bob, &p.b, &p.b_conv)
}

/// The live location of the only message Bob has, and that message's text.
fn bob_live(p: &Pair) -> (LiveLocationView, String) {
    bobs(p)
        .into_iter()
        .find_map(|i| match i {
            TimelineItem::Incoming {
                presentation:
                    Some(PresentationView {
                        live_location: Some(l),
                        ..
                    }),
                text,
                ..
            } => Some((l, text)),
            _ => None,
        })
        .expect("a live location")
}

fn start(p: &mut Pair, duration_s: u64) {
    let conversation_id = p.a_conv.clone();
    alice_does(
        p,
        IntentBody::StartLiveLocation {
            conversation_id,
            lat_e7: 145_000_000,
            lon_e7: 1_210_000_000,
            accuracy_m: Some(12),
            duration_s,
            note: Some("Sharing my live location".into()),
        },
    );
}

fn move_to(p: &mut Pair, lat_e7: i32) {
    let message_id = summary(&p.alice, &p.a).live_shares[0].message_id.clone();
    let conversation_id = p.a_conv.clone();
    alice_does(
        p,
        IntentBody::UpdateLiveLocation {
            conversation_id,
            message_id,
            lat_e7,
            lon_e7: 1_210_000_000,
            accuracy_m: None,
        },
    );
}

#[test]
fn a_live_location_moves_quietly_keeps_one_message_and_stops() {
    let mut p = active_pair();
    start(&mut p, 3600);
    let (live, _) = bob_live(&p);
    assert_eq!(live.point.as_ref().unwrap().lat_e7, 145_000_000);
    assert!(live.until > p.alice.clock.get());
    let quiet = p.net.quiet_count();
    for step in 1..4 {
        p.alice.clock.set(p.alice.clock.get() + 60_000);
        move_to(&mut p, 145_000_000 + step * 1000);
    }
    assert!(p.net.quiet_count() >= quiet + 3, "every move is quiet");
    let (live, text) = bob_live(&p);
    assert_eq!(live.point.unwrap().lat_e7, 145_003_000);
    assert!(text.starts_with("Sharing my live location\ngeo:14.5003000,"));
    assert_eq!(bobs(&p).len(), 1, "one message, however often it moves");
    let state = p.alice.core.debug_app_state(&p.a).unwrap().to_string();
    assert!(
        !state.contains("geo:14.5001000"),
        "earlier places are not kept"
    );

    let message_id = summary(&p.alice, &p.a).live_shares[0].message_id.clone();
    let conversation_id = p.a_conv.clone();
    alice_does(
        &mut p,
        IntentBody::StopLiveLocation {
            conversation_id,
            message_id,
            note: "Live location ended".into(),
        },
    );
    assert!(summary(&p.alice, &p.a).live_shares.is_empty());
    let (live, text) = bob_live(&p);
    assert!(live.point.is_none());
    assert_eq!(text, "Live location ended");
}

#[test]
fn a_share_takes_only_an_offered_time_and_one_at_a_time() {
    let mut p = active_pair();
    start(&mut p, 24 * 3600);
    assert!(bobs(&p).is_empty());
    start(&mut p, 900);
    start(&mut p, 900);
    assert_eq!(bobs(&p).len(), 1);
    assert_eq!(summary(&p.alice, &p.a).live_shares.len(), 1);
    // Past its end it cannot be moved.
    p.alice.clock.set(p.alice.clock.get() + 901_000);
    move_to(&mut p, 145_009_000);
    assert_eq!(bob_live(&p).0.point.unwrap().lat_e7, 145_000_000);
}

#[test]
fn an_older_beacon_drops_moves_without_announcing_messages_and_says_so() {
    let mut p = active_pair();
    start(&mut p, 3600);
    p.net.refuse_quiet(true);
    let stored = p.net.deposit_count();
    move_to(&mut p, 145_001_000);
    assert_eq!(p.net.deposit_count(), stored, "nothing sent the loud way");
    let shared = timeline(&p.alice, &p.a, &p.a_conv);
    assert!(shared.iter().any(|i| matches!(
        i,
        TimelineItem::Outgoing { presentation: Some(PresentationView { live_location: Some(l), .. }), .. } if l.refused
    )));
    // The end still gets through.
    let message_id = summary(&p.alice, &p.a).live_shares[0].message_id.clone();
    let conversation_id = p.a_conv.clone();
    alice_does(
        &mut p,
        IntentBody::StopLiveLocation {
            conversation_id,
            message_id,
            note: "Live location ended".into(),
        },
    );
    assert!(bob_live(&p).0.point.is_none());
}

fn post(p: &mut Pair, text: &str) {
    let conversation_id = p.a_conv.clone();
    let until = p.alice.clock.get() + 86_400_000;
    alice_does(
        p,
        IntentBody::SendStatus {
            conversation_id,
            text: text.into(),
            until,
        },
    );
}

#[test]
fn a_status_is_quiet_outside_the_chat_and_ends_after_a_day() {
    let mut p = active_pair();
    let quiet = p.net.quiet_count();
    post(&mut p, "At the beach");
    assert_eq!(
        p.net.quiet_count(),
        quiet + 1,
        "quiet, and never acknowledged"
    );
    assert!(bobs(&p).is_empty());
    assert!(timeline(&p.alice, &p.a, &p.a_conv).is_empty());
    let theirs = summary(&p.bob, &p.b);
    assert_eq!(theirs.last_message_at, None);
    assert_eq!(theirs.statuses.len(), 1);
    assert_eq!(theirs.statuses[0].text, "At the beach");
    assert!(!theirs.statuses[0].outgoing);
    assert_eq!(theirs.disappear_after_s, Some(0), "it sets no chat timer");
    assert!(summary(&p.alice, &p.a).statuses[0].outgoing);

    for rt in [&p.alice, &p.bob] {
        rt.clock.set(rt.clock.get() + 86_401_000);
    }
    // Any step sweeps what has ended.
    let conversation_id = p.b_conv.clone();
    p.bob.dispatch(
        &p.b,
        "seen",
        IntentBody::MarkConversationSeen { conversation_id },
    );
    assert!(summary(&p.bob, &p.b).statuses.is_empty());
}

#[test]
fn a_status_leaves_the_chat_timer_alone_and_can_be_taken_back() {
    let mut p = active_pair();
    let conversation_id = p.a_conv.clone();
    alice_does(
        &mut p,
        IntentBody::SetDisappearingTimer {
            conversation_id,
            seconds: 7 * 86_400,
        },
    );
    post(&mut p, "Away today");
    assert_eq!(summary(&p.bob, &p.b).disappear_after_s, Some(0));
    assert_eq!(summary(&p.alice, &p.a).disappear_after_s, Some(7 * 86_400));
    let message_id = summary(&p.alice, &p.a).statuses[0].message_id.clone();
    let conversation_id = p.a_conv.clone();
    alice_does(
        &mut p,
        IntentBody::DeleteMessage {
            conversation_id,
            message_id,
        },
    );
    assert!(summary(&p.bob, &p.b).statuses.is_empty());
}

#[test]
fn an_older_beacon_still_gets_a_status_the_ordinary_way() {
    let mut p = active_pair();
    p.net.refuse_quiet(true);
    post(&mut p, "Hello all");
    assert_eq!(summary(&p.bob, &p.b).statuses.len(), 1);
}

#[test]
fn a_share_whose_time_is_up_can_still_be_ended_so_its_last_place_goes() {
    let mut p = active_pair();
    start(&mut p, 900);
    let message_id = summary(&p.alice, &p.a).live_shares[0].message_id.clone();
    p.alice.clock.set(p.alice.clock.get() + 901_000);
    let conversation_id = p.a_conv.clone();
    alice_does(
        &mut p,
        IntentBody::StopLiveLocation {
            conversation_id,
            message_id,
            note: "Live location ended".into(),
        },
    );
    assert!(summary(&p.alice, &p.a).live_shares.is_empty());
    let (live, text) = bob_live(&p);
    assert!(live.point.is_none());
    assert_eq!(text, "Live location ended");
}
