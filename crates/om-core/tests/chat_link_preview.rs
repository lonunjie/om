// SPDX-License-Identifier: MPL-2.0
//! Link previews (ADR-0320): the sender's device builds the card and it travels sealed in the message; the receiver never
//! fetches the link, shows the card only while the text carries the URL, and a disappearing chat sends none.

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

fn preview(
    rt: &Runtime,
    ctx: &ProfileExecutionContext,
    conv: &str,
) -> Vec<Option<LinkPreviewView>> {
    timeline(rt, ctx, conv)
        .iter()
        .map(|i| match i {
            TimelineItem::Incoming { presentation, .. }
            | TimelineItem::Outgoing { presentation, .. } => {
                presentation.as_ref().and_then(|p| p.link_preview.clone())
            }
        })
        .collect()
}

fn send(
    rt: &mut Runtime,
    ctx: &ProfileExecutionContext,
    op: &str,
    conv: &str,
    text: &str,
    url: &str,
) -> Option<OutcomeClass> {
    rt.dispatch(
        ctx,
        op,
        IntentBody::SendMessageWithLinkPreview {
            conversation_id: conv.into(),
            draft: Draft {
                text: text.into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
            mentions: vec![],
            link_preview: LinkPreviewInput {
                url: url.into(),
                title: " A page\u{7} title ".into(),
                description: Some("What it says".into()),
            },
        },
    );
    rt.outcome(ctx, op)
}

#[test]
fn a_sender_built_preview_reaches_the_other_person_sealed_and_follows_the_text() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");

    let url = "https://Example.org/news?id=7";
    send(&mut alice, &a, "m1", &ab, &format!("look {url}"), url);
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    for (rt, c, conv) in [(&alice, &a, &ab), (&bob, &b, &ba)] {
        let p = preview(rt, c, conv);
        let card = p[0].clone().expect("the card is shown on both sides");
        assert_eq!(card.url, url);
        assert_eq!(
            card.host, "example.org",
            "the host comes from the URL, not the title"
        );
        assert_eq!(
            card.title, "A page title",
            "control characters are dropped and the title trimmed"
        );
        assert_eq!(card.description.as_deref(), Some("What it says"));
        assert_eq!(card.image_attachment_index, None);
    }

    // An edit that drops the URL drops the card: the card follows the text as it currently reads.
    let mid = match &timeline(&alice, &a, &ab)[0] {
        TimelineItem::Outgoing { message_id, .. } => message_id.clone(),
        _ => panic!("outgoing"),
    };
    alice.dispatch(
        &a,
        "e1",
        IntentBody::EditMessage {
            conversation_id: ab.clone(),
            message_id: mid,
            text: "never mind".into(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(preview(&bob, &b, &ba)[0], None);
    assert_eq!(preview(&alice, &a, &ab)[0], None);
}

#[test]
fn a_preview_the_text_does_not_carry_or_a_disappearing_chat_is_refused() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let (ab, _ba) = connect(&mut alice, &a, &mut bob, &b, "ab");
    let invalid = Some(OutcomeClass::Rejected {
        reason: RejectReason::Invalid,
    });

    assert_eq!(
        send(&mut alice, &a, "x1", &ab, "no link here", "https://a.test/"),
        invalid
    );
    assert_eq!(
        send(
            &mut alice,
            &a,
            "x2",
            &ab,
            "https://a.test/xy",
            "https://a.test/x"
        ),
        invalid,
        "the URL must be a whole word of the text"
    );
    assert_eq!(
        send(
            &mut alice,
            &a,
            "x3",
            &ab,
            "javascript:alert(1)",
            "javascript:alert(1)"
        ),
        invalid
    );
    alice.dispatch(
        &a,
        "t",
        IntentBody::SetDisappearingTimer {
            conversation_id: ab.clone(),
            seconds: 3600,
        },
    );
    assert_eq!(
        send(
            &mut alice,
            &a,
            "x4",
            &ab,
            "https://a.test/",
            "https://a.test/"
        ),
        invalid,
        "a disappearing chat sends no previews"
    );
    assert!(
        timeline(&alice, &a, &ab)
            .iter()
            .all(|i| !matches!(i, TimelineItem::Outgoing { .. }))
    );
}
