// SPDX-License-Identifier: MPL-2.0
//! ADR-0368 over the relay: files and voice notes in a group, forwarding and link previews. Alice (0) made the group,
//! Bob (1) is in it.

use super::*;
use om_core::attach::{AttachError, Meta};
use om_core::host::{NetError, NetResult};

fn pair() -> (Vec<P>, Vec<u8>) {
    let net = LoopbackNetwork::default();
    let mut ps = vec![
        mk(&net, "files-alice", "Alice"),
        mk(&net, "files-bob", "Bob"),
    ];
    connect(&mut ps, 0, 1);
    let conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    (ps, conv)
}

fn prepare(p: &mut P, media_type: &str, bytes: &[u8]) -> String {
    let meta = Meta {
        media_type: media_type.into(),
        filename: Some("file".into()),
        width: None,
        height: None,
        duration_ms: media_type.starts_with("audio/").then_some(1_000),
        piece: false,
    };
    p.rt.prepare_attachment(&p.ctx, bytes, meta)
        .unwrap()
        .blob_id
}

fn file(blob_id: String) -> AttachmentInput {
    AttachmentInput {
        blob_id,
        voice_note: None,
        video_note: false,
        piece: false,
    }
}

fn send(p: &mut P, op: &str, conv: &[u8], text: &str, attachments: Vec<AttachmentInput>) {
    p.rt.dispatch(
        &p.ctx,
        op,
        IntentBody::SendAttachments {
            conversation_id: hex(conv),
            draft: Draft {
                text: text.into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
            attachments,
        },
    );
}

fn messages(p: &P, conv: &[u8]) -> Vec<GroupMsg> {
    match p.view(GroupQuery::Messages {
        conversation_id: conv.to_vec(),
    }) {
        GroupView::Messages(m) => m,
        _ => unreachable!(),
    }
}

fn flush_net(p: &mut P) {
    p.rt.flush_net(&p.ctx);
}

fn outcome(p: &P, op: &str) -> Option<OutcomeClass> {
    p.rt.outcome(&p.ctx, op)
}

fn rejected(reason: RejectReason) -> Option<OutcomeClass> {
    Some(OutcomeClass::Rejected { reason })
}

#[test]
fn several_files_and_a_voice_note_arrive_and_a_delete_drops_them_all() {
    let (mut ps, conv) = pair();
    let photo = prepare(&mut ps[0], "image/webp", b"a photo");
    let voice = prepare(&mut ps[0], "audio/ogg", b"a voice note");
    let inputs = vec![
        file(photo),
        AttachmentInput {
            blob_id: voice,
            voice_note: Some(VoiceNoteInput {
                waveform: Some("07".repeat(16)),
            }),
            video_note: false,
            piece: false,
        },
    ];
    send(&mut ps[0], "files", &conv, "both", inputs);
    assert_eq!(outcome(&ps[0], "files"), Some(OutcomeClass::PendingNetwork));
    flush_net(&mut ps[0]);
    assert_eq!(outcome(&ps[0], "files"), Some(OutcomeClass::Committed));
    drain(&mut ps, 0);

    let mut reference = String::new();
    for p in &mut ps {
        let shown = messages(p, &conv);
        let m = shown.last().unwrap();
        let (id, files) = m.attachment_view.as_ref().unwrap();
        assert_eq!(m.text, "both");
        assert!(!m.expressive_fallback, "an ordinary WebP is not a sticker");
        assert_eq!(files.len(), 2);
        let voice_note = m.presentation.as_ref().unwrap().voice_note.as_ref();
        assert_eq!(voice_note.unwrap().attachment_index, 1);
        for (i, bytes) in [&b"a photo"[..], b"a voice note"].into_iter().enumerate() {
            let opened = p.rt.fetch_attachment(&p.ctx, id, i).unwrap();
            assert_eq!(opened.plaintext, bytes);
        }
        reference = id.clone();
    }

    let message_id = messages(&ps[0], &conv).last().unwrap().id.clone();
    ps[0]
        .dob(GroupIntent::DeleteMessage {
            conversation_id: conv.clone(),
            message_id,
        })
        .unwrap();
    drain(&mut ps, 0);
    for p in &mut ps {
        assert!(messages(p, &conv).iter().all(|m| m.text != "both"));
        for i in 0..2 {
            assert_eq!(
                p.rt.fetch_attachment(&p.ctx, &reference, i).unwrap_err(),
                AttachError::NotFound
            );
        }
        let state = p.rt.core.debug_app_state(&p.ctx).unwrap();
        let kept = state["groupAttachments"][hex(&conv)].as_object();
        assert!(kept.is_none_or(|k| k.is_empty()), "no key is kept");
    }
}

#[test]
fn too_many_files_and_a_member_who_may_not_upload_are_refused() {
    let (mut ps, conv) = pair();
    let many: Vec<_> = (0..=om_core::attach::MAX_ATTACHMENTS)
        .map(|i| file(prepare(&mut ps[0], "text/plain", &[i as u8 + 1])))
        .collect();
    send(&mut ps[0], "many", &conv, "", many);
    assert_eq!(outcome(&ps[0], "many"), rejected(RejectReason::Invalid));

    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::MembersMay {
                right: room::MemberRight::Upload,
                allowed: false,
            },
            confirmed: false,
        })
        .unwrap();
    drain(&mut ps, 0);
    let doc = prepare(&mut ps[1], "text/plain", b"doc");
    send(&mut ps[1], "no-upload", &conv, "", vec![file(doc)]);
    assert_eq!(
        outcome(&ps[1], "no-upload"),
        rejected(RejectReason::Unavailable)
    );
    assert!(messages(&ps[1], &conv).is_empty());
}

