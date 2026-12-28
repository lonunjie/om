// SPDX-License-Identifier: MPL-2.0
//! ADR-0402: a video recorded in the app arrives as a video message; only a video that says how long it is can be one.

mod common;

use om_core::api::*;
use om_core::attach::Meta;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

#[test]
fn a_video_message_is_marked_and_nothing_else_can_be() {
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
        "ok",
        IntentBody::AcceptIntroduction {
            request_id: intros[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let conv = |rt: &Runtime, c: &ProfileExecutionContext| {
        let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: c.clone() });
        l[0].id.clone()
    };
    let (a_conv, b_conv) = (conv(&alice, &a), conv(&bob, &b));

    let mut send = |op: &str, media_type: &str, duration_ms: Option<u64>| {
        let meta = Meta {
            media_type: media_type.into(),
            duration_ms,
            ..Default::default()
        };
        let p = alice.prepare_attachment(&a, &[7u8; 2000], meta).unwrap();
        alice.dispatch(
            &a,
            op,
            IntentBody::SendAttachments {
                conversation_id: a_conv.clone(),
                draft: Draft {
                    text: String::new(),
                    reply_to: None,
                    topic_id: None,
                    thread_root_id: None,
                },
                attachments: vec![AttachmentInput {
                    blob_id: p.blob_id,
                    voice_note: None,
                    video_note: true,
                    piece: false,
                }],
            },
        );
        settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    };
    send("no-length", "video/webm", None);
    send("no-video", "audio/webm", Some(3000));
    send("yes", "video/webm", Some(3000));

    let view: ConversationView = bob.query(Query::GetConversationView {
        ctx: b.clone(),
        conversation_id: b_conv,
    });
    let marks: Vec<_> = view
        .timeline
        .iter()
        .filter_map(|i| match i {
            TimelineItem::Incoming { presentation, .. } => Some(presentation.clone()),
            TimelineItem::Outgoing { .. } => None,
        })
        .collect();
    assert_eq!(marks.len(), 1, "the other two were refused");
    assert_eq!(
        marks[0].as_ref().and_then(|p| p.video_note.clone()),
        Some(VideoNoteView {
            attachment_index: 0
        })
    );
}
