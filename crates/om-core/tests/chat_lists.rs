// SPDX-License-Identifier: MPL-2.0
//! Lists typed into a chat message arrive as lists (`om.rich-list.v1`, ADR-0150), with the same words for an app that
//! does not read them, and follow an edit.

mod common;

use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

fn ids(rt: &Runtime, c: &ProfileExecutionContext) -> Vec<String> {
    let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: c.clone() });
    l.into_iter().map(|s| s.id).collect()
}

type Marks = Vec<(u32, u32, u8, Option<u16>)>;

fn last(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> (String, String, Marks) {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    match v.timeline.into_iter().next_back().unwrap() {
        TimelineItem::Incoming {
            message_id,
            text,
            lists,
            ..
        }
        | TimelineItem::Outgoing {
            message_id,
            text,
            lists,
            ..
        } => (
            message_id,
            text,
            lists
                .into_iter()
                .map(|l| (l.line, l.lines, l.depth, l.ordinal))
                .collect(),
        ),
    }
}

#[test]
fn a_typed_list_arrives_as_a_list_and_follows_an_edit() {
    let net = LoopbackNetwork::default();
    let mut x = Runtime::new("alice", &net);
    let mut y = Runtime::new("bob", &net);
    let a = common::create_profile(&mut x, "p-a", "Alice");
    let b = common::create_profile(&mut y, "p-b", "Bob");
    x.dispatch(&a, "inv", IntentBody::CreateInvite);
    x.flush_net(&a);
    let link = x
        .query::<Option<InviteView>>(Query::GetInvite {
            ctx: a.clone(),
            operation_id: "inv".into(),
        })
        .unwrap()
        .link;
    y.dispatch(&b, "acc", IntentBody::AcceptInvitation { link });
    settle_all(&mut [(&mut x, &a), (&mut y, &b)]);
    let intros: Vec<IntroductionRequest> = x.query(Query::GetIntroductions { ctx: a.clone() });
    x.dispatch(
        &a,
        "intro",
        IntentBody::AcceptIntroduction {
            request_id: intros[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut x, &a), (&mut y, &b)]);
    let (ab, ba) = (ids(&x, &a).remove(0), ids(&y, &b).remove(0));

    let typed = "Shopping:\n- eggs\n  - brown ones\n- milk";
    x.dispatch(
        &a,
        "m1",
        IntentBody::SendMessage {
            conversation_id: ab.clone(),
            draft: Draft {
                topic_id: None,
                thread_root_id: None,
                text: typed.into(),
                reply_to: None,
            },
        },
    );
    settle_all(&mut [(&mut x, &a), (&mut y, &b)]);
    let marks = vec![(1, 1, 0, None), (2, 1, 1, None), (3, 1, 0, None)];
    let mine = last(&x, &a, &ab);
    assert_eq!((mine.1.as_str(), &mine.2), (typed, &marks));
    let theirs = last(&y, &b, &ba);
    assert_eq!((theirs.1.as_str(), &theirs.2), (typed, &marks));

    x.dispatch(
        &a,
        "edit",
        IntentBody::EditMessage {
            conversation_id: ab.clone(),
            message_id: mine.0,
            text: "1. eggs\n2. milk".into(),
        },
    );
    settle_all(&mut [(&mut x, &a), (&mut y, &b)]);
    let numbered = vec![(0, 1, 0, Some(1)), (1, 1, 0, Some(2))];
    assert_eq!(last(&x, &a, &ab).2, numbered);
    assert_eq!(last(&y, &b, &ba).2, numbered);
}