#[test]
fn one_refused_upload_sends_nothing_and_leaves_no_blob_behind() {
    let (mut ps, conv) = pair();
    let one = prepare(&mut ps[0], "text/plain", b"one");
    let two = prepare(&mut ps[0], "text/plain", b"two");
    send(&mut ps[0], "half", &conv, "", vec![file(one), file(two)]);
    let p = &mut ps[0];
    let ops = p.rt.core.net_ops(&p.ctx).unwrap();
    let puts: Vec<_> = ops
        .into_iter()
        .filter(|op| matches!(op.call, om_core::host::NetCall::PutBlob { .. }))
        .collect();
    assert_eq!(puts.len(), 2);
    let stored = p.rt.net.perform(&puts[0].call);
    let step = p.rt.core.net_result(&p.ctx, puts[0].id, stored).unwrap();
    assert!(p.rt.settle(&step));
    let refused = NetResult::Err {
        error: NetError::Rejected {
            reason: RejectReason::PolicyDenied,
        },
    };
    let step = p.rt.core.net_result(&p.ctx, puts[1].id, refused).unwrap();
    assert!(p.rt.settle(&step));
    assert!(matches!(
        outcome(p, "half"),
        Some(OutcomeClass::Rejected { .. })
    ));
    flush_net(p);
    assert_eq!(p.rt.net.blob_count(), 0);
    assert!(messages(p, &conv).is_empty());
}

