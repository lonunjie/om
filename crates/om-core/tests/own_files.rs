// SPDX-License-Identifier: MPL-2.0
//! ADR-0407: a file sent from one of the account's devices, asked for again by another once the Beacon dropped it.

mod common;

use common::linked_world::{CAROL, LAPTOP, PHONE, World};
use om_core::api::*;
use om_core::attach::Meta;
use om_core::host::{NetCall, NetResult};

struct Sent {
    w: World,
    /// The laptop's chat with Carol, the phone's copy of the message, and the sealed bytes the laptop uploaded.
    conv: String,
    message: String,
    blob_id: String,
    sealed: Vec<u8>,
    plain: Vec<u8>,
}

fn sent() -> Sent {
    let mut w = World::new("own-files");
    w.link(PHONE);
    let (conv, _) = w.meet(LAPTOP, CAROL);
    w.settle();
    let plain: Vec<u8> = (0..4000).map(|i| (i * 31 % 251) as u8).collect();
    let l = &mut w.p[LAPTOP];
    let prep =
        l.rt.prepare_attachment(
            &l.ctx,
            &plain,
            Meta {
                media_type: "image/png".into(),
                filename: Some("holiday.png".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let (blob_id, sealed) = (prep.blob_id.clone(), prep.ciphertext.clone());
    w.dispatch(
        LAPTOP,
        "send-file",
        IntentBody::SendAttachments {
            conversation_id: conv.clone(),
            draft: Draft {
                text: "look".into(),
                reply_to: None,
                topic_id: None,
            },
            attachments: vec![AttachmentInput {
                blob_id: blob_id.clone(),
                voice_note: None,
                video_note: false,
            }],
        },
    );
    w.settle();
    w.settle();
    let message = messages(&w, PHONE)
        .into_iter()
        .find(|(text, ..)| text == "look")
        .expect("the phone holds its own message")
        .1;
    Sent {
        w,
        conv,
        message,
        blob_id,
        sealed,
        plain,
    }
}

fn messages(w: &World, who: usize) -> Vec<(String, String, bool)> {
    let p = &w.p[who];
    let chats: Vec<ConversationSummary> =
        p.rt.query(Query::GetConversationList { ctx: p.ctx.clone() });
    chats
        .into_iter()
        .flat_map(|c| {
            p.rt.query::<ConversationView>(Query::GetConversationView {
                ctx: p.ctx.clone(),
                conversation_id: c.id,
            })
            .timeline
        })
        .map(|t| match t {
            TimelineItem::Outgoing {
                text, message_id, ..
            } => (text, message_id, true),
            TimelineItem::Incoming {
                text, message_id, ..
            } => (text, message_id, false),
        })
        .collect()
}

/// The phone fetches the file as its host would; `None` when the Beacon does not hold it.
fn fetch(s: &mut Sent) -> Option<Vec<u8>> {
    let p = &mut s.w.p[PHONE];
    let call = p.rt.core.attachment_fetch(&p.ctx, &s.message, 0).unwrap();
    assert!(matches!(call, NetCall::GetBlob { .. }));
    match s.w.net.perform(&call) {
        NetResult::Bytes { bytes } => Some(
            p.rt.core
                .open_attachment(&p.ctx, &s.message, 0, &bytes)
                .unwrap()
                .plaintext,
        ),
        _ => None,
    }
}

fn ask(s: &mut Sent) -> bool {
    let p = &mut s.w.p[PHONE];
    let asked = p.rt.ask_for_file(&p.ctx, &s.message, 0);
    s.w.settle();
    asked
}

fn wants(s: &Sent) -> Vec<String> {
    let l = &s.w.p[LAPTOP];
    l.rt.core.file_wants(&l.ctx).unwrap()
}

#[test]
fn the_other_device_puts_the_same_file_back_in_the_same_place() {
    let mut s = sent();
    assert_eq!(fetch(&mut s).as_deref(), Some(s.plain.as_slice()));
    let l = &mut s.w.p[LAPTOP];
    assert!(
        l.rt.keeps_file(&l.ctx, &s.blob_id),
        "another device could ask"
    );
    s.w.net.expire_blobs();
    assert_eq!(fetch(&mut s), None);

    assert!(ask(&mut s));
    assert_eq!(wants(&s), vec![s.blob_id.clone()]);
    let puts = s.w.net.blob_put_count();
    let l = &mut s.w.p[LAPTOP];
    assert!(l.rt.answer_file_want(&l.ctx, &s.blob_id, Some(&s.sealed)));
    s.w.settle();
    assert_eq!(s.w.net.blob_put_count(), puts + 1);
    assert_eq!(wants(&s), Vec::<String>::new());
    // The message the phone already holds reads it: same place, same capability.
    assert_eq!(fetch(&mut s).as_deref(), Some(s.plain.as_slice()));
}

#[test]
fn nothing_is_uploaded_without_the_right_sealed_copy() {
    let mut s = sent();
    s.w.net.expire_blobs();
    let puts = s.w.net.blob_put_count();
    for answer in [None, Some(vec![0u8; s.sealed.len()]), Some(vec![1, 2, 3])] {
        let p = &s.w.p[PHONE];
        p.rt.tick(120_000);
        assert!(ask(&mut s));
        assert_eq!(wants(&s).len(), 1);
        let l = &mut s.w.p[LAPTOP];
        assert!(!l.rt.answer_file_want(&l.ctx, &s.blob_id, answer.as_deref()));
        s.w.settle();
        assert!(wants(&s).is_empty(), "the ask is finished either way");
    }
    assert_eq!(s.w.net.blob_put_count(), puts);
}

#[test]
fn a_deleted_message_is_not_put_back() {
    let mut s = sent();
    s.w.net.expire_blobs();
    assert!(ask(&mut s));
    let laptop_copy = messages(&s.w, LAPTOP)
        .into_iter()
        .find(|(text, ..)| text == "look")
        .unwrap()
        .1;
    s.w.dispatch(
        LAPTOP,
        "del",
        IntentBody::DeleteMessage {
            conversation_id: s.conv.clone(),
            message_id: laptop_copy,
        },
    );
    s.w.settle();
    let puts = s.w.net.blob_put_count();
    let l = &mut s.w.p[LAPTOP];
    assert!(!l.rt.keeps_file(&l.ctx, &s.blob_id));
    assert!(!l.rt.answer_file_want(&l.ctx, &s.blob_id, Some(&s.sealed)));
    s.w.settle();
    assert_eq!(s.w.net.blob_put_count(), puts);
}

#[test]
fn only_a_file_sent_from_another_device_of_ours_can_be_asked_for() {
    let mut s = sent();
    // The laptop sent it itself; Carol received it; neither has anyone to ask.
    for who in [LAPTOP, CAROL] {
        let id = messages(&s.w, who)
            .into_iter()
            .find(|(text, ..)| text == "look")
            .unwrap()
            .1;
        let p = &mut s.w.p[who];
        assert!(!p.rt.ask_for_file(&p.ctx, &id, 0));
    }
    let p = &mut s.w.p[PHONE];
    assert!(!p.rt.ask_for_file(&p.ctx, &s.message, 7), "no such file");
    assert!(!p.rt.ask_for_file(&p.ctx, "msg-nope", 0));
}
