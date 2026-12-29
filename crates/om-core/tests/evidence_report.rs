// SPDX-License-Identifier: MPL-2.0
//! The report built from picked messages (ADR-0436): only what was picked, never view-once, disappearing messages only
//! when asked, and nothing sent.

use om_core::api::*;
use om_core::attach::Meta;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

fn profile(rt: &mut Runtime, id: &str, label: &str) -> ProfileExecutionContext {
    let ctx = rt.open(id);
    rt.dispatch(
        &ctx,
        "create",
        IntentBody::CreateIdentityProfile {
            label: label.into(),
        },
    );
    rt.flush_net(&ctx);
    ctx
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

/// `(text, message id)` of the chat as this side shows it.
fn lines(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<(String, String)> {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    v.timeline
        .into_iter()
        .map(|i| match i {
            TimelineItem::Outgoing {
                text, message_id, ..
            }
            | TimelineItem::Incoming {
                text, message_id, ..
            } => (text, message_id),
        })
        .collect()
}

#[test]
fn a_report_holds_only_what_was_picked_and_leaves_out_what_must_stay() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = profile(&mut alice, "p-a", "Alice");
    let b = profile(&mut bob, "p-b", "Bob");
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
        l[0].id.clone()
    };
    let (a_conv, b_conv) = (conv(&alice, &a), conv(&bob, &b));

    say(&mut alice, &a, "m1", &a_conv, "give me the money");
    say(&mut alice, &a, "m2", &a_conv, "about lunch");
    let photo = alice
        .prepare_attachment(
            &a,
            &[7u8; 2000],
            Meta {
                media_type: "image/png".into(),
                ..Default::default()
            },
        )
        .unwrap();
    alice.dispatch(
        &a,
        "once",
        IntentBody::SendViewOnce {
            conversation_id: a_conv.clone(),
            attachments: vec![AttachmentInput {
                blob_id: photo.blob_id,
                voice_note: None,
                video_note: false,
                piece: false,
            }],
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    alice.dispatch(
        &a,
        "timer",
        IntentBody::SetDisappearingTimer {
            conversation_id: a_conv.clone(),
            seconds: 86_400,
        },
    );
    say(&mut alice, &a, "m3", &a_conv, "or else");
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);

    let shown = lines(&bob, &b, &b_conv);
    let id_of = |text: &str| {
        shown
            .iter()
            .find(|(t, _)| t == text)
            .unwrap_or_else(|| panic!("{text} in {shown:?}"))
            .1
            .clone()
    };
    let once = shown.iter().find(|(t, _)| t.is_empty()).unwrap().1.clone();
    let picked = vec![
        id_of("give me the money"),
        once,
        id_of("or else"),
        "gone".into(),
    ];
    let report = |include: bool| -> serde_json::Value {
        bob.query(Query::GetEvidencePackage {
            ctx: b.clone(),
            conversation_id: b_conv.clone(),
            message_ids: picked.clone(),
            include_disappearing: include,
        })
    };
    let texts = |r: &serde_json::Value| -> Vec<String> {
        r["package"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .skip(1)
            .map(|i| i["payload"]["text"].as_str().unwrap().to_owned())
            .collect()
    };

    let plain = report(false);
    assert_eq!(texts(&plain), ["give me the money"]);
    assert_eq!(plain["disappearing"], 1);
    assert_eq!(
        plain["leftOut"],
        serde_json::json!({ "viewOnce": 1, "disappearing": 1, "unclassified": 0, "unavailable": 1 })
    );
    assert!(plain["files"].as_array().unwrap().is_empty());
    let first = &plain["package"]["items"][0]["payload"];
    assert_eq!(first["type"], "direct");
    assert_eq!(first["name"], "Alice");
    assert!(first["other_account"].is_string());
    assert!(
        plain["package"]["signatures"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let with = report(true);
    assert_eq!(texts(&with), ["give me the money", "or else"]);
    assert_eq!(with["leftOut"]["disappearing"], 0);
    assert_eq!(with["leftOut"]["viewOnce"], 1);
}