#[test]
fn text_is_forwarded_into_and_out_of_a_group_and_a_link_preview_goes_with_its_message() {
    let (mut ps, conv) = pair();
    let url = "https://example.org/page";
    let alice = &mut ps[0];
    alice.rt.dispatch(
        &alice.ctx,
        "link",
        IntentBody::SendMessageWithLinkPreview {
            conversation_id: hex(&conv),
            draft: Draft {
                text: format!("see {url}"),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
            mentions: vec![],
            link_preview: LinkPreviewInput {
                url: url.into(),
                title: "A page".into(),
                description: None,
            },
        },
    );
    assert_eq!(outcome(&ps[0], "link"), Some(OutcomeClass::Committed));
    drain(&mut ps, 0);
    let got = messages(&ps[1], &conv).pop().unwrap();
    assert!(got.attachment_view.is_none());
    let card = got.presentation.unwrap().link_preview.unwrap();
    assert_eq!(
        (card.title.as_str(), card.host.as_str()),
        ("A page", "example.org")
    );

    // Out of the group: text alone, but a message with a card is not text alone.
    let direct = ps[1].rels[&0].clone();
    let forward = |p: &mut P, op, from: &str, message_id: &str, to: &str| {
        p.rt.dispatch(
            &p.ctx,
            op,
            IntentBody::ForwardMessage {
                source_conversation_id: from.into(),
                message_id: message_id.into(),
                conversation_id: to.into(),
                attachments: vec![],
                marked: false,
            },
        );
    };
    forward(&mut ps[1], "card", &hex(&conv), &got.id, &direct);
    assert_eq!(outcome(&ps[1], "card"), rejected(RejectReason::Invalid));
    ps[0]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "plain".into(),
        })
        .unwrap();
    drain(&mut ps, 0);
    let plain = messages(&ps[1], &conv).pop().unwrap().id;
    forward(&mut ps[1], "out", &hex(&conv), &plain, &direct);
    assert!(!matches!(
        outcome(&ps[1], "out"),
        Some(OutcomeClass::Rejected { .. })
    ));
    // Into the group, from a group.
    forward(&mut ps[1], "in", &hex(&conv), &plain, &hex(&conv));
    assert_eq!(outcome(&ps[1], "in"), Some(OutcomeClass::Committed));
    drain(&mut ps, 1);
    assert_eq!(messages(&ps[0], &conv).last().unwrap().text, "plain");
}

#[test]
fn a_marked_forward_into_a_group_says_so_with_and_without_files() {
    let (mut ps, conv) = pair();
    let photo = prepare(&mut ps[0], "image/png", b"a photo");
    send(&mut ps[0], "files", &conv, "look", vec![file(photo)]);
    flush_net(&mut ps[0]);
    drain(&mut ps, 0);
    ps[0]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "plain".into(),
        })
        .unwrap();
    drain(&mut ps, 0);
    let all = messages(&ps[1], &conv);
    let plain = all.last().unwrap().id.clone();
    let got = all[all.len() - 2].clone();
    let (reference, _) = got.attachment_view.clone().unwrap();
    let bob = &mut ps[1];
    let copy = bob
        .rt
        .prepare_forward(&bob.ctx, &hex(&conv), &got.id, &reference, 0)
        .unwrap()
        .blob_id;
    for (op, id, attachments) in [("t", plain, vec![]), ("f", got.id, vec![copy])] {
        bob.rt.dispatch(
            &bob.ctx,
            op,
            IntentBody::ForwardMessage {
                source_conversation_id: hex(&conv),
                message_id: id,
                conversation_id: hex(&conv),
                attachments,
                marked: true,
            },
        );
        flush_net(bob);
    }
    drain(&mut ps, 1);
    let seen = messages(&ps[0], &conv);
    for m in &seen[seen.len() - 2..] {
        assert!(
            m.presentation.as_ref().is_some_and(|p| p.forwarded),
            "{}",
            m.text
        );
    }
    // An edit ends the mark: the words are no longer the forwarded ones.
    let mine = messages(&ps[1], &conv);
    let text_copy = mine[mine.len() - 2].id.clone();
    ps[1]
        .dob(GroupIntent::EditMessage {
            conversation_id: conv.clone(),
            message_id: text_copy.clone(),
            text: "my own words now".into(),
        })
        .unwrap();
    drain(&mut ps, 1);
    for (i, p) in ps[..2].iter().enumerate() {
        let m = messages(p, &conv)
            .into_iter()
            .find(|m| m.id == text_copy)
            .unwrap();
        assert_eq!(m.text, "my own words now", "device {i}");
        assert!(!m.presentation.is_some_and(|p| p.forwarded));
    }
}

