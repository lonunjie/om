// SPDX-License-Identifier: MPL-2.0
//! Disappearing messages in a one-to-one chat (ADR-0318; EVENT_MODEL "Expiry"; DISAPPEARING_MESSAGES_AND_RETENTION):
//! the timer follows the newest message either side writes, every device deletes at the sender's expiry, expired
//! content stays gone, backups leave disappearing content out and such a message cannot be forwarded.

mod common;

use om_core::api::*;
use om_core::backup;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

fn ids(rt: &Runtime, c: &ProfileExecutionContext) -> Vec<String> {
    let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: c.clone() });
    l.into_iter().map(|s| s.id).collect()
}

/// Connect `x` (inviter) and `y`; returns the new conversation id on each side.
fn connect(
    x: &mut Runtime,
    xc: &ProfileExecutionContext,
    y: &mut Runtime,
    yc: &ProfileExecutionContext,
    tag: &str,
) -> (String, String) {
    let (bx, by) = (ids(x, xc), ids(y, yc));
    x.dispatch(xc, &format!("inv-{tag}"), IntentBody::CreateInvite);
    x.flush_net(xc);
    let link = x
        .query::<Option<InviteView>>(Query::GetInvite {
            ctx: xc.clone(),
            operation_id: format!("inv-{tag}"),
        })
        .unwrap()
        .link;
    y.dispatch(
        yc,
        &format!("acc-{tag}"),
        IntentBody::AcceptInvitation { link },
    );
    settle_all(&mut [(&mut *x, xc), (&mut *y, yc)]);
    let intros: Vec<IntroductionRequest> = x.query(Query::GetIntroductions { ctx: xc.clone() });
    x.dispatch(
        xc,
        &format!("i-{tag}"),
        IntentBody::AcceptIntroduction {
            request_id: intros.last().unwrap().id.clone(),
        },
    );
    settle_all(&mut [(&mut *x, xc), (&mut *y, yc)]);
    let fresh = |rt: &Runtime, c, before: &[String]| {
        ids(rt, c)
            .into_iter()
            .find(|i| !before.contains(i))
            .unwrap()
    };
    (fresh(x, xc, &bx), fresh(y, yc, &by))
}

