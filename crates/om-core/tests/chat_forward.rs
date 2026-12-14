// SPDX-License-Identifier: MPL-2.0
//! Forwarding a message into another chat (MESSENGER_BASELINE_V1 "Forwarding and provenance", EVENT_MODEL "Forwarding is
//! new authorship"): a new message authored by the forwarder with the text alone; no reply link, no mention set and
//! nothing naming the source chat travels.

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

fn parts(i: &TimelineItem) -> (String, String, Option<ReplyView>, Vec<MentionView>) {
    match i {
        TimelineItem::Incoming {
            message_id,
            text,
            reply,
            mentions,
            ..
        }
        | TimelineItem::Outgoing {
            message_id,
            text,
            reply,
            mentions,
            ..
        } => (
            message_id.clone(),
            text.clone(),
            reply.clone(),
            mentions.clone(),
        ),
    }
}

#[test]
fn a_forward_carries_the_text_alone_into_the_other_chat() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let mut carol = Runtime::new("carol", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let c = common::create_profile(&mut carol, "p-c", "Carol");
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");
    let (ac, ca) = connect(&mut alice, &a, &mut carol, &c, "ac");
    let settle = |al: &mut Runtime, bo: &mut Runtime, ca: &mut Runtime| {
        settle_all(&mut [(al, &a), (bo, &b), (ca, &c)]);
    };

    // Bob writes to Alice, then replies to it naming her: a reply link and a mention set Alice's forward must drop.
    bob.dispatch(
        &b,
        "m1",
        IntentBody::SendMessage {
            conversation_id: ba.clone(),
            draft: Draft {
                text: "first".into(),
                reply_to: None,
            },
        },
    );
    settle(&mut alice, &mut bob, &mut carol);
    let first_b = parts(&timeline(&bob, &b, &ba)[0]).0;
    let alice_account = {
        let v: ConversationView = alice.query(Query::GetConversationView {
            ctx: a.clone(),
            conversation_id: ab.clone().into(),
        });
        v.own_account.unwrap()
    };
    let text = "see @Alice above";
    bob.dispatch(
        &b,
        "m2",
        IntentBody::SendMessageMentioning {
            conversation_id: ba.clone(),
            draft: Draft {
                text: text.into(),
                reply_to: Some(first_b),
            },
            mentions: vec![MentionInput {
                start: 4,
                end: 10,
                account_id: alice_account,
            }],
        },
    );
    settle(&mut alice, &mut bob, &mut carol);
    let at_alice = timeline(&alice, &a, &ab);
    let (src, _, reply, mentions) = parts(&at_alice[1]);
    assert!(
        reply.is_some() && !mentions.is_empty(),
        "the source has a reply and a mention"
    );

    alice.dispatch(
        &a,
        "fw",
        IntentBody::ForwardMessage {
            source_conversation_id: ab.clone().into(),
            message_id: src.clone(),
            conversation_id: ac.clone().into(),
        },
    );
    settle(&mut alice, &mut bob, &mut carol);

    for (items, outgoing) in [
        (timeline(&alice, &a, &ac), true),
        (timeline(&carol, &c, &ca), false),
    ] {
        assert_eq!(items.len(), 1);
        assert_eq!(matches!(items[0], TimelineItem::Outgoing { .. }), outgoing);
        let (id, t, reply, mentions) = parts(&items[0]);
        assert_eq!(t, text, "the label stays as plain text");
        assert!(
            reply.is_none() && mentions.is_empty(),
            "no reply link, no mention set"
        );
        assert_ne!(id, src, "a new message, not the source's id");
    }
    // The source chat is untouched.
    assert_eq!(timeline(&alice, &a, &ab).len(), 2);
}

#[test]
fn an_unknown_message_or_chat_is_refused_and_nothing_is_sent() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");
    alice.dispatch(
        &a,
        "m",
        IntentBody::SendMessage {
            conversation_id: ab.clone().into(),
            draft: Draft {
                text: "hello".into(),
                reply_to: None,
            },
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let src = parts(&timeline(&alice, &a, &ab)[0]).0;
    alice.dispatch(
        &a,
        "f1",
        IntentBody::ForwardMessage {
            source_conversation_id: ab.clone().into(),
            message_id: "msg-00".into(),
            conversation_id: ab.clone().into(),
        },
    );
    alice.dispatch(
        &a,
        "f2",
        IntentBody::ForwardMessage {
            source_conversation_id: ab.clone().into(),
            message_id: src,
            conversation_id: "conv-nope".into(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(timeline(&alice, &a, &ab).len(), 1);
    assert_eq!(timeline(&bob, &b, &ba).len(), 1);
}