#[test]
fn a_groups_file_is_forwarded_sealed_again_into_a_chat_and_back_into_the_group() {
    let (mut ps, conv) = pair();
    let photo = prepare(&mut ps[0], "image/png", b"a photo");
    send(&mut ps[0], "files", &conv, "look", vec![file(photo)]);
    flush_net(&mut ps[0]);
    drain(&mut ps, 0);
    let got = messages(&ps[1], &conv).pop().unwrap();
    let (reference, files) = got.attachment_view.unwrap();
    let direct = ps[1].rels[&0].clone();
    for (op, to) in [("to-chat", direct), ("to-group", hex(&conv))] {
        let bob = &mut ps[1];
        let copy = bob
            .rt
            .prepare_forward(&bob.ctx, &hex(&conv), &got.id, &reference, 0)
            .unwrap()
            .blob_id;
        assert_ne!(copy, files[0].blob_id);
        bob.rt.dispatch(
            &bob.ctx,
            op,
            IntentBody::ForwardMessage {
                source_conversation_id: hex(&conv),
                message_id: got.id.clone(),
                conversation_id: to,
                attachments: vec![copy],
                marked: false,
            },
        );
        flush_net(bob);
        let got = outcome(bob, op);
        assert!(!matches!(got, Some(OutcomeClass::Rejected { .. })), "{op}");
    }
    drain(&mut ps, 1);
    let back = messages(&ps[0], &conv).pop().unwrap();
    assert_eq!(back.text, "look");
    assert!(!back.presentation.as_ref().is_some_and(|p| p.forwarded));
    let (id, _) = back.attachment_view.unwrap();
    let alice = &mut ps[0];
    let opened = alice.rt.fetch_attachment(&alice.ctx, &id, 0);
    assert_eq!(opened.unwrap().plaintext, b"a photo");

    // "Delete for me" in a group: gone from this device alone.
    let before = messages(&ps[1], &conv).len();
    let theirs = messages(&ps[1], &conv)[0].id.clone();
    let bob = &mut ps[1];
    bob.rt.dispatch(
        &bob.ctx,
        "drop",
        IntentBody::DeleteForMe {
            conversation_id: hex(&conv),
            message_ids: vec![theirs],
        },
    );
    assert_eq!(outcome(&ps[1], "drop"), Some(OutcomeClass::Committed));
    let shown = |p: &P| messages(p, &conv).iter().filter(|m| !m.deleted).count();
    assert_eq!(shown(&ps[1]), before - 1);
    assert_eq!(shown(&ps[0]), before);
}

/// ADR-0404: each member opens a view-once file once; its sender never.
#[test]
fn a_view_once_photo_is_opened_once_by_a_member_and_never_by_its_sender() {
    let (mut ps, conv) = pair();
    let photo = prepare(&mut ps[0], "image/png", b"seen once");
    let (alice, bob) = (ps[0].ctx.clone(), ps[1].ctx.clone());
    ps[0].rt.dispatch(
        &alice,
        "once",
        IntentBody::SendViewOnce {
            conversation_id: hex(&conv),
            attachments: vec![file(photo)],
        },
    );
    flush_net(&mut ps[0]);
    assert_eq!(outcome(&ps[0], "once"), Some(OutcomeClass::Committed));
    drain(&mut ps, 0);

    let sent = messages(&ps[0], &conv).pop().unwrap();
    assert!(
        sent.attachment_view.is_none(),
        "the sender is shown no file"
    );
    assert!(!sent.view_once_view.unwrap().opened);
    let got = messages(&ps[1], &conv).pop().unwrap();
    assert!(!got.view_once_view.as_ref().unwrap().opened);
    let reference = got.attachment_view.unwrap().0;
    assert_eq!(
        ps[0]
            .rt
            .fetch_attachment(&alice, &reference, 0)
            .unwrap_err(),
        AttachError::NotFound
    );
    let opened = ps[1].rt.fetch_attachment(&bob, &reference, 0).unwrap();
    assert_eq!(opened.plaintext, b"seen once");

    for (op, expected) in [
        ("open", OutcomeClass::Committed),
        (
            "again",
            OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            },
        ),
    ] {
        ps[1].rt.dispatch(
            &bob,
            op,
            IntentBody::ConsumeViewOnce {
                conversation_id: hex(&conv),
                message_id: reference.clone(),
            },
        );
        assert_eq!(outcome(&ps[1], op), Some(expected));
    }
    let after = messages(&ps[1], &conv).pop().unwrap();
    assert!(after.view_once_view.unwrap().opened && after.attachment_view.is_none());
    assert_eq!(
        ps[1].rt.fetch_attachment(&bob, &reference, 0).unwrap_err(),
        AttachError::NotFound
    );
    let state = ps[1].rt.core.debug_app_state(&ps[1].ctx).unwrap();
    let kept = state["groupAttachments"][hex(&conv)].as_object();
    assert!(kept.is_none_or(|k| k.is_empty()), "no key is kept");
}

