// SPDX-License-Identifier: MPL-2.0
//! ADR-0407: a file sent from one of the account's devices, asked for again by another once the Beacon dropped it.

mod common;

use common::linked_world::{CAROL, LAPTOP, PHONE, TABLET, World};
use om_core::api::*;
use om_core::attach::Meta;
use om_core::host::{KeptPool, NetCall, NetResult};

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
                thread_root_id: None,
            },
            attachments: vec![AttachmentInput {
                blob_id: blob_id.clone(),
                voice_note: None,
                video_note: false,
                piece: false,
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
    // The laptop sent it itself; Carol received it and has no other device; neither has anyone to ask.
    for who in [LAPTOP, CAROL] {
        let id = messages(&s.w, who)
            .into_iter()
            .find(|(text, ..)| text == "look")
            .unwrap()
            .1;
        let p = &mut s.w.p[who];
        assert!(!p.rt.ask_for_file(&p.ctx, &id, 0));
    }
    // Carol has one device: nothing is kept for it to ask for, but a photo on the screen is (ADR-0473).
    let p = &mut s.w.p[CAROL];
    assert_eq!(p.rt.kept_pool(&p.ctx, &s.blob_id), None);
    assert_eq!(
        p.rt.shown_pool(&p.ctx, &s.blob_id),
        Some(KeptPool::Received)
    );
    let p = &mut s.w.p[PHONE];
    assert!(!p.rt.ask_for_file(&p.ctx, &s.message, 7), "no such file");
    assert!(!p.rt.ask_for_file(&p.ctx, "msg-nope", 0));
}

// ADR-0416: a file received from someone else, supplied by another of the person's devices through their own Beacon.

struct Got {
    w: World,
    /// The laptop's and the phone's chats with Carol, Carol's own, and each device's copy of her message.
    laptop_conv: String,
    carol_conv: String,
    carol_message: String,
    laptop_message: String,
    phone_message: String,
    blob_id: String,
    sealed: Vec<u8>,
    plain: Vec<u8>,
}

/// Carol sends a photo to an account with a laptop and a phone (and a tablet when asked). The phone has opened it.
fn received(label: &str, tablet: bool) -> Got {
    let mut w = World::new(label);
    w.link(PHONE);
    if tablet {
        w.link(TABLET);
    }
    let (laptop_conv, carol_conv) = w.meet(LAPTOP, CAROL);
    w.settle();
    let plain: Vec<u8> = (0..4000).map(|i| (i * 37 % 241) as u8).collect();
    let c = &mut w.p[CAROL];
    let prep =
        c.rt.prepare_attachment(
            &c.ctx,
            &plain,
            Meta {
                media_type: "image/png".into(),
                filename: Some("beach.png".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let (blob_id, sealed) = (prep.blob_id.clone(), prep.ciphertext.clone());
    w.dispatch(
        CAROL,
        "send-photo",
        IntentBody::SendAttachments {
            conversation_id: carol_conv.clone(),
            draft: Draft {
                text: "from the beach".into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
            attachments: vec![AttachmentInput {
                blob_id: blob_id.clone(),
                voice_note: None,
                video_note: false,
                piece: false,
            }],
        },
    );
    w.settle();
    w.settle();
    let id = |w: &World, who| {
        messages(w, who)
            .into_iter()
            .find(|(text, ..)| text == "from the beach")
            .expect("holds Carol's message")
            .1
    };
    let (carol_message, laptop_message, phone_message) =
        (id(&w, CAROL), id(&w, LAPTOP), id(&w, PHONE));
    let mut g = Got {
        w,
        laptop_conv,
        carol_conv,
        carol_message,
        laptop_message,
        phone_message,
        blob_id,
        sealed,
        plain,
    };
    let opened = open(&mut g, PHONE);
    assert_eq!(opened.as_deref(), Some(g.plain.as_slice()));
    let p = &mut g.w.p[PHONE];
    assert_eq!(p.rt.kept_pool(&p.ctx, &g.blob_id), Some(KeptPool::Received));
    g
}

fn message_of(g: &Got, who: usize) -> String {
    match who {
        PHONE => g.phone_message.clone(),
        _ => g.laptop_message.clone(),
    }
}

fn open(g: &mut Got, who: usize) -> Option<Vec<u8>> {
    let message = message_of(g, who);
    let p = &mut g.w.p[who];
    let call = p.rt.core.attachment_fetch(&p.ctx, &message, 0).unwrap();
    match g.w.net.perform(&call) {
        NetResult::Bytes { bytes } => Some(
            p.rt.core
                .open_attachment(&p.ctx, &message, 0, &bytes)
                .unwrap()
                .plaintext,
        ),
        _ => None,
    }
}

fn places(g: &Got, who: usize) -> Vec<String> {
    let p = &g.w.p[who];
    match p
        .rt
        .core
        .attachment_fetch(&p.ctx, &message_of(g, who), 0)
        .unwrap()
    {
        NetCall::GetBlob { locations, .. } => locations,
        other => panic!("{other:?}"),
    }
}

fn laptop_asks(g: &mut Got) -> bool {
    let l = &mut g.w.p[LAPTOP];
    let asked = l.rt.ask_for_file(&l.ctx, &g.laptop_message, 0);
    g.w.settle();
    asked
}

fn phone_wants(g: &Got) -> Vec<String> {
    let p = &g.w.p[PHONE];
    p.rt.core.file_wants(&p.ctx).unwrap()
}

fn phone_answers(g: &mut Got) -> bool {
    let p = &mut g.w.p[PHONE];
    let queued = p.rt.answer_file_want(&p.ctx, &g.blob_id, Some(&g.sealed));
    g.w.settle();
    queued
}

#[test]
fn a_received_file_comes_back_through_our_own_beacon() {
    let mut g = received("got-back", true);
    let theirs = places(&g, LAPTOP);
    g.w.net.expire_blobs();
    assert_eq!(open(&mut g, LAPTOP), None);

    assert!(laptop_asks(&mut g));
    assert_eq!(phone_wants(&g), vec![g.blob_id.clone()]);
    assert!(phone_answers(&mut g));
    assert_eq!(g.w.net.blob_count(), 1);
    // The very same sealed bytes, in a place of our own; the message's digest still decides.
    assert_eq!(g.w.net.blob_ciphertexts(), vec![g.sealed.clone()]);
    assert_ne!(places(&g, LAPTOP), theirs);
    let opened = open(&mut g, LAPTOP);
    assert_eq!(opened.as_deref(), Some(g.plain.as_slice()));
    // A device that did not ask takes nothing from the note.
    let t = &g.w.p[TABLET];
    let tablet_message = messages(&g.w, TABLET)
        .into_iter()
        .find(|(text, ..)| text == "from the beach")
        .unwrap()
        .1;
    let NetCall::GetBlob { locations, .. } =
        t.rt.core
            .attachment_fetch(&t.ctx, &tablet_message, 0)
            .unwrap()
    else {
        panic!("no fetch");
    };
    assert_eq!(locations, theirs);

    // Our own copy runs out too: the laptop forgets it, asks again, and the phone puts it in the same place.
    let ours = places(&g, LAPTOP);
    g.w.net.expire_blobs();
    assert_eq!(open(&mut g, LAPTOP), None);
    g.w.p[LAPTOP].rt.tick(120_000);
    assert!(laptop_asks(&mut g));
    assert_eq!(places(&g, LAPTOP), theirs);
    assert!(phone_answers(&mut g));
    assert_eq!(places(&g, LAPTOP), ours);
    let again = open(&mut g, LAPTOP);
    assert_eq!(again.as_deref(), Some(g.plain.as_slice()));
}

#[test]
fn a_received_file_deleted_by_its_sender_is_dropped_everywhere_we_put_it() {
    let mut g = received("got-deleted", false);
    g.w.net.expire_blobs();
    assert!(laptop_asks(&mut g));
    assert!(phone_answers(&mut g));
    assert_eq!(g.w.net.blob_count(), 1);
    g.w.dispatch(
        CAROL,
        "del",
        IntentBody::DeleteMessage {
            conversation_id: g.carol_conv.clone(),
            message_id: g.carol_message.clone(),
        },
    );
    g.w.settle();
    g.w.settle();
    let kept = vec![g.blob_id.clone()];
    let p = &mut g.w.p[PHONE];
    assert_eq!(p.rt.kept_pool(&p.ctx, &g.blob_id), None);
    assert_eq!(p.rt.sweep_kept_files(&p.ctx, &kept), kept);
    g.w.settle();
    assert_eq!(g.w.net.blob_count(), 0, "our copy is deleted");
    assert!(!laptop_asks(&mut g));
}

#[test]
fn a_received_file_deleted_for_me_is_dropped_with_our_copy_of_it() {
    let mut g = received("got-deleted-for-me", false);
    g.w.net.expire_blobs();
    assert!(laptop_asks(&mut g));
    assert!(phone_answers(&mut g));
    let conversation_id = {
        let p = &mut g.w.p[PHONE];
        p.rt.query::<Vec<ConversationSummary>>(Query::GetConversationList { ctx: p.ctx.clone() })[0]
            .id
            .clone()
    };
    let message_ids = vec![g.phone_message.clone()];
    g.w.dispatch(
        PHONE,
        "drop",
        IntentBody::DeleteForMe {
            conversation_id,
            message_ids,
        },
    );
    g.w.settle();
    let kept = vec![g.blob_id.clone()];
    let p = &mut g.w.p[PHONE];
    assert_eq!(p.rt.kept_pool(&p.ctx, &g.blob_id), None);
    assert_eq!(p.rt.sweep_kept_files(&p.ctx, &kept), kept);
    g.w.settle();
    assert_eq!(g.w.net.blob_count(), 0, "our copy is deleted");
}

#[test]
fn a_shown_file_is_not_swept() {
    let mut g = received("got-shown", false);
    let p = &mut g.w.p[PHONE];
    let kept = vec![g.blob_id.clone(), "00".repeat(32)];
    assert_eq!(p.rt.sweep_kept_files(&p.ctx, &kept), vec!["00".repeat(32)]);
}

#[test]
fn nothing_from_a_blocked_person_is_put_on_our_beacon() {
    let mut g = received("got-blocked", false);
    g.w.net.expire_blobs();
    assert!(laptop_asks(&mut g));
    let p = &mut g.w.p[PHONE];
    let person_id = p
        .rt
        .query::<Vec<ConversationSummary>>(Query::GetConversationList { ctx: p.ctx.clone() })[0]
        .person_id
        .clone();
    let confirmation = common::confirmation(&mut p.rt, &p.ctx, "BlockPerson", &person_id);
    g.w.dispatch(
        PHONE,
        "block",
        IntentBody::BlockPerson {
            person_id,
            scope: BlockScope::Local,
            confirmation,
        },
    );
    g.w.settle();
    let puts = g.w.net.blob_put_count();
    assert!(!phone_answers(&mut g));
    assert_eq!(g.w.net.blob_put_count(), puts);
    assert!(g.laptop_conv != g.carol_conv);
}

#[test]
fn a_wrong_copy_of_a_received_file_is_not_uploaded() {
    let mut g = received("got-wrong", false);
    g.w.net.expire_blobs();
    assert!(laptop_asks(&mut g));
    let puts = g.w.net.blob_put_count();
    let p = &mut g.w.p[PHONE];
    assert!(
        !p.rt
            .answer_file_want(&p.ctx, &g.blob_id, Some(&vec![0; g.sealed.len()]))
    );
    g.w.settle();
    assert_eq!(g.w.net.blob_put_count(), puts);
}
