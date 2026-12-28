// SPDX-License-Identifier: MPL-2.0
//! View once (ADR-0400): the receiver opens it one time, on one of their devices; the sender never; nothing else takes it.

mod common;

use common::linked_world::{CAROL, LAPTOP, PHONE, World};
use om_core::api::*;
use om_core::attach::Meta;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

struct Pair {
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
        alice,
        bob,
        a,
        b,
        a_conv,
        b_conv,
    }
}

fn png(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i * 31 % 251) as u8).collect()
}

fn prepare(rt: &mut Runtime, ctx: &ProfileExecutionContext, media_type: &str) -> AttachmentInput {
    let meta = Meta {
        media_type: media_type.into(),
        ..Default::default()
    };
    let p = rt.prepare_attachment(ctx, &png(2000), meta).unwrap();
    AttachmentInput {
        blob_id: p.blob_id,
        voice_note: None,
        video_note: false,
        piece: false,
    }
}

/// `(message id, files shown, the view-once mark)` of the only message.
fn only(
    rt: &Runtime,
    ctx: &ProfileExecutionContext,
    conv: &str,
) -> (String, usize, Option<ViewOnceView>) {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    assert_eq!(v.timeline.len(), 1);
    match &v.timeline[0] {
        TimelineItem::Outgoing {
            message_id,
            attachments,
            view_once,
            retention,
            ..
        }
        | TimelineItem::Incoming {
            message_id,
            attachments,
            view_once,
            retention,
            ..
        } => {
            assert_eq!(*retention, Some(HistoryRetention::ViewOnce));
            (message_id.clone(), attachments.len(), *view_once)
        }
    }
}

fn consume(conv: &str, message_id: &str) -> IntentBody {
    IntentBody::ConsumeViewOnce {
        conversation_id: conv.into(),
        message_id: message_id.into(),
    }
}

const UNOPENED: Option<ViewOnceView> = Some(ViewOnceView {
    media: ViewOnceMedia::Photo,
    opened: false,
});
const OPENED: Option<ViewOnceView> = Some(ViewOnceView {
    media: ViewOnceMedia::Photo,
    opened: true,
});

#[test]
fn the_receiver_opens_it_once_and_the_sender_never() {
    let mut p = active_pair();
    let file = prepare(&mut p.alice, &p.a, "image/png");
    p.alice.dispatch(
        &p.a,
        "s",
        IntentBody::SendViewOnce {
            conversation_id: p.a_conv.clone(),
            attachments: vec![file],
        },
    );
    settle_all(&mut [(&mut p.alice, &p.a), (&mut p.bob, &p.b)]);
    let (mid, files, once) = only(&p.alice, &p.a, &p.a_conv);
    assert_eq!((files, once), (0, UNOPENED));
    assert!(p.alice.fetch_attachment(&p.a, &mid, 0).is_err());
    assert_eq!(only(&p.bob, &p.b, &p.b_conv), (mid.clone(), 1, UNOPENED));
    assert_eq!(
        p.bob.fetch_attachment(&p.b, &mid, 0).unwrap().plaintext,
        png(2000)
    );

    p.bob.dispatch(&p.b, "open", consume(&p.b_conv, &mid));
    assert_eq!(p.bob.outcome(&p.b, "open"), Some(OutcomeClass::Committed));
    assert_eq!(only(&p.bob, &p.b, &p.b_conv), (mid.clone(), 0, OPENED));
    assert!(p.bob.fetch_attachment(&p.b, &mid, 0).is_err());
    p.bob.dispatch(&p.b, "again", consume(&p.b_conv, &mid));
    assert!(matches!(
        p.bob.outcome(&p.b, "again"),
        Some(OutcomeClass::Rejected { .. })
    ));
}

#[test]
fn only_one_picture_video_or_voice_note_can_be_sent_this_way() {
    let mut p = active_pair();
    let one = prepare(&mut p.alice, &p.a, "application/pdf");
    let two = vec![
        prepare(&mut p.alice, &p.a, "image/png"),
        prepare(&mut p.alice, &p.a, "image/jpeg"),
    ];
    for (op, attachments) in [("doc", vec![one]), ("two", two)] {
        p.alice.dispatch(
            &p.a,
            op,
            IntentBody::SendViewOnce {
                conversation_id: p.a_conv.clone(),
                attachments,
            },
        );
        assert!(matches!(
            p.alice.outcome(&p.a, op),
            Some(OutcomeClass::Rejected { .. })
        ));
    }
}

#[test]
fn opening_it_on_one_device_closes_it_on_the_persons_others() {
    let mut w = World::new("once");
    w.link(PHONE);
    let (carol_conv, laptop_conv) = {
        let (a, b) = w.meet(CAROL, LAPTOP);
        (a, b)
    };
    w.settle();
    w.say(CAROL, &carol_conv, "hi");
    w.settle();
    let ctx = w.p[CAROL].ctx.clone();
    let file = prepare(&mut w.p[CAROL].rt, &ctx, "image/png");
    let op = w.op();
    w.dispatch(
        CAROL,
        &op,
        IntentBody::SendViewOnce {
            conversation_id: carol_conv.clone(),
            attachments: vec![file],
        },
    );
    w.settle();
    let shown = |w: &World, who: usize| {
        let p = &w.p[who];
        let v: ConversationView = p.rt.query(Query::GetConversationView {
            ctx: p.ctx.clone(),
            conversation_id: laptop_conv.clone(),
        });
        v.timeline.iter().find_map(|t| match t {
            TimelineItem::Incoming {
                message_id,
                attachments,
                view_once: Some(v),
                ..
            } => Some((message_id.clone(), attachments.len(), v.opened)),
            _ => None,
        })
    };
    let (mid, files, opened) = shown(&w, LAPTOP).expect("on the laptop");
    assert_eq!((files, opened), (1, false));
    assert_eq!(shown(&w, PHONE), Some((mid.clone(), 1, false)));
    let op = w.op();
    w.dispatch(LAPTOP, &op, consume(&laptop_conv, &mid));
    w.settle();
    w.settle();
    assert_eq!(shown(&w, PHONE), Some((mid, 0, true)));
}