/// ADR-0414: a group takes `SendMessage`, so a release from the device's schedule repeats safely: the same operation id
/// makes one message, and only the sender's own copy says it came from the schedule (ADR-0408).
#[test]
fn a_scheduled_send_into_a_group_is_made_once_and_marked_for_its_sender() {
    let (mut ps, conv) = pair();
    for _ in 0..2 {
        let alice = &mut ps[0];
        alice.rt.dispatch(
            &alice.ctx,
            "sched:one:0",
            IntentBody::SendMessage {
                conversation_id: hex(&conv),
                draft: Draft {
                    text: "see you at *eight*".into(),
                    reply_to: None,
                    topic_id: None,
                    thread_root_id: None,
                },
            },
        );
        assert_eq!(
            outcome(&ps[0], "sched:one:0"),
            Some(OutcomeClass::Committed)
        );
        drain(&mut ps, 0);
    }
    for (i, mine) in [(0, true), (1, false)] {
        let all = messages(&ps[i], &conv);
        let sent: Vec<_> = all
            .iter()
            .filter(|m| m.text == "see you at *eight*")
            .collect();
        assert_eq!(sent.len(), 1, "one message on device {i}");
        assert_eq!(sent[0].scheduled, mine);
    }
}

/// ADR-0418: a scheduled message keeps the topic it was written in and the members it names; someone who is no longer
/// in the group is not named, and the words still go.
#[test]
fn a_scheduled_send_keeps_its_topic_and_the_members_still_there() {
    let (mut ps, conv) = pair();
    ps[0]
        .dob(GroupIntent::CreateTopic {
            conversation_id: conv.clone(),
            title: "Trip".into(),
        })
        .unwrap();
    drain(&mut ps, 0);
    let GroupView::Topics(topics) = ps[0].view(GroupQuery::Topics {
        conversation_id: conv.clone(),
    }) else {
        unreachable!()
    };
    let bob = ps[0]
        .detail(&conv)
        .people
        .into_iter()
        .find(|p| !p.you)
        .unwrap()
        .account;
    let gone = "ab".repeat(32);
    let text = "@Bob and @Cy, eight";
    let mentions = vec![
        MentionInput {
            start: 0,
            end: 4,
            account_id: bob.clone(),
        },
        MentionInput {
            start: 9,
            end: 12,
            account_id: gone,
        },
    ];
    let alice = &mut ps[0];
    alice.rt.dispatch(
        &alice.ctx,
        "sched:two:0",
        IntentBody::SendMessageMentioning {
            conversation_id: hex(&conv),
            draft: Draft {
                text: text.into(),
                reply_to: None,
                thread_root_id: None,
                topic_id: Some(topics[0].id.clone()),
            },
            mentions,
        },
    );
    assert_eq!(
        outcome(&ps[0], "sched:two:0"),
        Some(OutcomeClass::Committed)
    );
    drain(&mut ps, 0);
    for i in [0, 1] {
        let all = messages(&ps[i], &conv);
        let sent = all.iter().find(|m| m.text == text).unwrap();
        assert_eq!(sent.topic.as_deref(), Some(topics[0].id.as_str()));
        let named: Vec<_> = sent.mentions.iter().map(|m| m.account.clone()).collect();
        assert_eq!(named, std::slice::from_ref(&bob), "device {i}");
    }
}