fn timeline(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<TimelineItem> {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    v.timeline
}

fn send(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str, conv: &str, text: &str) {
    rt.dispatch(
        ctx,
        op,
        IntentBody::SendMessage {
            conversation_id: conv.into(),
            draft: Draft {
                text: text.into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
}

fn timer(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Option<u64> {
    let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: ctx.clone() });
    l.into_iter().find(|s| s.id == conv)?.disappear_after_s
}

fn set_timer(
    rt: &mut Runtime,
    ctx: &ProfileExecutionContext,
    op: &str,
    conv: &str,
    s: u64,
) -> Option<OutcomeClass> {
    rt.dispatch(
        ctx,
        op,
        IntentBody::SetDisappearingTimer {
            conversation_id: conv.into(),
            seconds: s,
        },
    );
    rt.outcome(ctx, op)
}

/// (text, expires_at, retention) of every shown item.
fn shown(
    rt: &Runtime,
    ctx: &ProfileExecutionContext,
    conv: &str,
) -> Vec<(String, Option<u64>, Option<HistoryRetention>)> {
    timeline(rt, ctx, conv)
        .iter()
        .map(|i| match i {
            TimelineItem::Incoming {
                text,
                expires_at,
                retention,
                ..
            }
            | TimelineItem::Outgoing {
                text,
                expires_at,
                retention,
                ..
            } => (text.clone(), *expires_at, *retention),
        })
        .collect()
}

#[test]
fn the_timer_follows_the_newest_message_and_every_device_deletes_at_expiry() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");
    assert_eq!(
        (timer(&alice, &a, &ab), timer(&bob, &b, &ba)),
        (Some(0), Some(0))
    );

    // Only off and the offered timers can be set.
    assert_eq!(
        set_timer(&mut alice, &a, "t-bad", &ab, 123),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Invalid
        })
    );
    assert_eq!(
        set_timer(&mut alice, &a, "t1", &ab, 3_600),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(timer(&alice, &a, &ab), Some(3_600));
    assert_eq!(
        timer(&bob, &b, &ba),
        Some(0),
        "nothing is sent until the next message"
    );

    let now_ms = alice.clock.get();
    send(&mut alice, &a, "m1", &ab, "gone in an hour");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let at = alice.clock.get();
    let (text, exp, ret) = shown(&bob, &b, &ba)[0].clone();
    assert_eq!(text, "gone in an hour");
    assert_eq!(ret, Some(HistoryRetention::Disappearing));
    let exp = exp.expect("the receiver deletes at the sender's expiry");
    assert!(exp >= (now_ms / 1000 + 3_600) * 1000 && exp <= (at / 1000 + 3_600) * 1000);
    assert_eq!(
        shown(&alice, &a, &ab)[0].1,
        Some(exp),
        "the sender deletes at the same time"
    );
    assert_eq!(
        timer(&bob, &b, &ba),
        Some(3_600),
        "Bob's device follows the newest message"
    );

    // Bob's reply carries the timer too, so it disappears on both sides as well.
    send(&mut bob, &b, "m2", &ba, "ok");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert!(shown(&alice, &a, &ab).iter().all(|m| m.1.is_some()));

    // A disappearing message is never forwarded, and never goes into a backup.
    let ok_id = match &timeline(&alice, &a, &ab)[1] {
        TimelineItem::Incoming { message_id, .. } => message_id.clone(),
        other => panic!("{other:?}"),
    };
    alice.dispatch(
        &a,
        "fw",
        IntentBody::ForwardMessage {
            source_conversation_id: ab.clone(),
            message_id: ok_id,
            conversation_id: ab.clone(),
            attachments: vec![],
            marked: false,
        },
    );
    assert_eq!(
        alice.outcome(&a, "fw"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Invalid
        })
    );
    let st: om_core::state::AppState =
        serde_json::from_value(common::app_state(&alice, &a)).unwrap();
    assert!(
        backup::collect(&st, 1)
            .unwrap()
            .chats
            .iter()
            .all(|c| c.messages.is_empty())
    );

    // An hour later both devices delete the content on their next batch and keep only a tombstone.
    alice.tick(3_601_000);
    bob.tick(3_601_000);
    // Alice turns the timer off; Bob has not seen that, so his next message (newer) turns it back on for her.
    assert_eq!(
        set_timer(&mut alice, &a, "t0", &ab, 0),
        Some(OutcomeClass::Committed)
    );
    bob.tick(50);
    send(&mut bob, &b, "m3", &ba, "still on");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let texts = |s: Vec<(String, Option<u64>, Option<HistoryRetention>)>| {
        s.into_iter().map(|m| m.0).collect::<Vec<_>>()
    };
    assert_eq!(texts(shown(&alice, &a, &ab)), vec!["still on"]);
    assert_eq!(texts(shown(&bob, &b, &ba)), vec!["still on"]);
    assert_eq!(timer(&alice, &a, &ab), Some(3_600));
    let raw = common::app_state(&alice, &a).to_string();
    assert!(
        !raw.contains("gone in an hour") && !raw.contains("\"ok\""),
        "expired text is erased, not hidden"
    );

    // A newer choice of Alice's wins again: off, and her next message carries no expiry.
    alice.tick(1_000);
    assert_eq!(
        set_timer(&mut alice, &a, "t0b", &ab, 0),
        Some(OutcomeClass::Committed)
    );
    send(&mut alice, &a, "m4", &ab, "kept");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(shown(&bob, &b, &ba).last().unwrap().1, None);
    assert_eq!(timer(&bob, &b, &ba), Some(0));
}

/// The timer each shown message implies (ADR-0318 rule 3), on both sides, so a view can say where it changed.
fn timers(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<Option<u64>> {
    timeline(rt, ctx, conv)
        .iter()
        .map(|i| match i {
            TimelineItem::Incoming { timer_s, .. } | TimelineItem::Outgoing { timer_s, .. } => {
                *timer_s
            }
        })
        .collect()
}

#[test]
fn each_message_says_the_timer_it_implies_on_both_sides() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");

    send(&mut alice, &a, "m0", &ab, "plain");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(
        set_timer(&mut alice, &a, "t1", &ab, 28_800),
        Some(OutcomeClass::Committed)
    );
    send(&mut alice, &a, "m1", &ab, "eight hours");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(
        set_timer(&mut bob, &b, "t2", &ba, 300),
        Some(OutcomeClass::Committed)
    );
    send(&mut bob, &b, "m2", &ba, "five minutes");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(
        set_timer(&mut alice, &a, "t3", &ab, 0),
        Some(OutcomeClass::Committed)
    );
    send(&mut alice, &a, "m3", &ab, "off again");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);

    let want = vec![None, Some(28_800), Some(300), None];
    assert_eq!(timers(&alice, &a, &ab), want);
    assert_eq!(
        timers(&bob, &b, &ba),
        want,
        "the receiver reads the same timers"
    );
}
