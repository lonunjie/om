// SPDX-License-Identifier: MPL-2.0
//! "Delete for me" and clearing a chat (EVENT_MODEL "local state"): the message goes from this device only, nothing is
//! sent, and a later edit of it does not bring it back.

mod common;

use om_core::api::*;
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

fn shown(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<(String, String)> {
    timeline(rt, ctx, conv)
        .into_iter()
        .map(|i| match i {
            TimelineItem::Incoming {
                message_id, text, ..
            }
            | TimelineItem::Outgoing {
                message_id, text, ..
            } => (message_id, text),
        })
        .collect()
}

fn say(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str, conv: &str, text: &str) {
    rt.dispatch(
        ctx,
        op,
        IntentBody::SendMessage {
            conversation_id: conv.into(),
            draft: Draft {
                topic_id: None,
                thread_root_id: None,
                text: text.into(),
                reply_to: None,
            },
        },
    );
}

#[test]
fn a_message_deleted_for_me_stays_theirs_and_does_not_come_back() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");
    say(&mut alice, &a, "m1", &ab, "one");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    say(&mut bob, &b, "m2", &ba, "two");
    say(&mut bob, &b, "m3", &ba, "three");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);

    // Still on its way out: refused, and it stays.
    say(&mut alice, &a, "m4", &ab, "four");
    let four = shown(&alice, &a, &ab).pop().unwrap().0;
    let delete = |ids: Vec<String>| IntentBody::DeleteForMe {
        conversation_id: ab.clone(),
        message_ids: ids,
    };
    alice.dispatch(&a, "early", delete(vec![four]));
    assert_eq!(
        alice.outcome(&a, "early"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Conflict
        })
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);

    let all = shown(&alice, &a, &ab);
    assert_eq!(all.len(), 4);
    // Mine and theirs, together; an unknown id drops nothing.
    let (mine, theirs) = (all[0].0.clone(), all[1].0.clone());
    alice.dispatch(&a, "unknown", delete(vec![mine.clone(), "msg-00".into()]));
    assert_eq!(shown(&alice, &a, &ab).len(), 4);
    alice.dispatch(&a, "del", delete(vec![mine.clone(), theirs.clone()]));
    assert_eq!(alice.outcome(&a, "del"), Some(OutcomeClass::Committed));
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let left: Vec<String> = shown(&alice, &a, &ab).into_iter().map(|x| x.1).collect();
    assert_eq!(left, ["three", "four"]);
    assert_eq!(shown(&bob, &b, &ba).len(), 4, "nothing was sent");
    // Bob edits the message Alice dropped: it stays gone.
    bob.dispatch(
        &b,
        "edit",
        IntentBody::EditMessage {
            conversation_id: ba.clone(),
            message_id: shown(&bob, &b, &ba)[1].0.clone(),
            text: "two again".into(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(shown(&alice, &a, &ab).len(), 2);
    alice.dispatch(&a, "twice", delete(vec![theirs]));
    assert_eq!(
        alice.outcome(&a, "twice"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );

    alice.dispatch(
        &a,
        "clear",
        IntentBody::ClearChat {
            conversation_id: ab.clone(),
        },
    );
    assert_eq!(alice.outcome(&a, "clear"), Some(OutcomeClass::Committed));
    assert!(shown(&alice, &a, &ab).is_empty());
    assert_eq!(shown(&bob, &b, &ba).len(), 4);
    // The chat goes on.
    say(&mut bob, &b, "m5", &ba, "five");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(shown(&alice, &a, &ab)[0].1, "five");
}