/// A reply thread (`thread_root_event_id`, ADR-0426): every member sees which message it belongs to, a quote inside it
/// stays in it, a thread has one level, and one that names a message that is not
/// here is refused.
#[test]
fn a_reply_thread_reaches_every_member() {
    let mut ps = trio();
    let conv = join_all(&mut ps, 0, &[1], room::RECOMMENDED);
    drain(&mut ps, 0);
    let send =
        |ps: &mut [P], i: usize, op: &str, text: &str, root: Option<&str>, to: Option<&str>| {
            let p = &mut ps[i];
            p.rt.dispatch(
                &p.ctx,
                op,
                IntentBody::SendMessage {
                    conversation_id: hex(&conv),
                    draft: Draft {
                        text: text.into(),
                        reply_to: to.map(str::to_owned),
                        topic_id: None,
                        thread_root_id: root.map(str::to_owned),
                    },
                },
            );
            let done = outcome(p, op);
            drain(ps, i);
            done
        };
    let id = |ps: &[P], text: &str| {
        messages(&ps[0], &conv)
            .iter()
            .find(|m| m.text == text)
            .unwrap()
            .id
            .clone()
    };
    let ok = Some(OutcomeClass::Committed);
    assert_eq!(send(&mut ps, 0, "t:0", "dinner?", None, None), ok);
    let root = id(&ps, "dinner?");
    assert_ne!(
        send(&mut ps, 1, "t:x", "x", Some(&"00".repeat(16)), None),
        ok
    );
    assert_eq!(send(&mut ps, 1, "t:1", "yes", Some(&root), None), ok);
    let first = id(&ps, "yes");
    assert_eq!(send(&mut ps, 0, "t:2", "good", Some(&first), None), ok);
    assert_eq!(send(&mut ps, 1, "t:3", "see you", None, Some(&first)), ok);
    for i in [0, 1] {
        let all = messages(&ps[i], &conv);
        assert!(all.iter().all(|m| m.text != "x"));
        let of = |text: &str| {
            all.iter()
                .find(|m| m.text == text)
                .unwrap()
                .thread_root
                .clone()
        };
        assert_eq!(of("dinner?"), None);
        for text in ["yes", "good", "see you"] {
            assert_eq!(of(text).as_deref(), Some(root.as_str()), "device {i}");
        }
    }
}

/// ADR-0442: in a group a forward names a contact by their own name, and not once they ask not to be named. The ask
/// travels with a text message of theirs, which holds no file.
#[test]
fn a_forward_from_a_group_names_the_author_until_they_ask_not_to_be() {
    let (mut ps, conv) = pair();
    let send = |ps: &mut [P], text: &str| {
        ps[0]
            .dob(GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: text.into(),
            })
            .unwrap();
        drain(ps, 0);
    };
    let pass_on = |ps: &mut [P], op: &str| {
        let message_id = messages(&ps[1], &conv).pop().unwrap().id;
        let bob = &mut ps[1];
        bob.rt.dispatch(
            &bob.ctx,
            op,
            IntentBody::ForwardMessage {
                source_conversation_id: hex(&conv),
                message_id,
                conversation_id: hex(&conv),
                attachments: vec![],
                marked: true,
            },
        );
        flush_net(bob);
        drain(ps, 1);
        messages(&ps[0], &conv).pop().unwrap().presentation.unwrap()
    };
    send(&mut ps, "news");
    let shown = pass_on(&mut ps, "named");
    assert!(shown.forwarded);
    assert!(shown.forwarded_from.is_some(), "the author's own name");

    let alice = &mut ps[0];
    alice.rt.dispatch(
        &alice.ctx,
        "off",
        IntentBody::SetSynced {
            changes: vec![SyncedChange {
                key: SyncedKey::Forwarding {
                    name: "allowMyName".into(),
                },
                value: Some("off".into()),
                base: None,
            }],
        },
    );
    send(&mut ps, "quietly");
    let shown = pass_on(&mut ps, "unnamed");
    assert!(shown.forwarded);
    assert_eq!(shown.forwarded_from, None);
}
