// SPDX-License-Identifier: MPL-2.0
//! Delivery receipts between two people (EVENT_MODEL `receipt.update`).

mod common;

use om_core::api::*;
use om_core::host::{NetCall, NetError, NetResult};
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

struct Pair {
    net: LoopbackNetwork,
    alice: Runtime,
    bob: Runtime,
    a: ProfileExecutionContext,
    b: ProfileExecutionContext,
    a_conv: String,
    b_conv: String,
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
    let conv = |rt: &Runtime, c: &ProfileExecutionContext| {
        let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: c.clone() });
        assert_eq!(l[0].relationship, RelationshipStateCode::Active);
        l[0].id.clone()
    };
    let (a_conv, b_conv) = (conv(&alice, &a), conv(&bob, &b));
    Pair {
        net,
        alice,
        bob,
        a,
        b,
        a_conv,
        b_conv,
    }
}

fn settle(p: &mut Pair) {
    settle_all(&mut [(&mut p.alice, &p.a), (&mut p.bob, &p.b)]);
}

fn timeline(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<TimelineItem> {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    v.timeline
}

fn send(p: &mut Pair, from_alice: bool, op: &str, text: &str, reply_to: Option<&str>) -> MessageId {
    let draft = Draft {
        text: text.into(),
        reply_to: reply_to.map(str::to_string),
        topic_id: None,
        thread_root_id: None,
    };
    if from_alice {
        p.alice.dispatch(
            &p.a,
            op,
            IntentBody::SendMessage {
                conversation_id: p.a_conv.clone(),
                draft,
            },
        );
    } else {
        p.bob.dispatch(
            &p.b,
            op,
            IntentBody::SendMessage {
                conversation_id: p.b_conv.clone(),
                draft,
            },
        );
    }
    let (rt, ctx) = if from_alice {
        (&p.alice, &p.a)
    } else {
        (&p.bob, &p.b)
    };
    let id = rt
        .core
        .debug_app_state(ctx)
        .unwrap()
        .get("ops")
        .and_then(|o| o.get(op))
        .and_then(|o| o.get("messageId"))
        .and_then(|m| m.as_str())
        .map(str::to_string);
    settle(p);
    id.unwrap_or_default()
}

fn outgoing(items: &[TimelineItem], text: &str) -> DeliveryState {
    items
        .iter()
        .find_map(|i| match i {
            TimelineItem::Outgoing {
                text: t, delivery, ..
            } if t == text => Some(delivery.clone()),
            _ => None,
        })
        .expect("sent message")
}

#[test]
fn a_message_the_other_person_has_shows_as_delivered() {
    let mut p = active_pair();
    send(&mut p, true, "s1", "hello", None);
    assert!(
        timeline(&p.bob, &p.b, &p.b_conv)
            .iter()
            .any(|i| matches!(i, TimelineItem::Incoming { text, .. } if text == "hello"))
    );
    send(&mut p, false, "s2", "hi", None);
    settle(&mut p);
    assert_eq!(
        outgoing(&timeline(&p.alice, &p.a, &p.a_conv), "hello"),
        DeliveryState::Delivered
    );
}

fn alice_sees(p: &Pair, text: &str) -> DeliveryState {
    outgoing(&timeline(&p.alice, &p.a, &p.a_conv), text)
}

#[test]
fn a_receipt_is_quiet_and_several_messages_share_one() {
    let mut p = active_pair();
    send(&mut p, true, "s1", "one", None);
    assert_eq!(p.net.quiet_count(), 1, "the first goes at once, quietly");
    assert_eq!(alice_sees(&p, "one"), DeliveryState::Delivered);
    for n in 2..6 {
        send(&mut p, true, &format!("s{n}"), &format!("m{n}"), None);
    }
    assert_eq!(p.net.quiet_count(), 1);
    assert_eq!(alice_sees(&p, "m5"), DeliveryState::Sent);
    p.bob.clock.set(p.bob.clock.get() + 30_000);
    settle(&mut p);
    assert_eq!(
        p.net.quiet_count(),
        2,
        "one receipt for the four that waited"
    );
    for n in 2..6 {
        let text = format!("m{n}");
        assert_eq!(alice_sees(&p, &text), DeliveryState::Delivered, "{text}");
    }
    // A receipt is never answered with one, however long both stay open.
    let all = p.net.deposit_count();
    for rt in [&p.alice, &p.bob] {
        rt.clock.set(rt.clock.get() + 60_000);
    }
    settle(&mut p);
    assert_eq!(p.net.deposit_count(), all);
}

#[test]
fn with_an_older_beacon_the_receipt_waits_for_the_next_message() {
    let mut p = active_pair();
    p.net.refuse_quiet(true);
    let before = p.net.deposit_count();
    send(&mut p, true, "s1", "hello", None);
    p.bob.clock.set(p.bob.clock.get() + 60_000);
    settle(&mut p);
    assert_eq!(
        p.net.deposit_count(),
        before + 1,
        "only the message is stored"
    );
    assert_eq!(alice_sees(&p, "hello"), DeliveryState::Sent);
    send(&mut p, false, "s2", "hi", None);
    assert_eq!(
        p.net.deposit_count(),
        before + 3,
        "the reply, and the receipt behind it"
    );
    assert_eq!(alice_sees(&p, "hello"), DeliveryState::Delivered);
    assert_eq!(p.net.quiet_count(), 0);
    // The Beacon is updated: a day later it is asked again.
    p.net.refuse_quiet(false);
    for rt in [&p.alice, &p.bob] {
        rt.clock.set(rt.clock.get() + 25 * 60 * 60 * 1000);
    }
    send(&mut p, true, "s3", "again", None);
    assert_eq!(alice_sees(&p, "again"), DeliveryState::Delivered);
    assert!(p.net.quiet_count() > 0);
}

#[test]
fn a_stronger_privacy_level_sends_no_receipt() {
    let mut p = active_pair();
    let confirmation = common::confirmation(&mut p.bob, &p.b, "ChangePrivacyPolicy", "hardened");
    p.bob.dispatch(
        &p.b,
        "h",
        IntentBody::ChangePrivacyPolicy {
            policy: PrivacyPolicyLevel::Hardened,
            confirmation,
        },
    );
    settle(&mut p);
    send(&mut p, true, "s1", "hello", None);
    send(&mut p, false, "s2", "hi", None);
    assert_eq!(alice_sees(&p, "hello"), DeliveryState::Sent);
    assert_eq!(p.net.quiet_count(), 1, "only the one Alice sends");
}

#[test]
fn a_receipt_that_cannot_go_now_goes_later_and_keeps_nothing_waiting() {
    let mut p = active_pair();
    p.alice.dispatch(
        &p.a,
        "s1",
        IntentBody::SendMessage {
            conversation_id: p.a_conv.clone(),
            draft: Draft {
                text: "hello".into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
    p.alice.flush_net(&p.a);
    p.bob.poll(&p.b);
    let ops = p.bob.core.net_ops(&p.b).unwrap();
    let quiet = |c: &NetCall| matches!(c, NetCall::Deposit { quiet: true, .. });
    let op = ops
        .iter()
        .find(|o| quiet(&o.call))
        .expect("a quiet receipt");
    let step = p
        .bob
        .core
        .net_result(
            &p.b,
            op.id,
            NetResult::Err {
                error: NetError::Unavailable,
            },
        )
        .unwrap();
    p.bob.settle(&step);
    settle(&mut p);
    assert_eq!(p.net.quiet_count(), 0);
    assert!(p.bob.core.net_ops(&p.b).unwrap().is_empty());
    p.bob.clock.set(p.bob.clock.get() + 5 * 60_000);
    settle(&mut p);
    assert_eq!(alice_sees(&p, "hello"), DeliveryState::Delivered);
}

fn read_receipts(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str, on: bool) {
    rt.dispatch(ctx, op, IntentBody::SetReadReceipts { on });
    assert_eq!(rt.outcome(ctx, op), Some(OutcomeClass::Committed));
    let v: ReadReceiptsView = rt.query(Query::GetReadReceipts { ctx: ctx.clone() });
    assert_eq!((v.on, v.available), (on, true));
}

/// Bob has the chat open; then enough time passes for the next receipt.
fn bob_looks(p: &mut Pair, op: &str) {
    p.bob.dispatch(
        &p.b,
        op,
        IntentBody::MarkConversationSeen {
            conversation_id: p.b_conv.clone(),
        },
    );
    assert_eq!(p.bob.outcome(&p.b, op), Some(OutcomeClass::Committed));
    p.bob.clock.set(p.bob.clock.get() + 31_000);
    settle(p);
}

#[test]
fn read_receipts_are_off_until_turned_on_and_work_both_ways_only() {
    let mut p = active_pair();
    let v: ReadReceiptsView = p.bob.query(Query::GetReadReceipts { ctx: p.b.clone() });
    assert_eq!((v.on, v.available), (false, true));

    // Only Alice has them on: Bob tells nothing, so she sees nothing.
    read_receipts(&mut p.alice, &p.a, "on-a", true);
    send(&mut p, true, "m1", "one", None);
    bob_looks(&mut p, "look-1");
    assert_eq!(alice_sees(&p, "one"), DeliveryState::Delivered);

    // Turning them on never tells about what was already there.
    read_receipts(&mut p.bob, &p.b, "on-b", true);
    bob_looks(&mut p, "look-2");
    assert_eq!(alice_sees(&p, "one"), DeliveryState::Delivered);

    // Both on: delivered until Bob looks, then read.
    send(&mut p, true, "m2", "two", None);
    p.bob.clock.set(p.bob.clock.get() + 31_000);
    settle(&mut p);
    assert_eq!(alice_sees(&p, "two"), DeliveryState::Delivered);
    bob_looks(&mut p, "look-3");
    assert_eq!(alice_sees(&p, "two"), DeliveryState::Read);

    // Alice turns them off: she no longer sees them either, and one that comes meanwhile is not kept for later.
    read_receipts(&mut p.alice, &p.a, "off-a", false);
    assert_eq!(alice_sees(&p, "two"), DeliveryState::Delivered);
    send(&mut p, true, "m3", "three", None);
    bob_looks(&mut p, "look-4");
    read_receipts(&mut p.alice, &p.a, "on-a2", true);
    assert_eq!(alice_sees(&p, "three"), DeliveryState::Delivered);
    assert_eq!(alice_sees(&p, "two"), DeliveryState::Read);
}

#[test]
fn read_receipts_are_quiet_and_go_together() {
    let mut p = active_pair();
    read_receipts(&mut p.alice, &p.a, "on-a", true);
    read_receipts(&mut p.bob, &p.b, "on-b", true);
    send(&mut p, true, "m0", "zero", None);
    let quiet = p.net.quiet_count();
    for i in 0..5 {
        send(&mut p, true, &format!("m{}", i + 1), &format!("t{i}"), None);
    }
    bob_looks(&mut p, "look");
    assert_eq!(p.net.quiet_count(), quiet + 1, "one receipt for all");
    for t in ["zero", "t0", "t4"] {
        assert_eq!(alice_sees(&p, t), DeliveryState::Read);
    }
    // Nothing more is owed, and looking again sends nothing.
    bob_looks(&mut p, "look-again");
    assert_eq!(p.net.quiet_count(), quiet + 1);
}

#[test]
fn turned_off_before_it_left_a_read_receipt_says_delivered_only() {
    let mut p = active_pair();
    read_receipts(&mut p.alice, &p.a, "on-a", true);
    read_receipts(&mut p.bob, &p.b, "on-b", true);
    send(&mut p, true, "m1", "one", None);
    send(&mut p, true, "m2", "two", None);
    p.bob.dispatch(
        &p.b,
        "look",
        IntentBody::MarkConversationSeen {
            conversation_id: p.b_conv.clone(),
        },
    );
    read_receipts(&mut p.bob, &p.b, "off-b", false);
    p.bob.clock.set(p.bob.clock.get() + 31_000);
    settle(&mut p);
    assert_eq!(alice_sees(&p, "two"), DeliveryState::Delivered);
}

fn receipt_times(p: &Pair, text: &str) -> (Option<u64>, Option<u64>) {
    timeline(&p.alice, &p.a, &p.a_conv)
        .iter()
        .find_map(|i| match i {
            TimelineItem::Outgoing {
                text: t,
                delivered_at,
                read_at,
                ..
            } if t == text => Some((*delivered_at, *read_at)),
            _ => None,
        })
        .expect("sent message")
}

/// Info (ADR-0395): the times are this device's clock when each receipt arrived, and the first one stays.
#[test]
fn receipt_times_are_when_the_receipts_arrived_here() {
    let mut p = active_pair();
    read_receipts(&mut p.alice, &p.a, "on-a", true);
    read_receipts(&mut p.bob, &p.b, "on-b", true);
    p.alice.clock.set(p.alice.clock.get() + 1_000_000);
    let delivered = p.alice.clock.get();
    send(&mut p, true, "m1", "one", None);
    assert_eq!(receipt_times(&p, "one"), (Some(delivered), None));
    p.alice.clock.set(delivered + 500_000);
    bob_looks(&mut p, "look");
    let read = Some(delivered + 500_000);
    assert_eq!(receipt_times(&p, "one"), (Some(delivered), read));
    // Hidden with "Read" while they are off.
    read_receipts(&mut p.alice, &p.a, "off-a", false);
    assert_eq!(receipt_times(&p, "one"), (Some(delivered), None));
}

#[test]
fn no_receipt_means_no_time() {
    let mut p = active_pair();
    p.net.refuse_quiet(true);
    send(&mut p, true, "s1", "hello", None);
    assert_eq!(receipt_times(&p, "hello"), (None, None));
}

/// Online and last seen (ADR-0403): off until turned on; on, it names our own boxes and the contact's routes, and nothing else.
#[test]
fn presence_names_routes_only_while_on() {
    let mut p = active_pair();
    let view =
        |p: &Pair| -> PresenceView { p.alice.query(Query::GetPresence { ctx: p.a.clone() }) };
    let off = view(&p);
    assert!(!off.on && off.available && off.mailboxes.is_empty() && off.contacts.is_empty());
    p.alice
        .dispatch(&p.a, "on", IntentBody::SetPresence { on: true });
    let on = view(&p);
    assert!(on.on);
    assert!(!on.mailboxes.is_empty());
    assert_eq!(on.contacts[&p.a_conv].len(), 1);
    let bob: PresenceView = p.bob.query(Query::GetPresence { ctx: p.b.clone() });
    assert!(!bob.on && bob.contacts.is_empty());
    let confirmation = common::confirmation(&mut p.alice, &p.a, "ChangePrivacyPolicy", "hardened");
    p.alice.dispatch(
        &p.a,
        "lvl",
        IntentBody::ChangePrivacyPolicy {
            policy: PrivacyPolicyLevel::Hardened,
            confirmation,
        },
    );
    let hard = view(&p);
    assert!(!hard.on && !hard.available && hard.contacts.is_empty());
}
