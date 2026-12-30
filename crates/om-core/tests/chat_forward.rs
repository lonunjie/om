// SPDX-License-Identifier: MPL-2.0
//! Forwarding a message into another chat (MESSENGER_BASELINE_V1 "Forwarding and provenance", EVENT_MODEL "Forwarding is
//! new authorship"): a new message authored by the forwarder with the source's words and files; no reply link, no mention
//! set and nothing naming the source chat travels. Files are sealed again for the new message (ADR-0410).

mod common;

use om_core::api::*;
use om_core::attach::{AttachError, Meta};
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
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
    settle(&mut alice, &mut bob, &mut carol);
    let first_b = parts(&timeline(&bob, &b, &ba)[0]).0;
    let alice_account = {
        let v: ConversationView = alice.query(Query::GetConversationView {
            ctx: a.clone(),
            conversation_id: ab.clone(),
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
                topic_id: None,
                thread_root_id: None,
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
            source_conversation_id: ab.clone(),
            message_id: src.clone(),
            conversation_id: ac.clone(),
            attachments: vec![],
            marked: false,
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

fn from(i: &TimelineItem) -> Option<String> {
    match i {
        TimelineItem::Incoming { presentation, .. }
        | TimelineItem::Outgoing { presentation, .. } => {
            presentation.as_ref().and_then(|p| p.forwarded_from.clone())
        }
    }
}

fn say(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str, conv: &str, text: &str) {
    rt.dispatch(
        ctx,
        op,
        IntentBody::SendMessage {
            conversation_id: conv.into(),
            draft: Draft {
                text: text.into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
}

/// Forward the newest message of `source` into `to`, saying whose it is.
fn pass_on(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str, source: &str, to: &str) {
    let message_id = parts(timeline(rt, ctx, source).last().unwrap()).0;
    rt.dispatch(
        ctx,
        op,
        IntentBody::ForwardMessage {
            source_conversation_id: source.into(),
            message_id,
            conversation_id: to.into(),
            attachments: vec![],
            marked: true,
        },
    );
}

fn choose(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str, value: &str) {
    rt.dispatch(
        ctx,
        op,
        IntentBody::SetSynced {
            changes: vec![SyncedChange {
                key: SyncedKey::Forwarding {
                    name: "allowMyName".into(),
                },
                value: Some(value.into()),
                base: None,
            }],
        },
    );
}

#[test]
fn a_forward_names_the_first_author_unless_they_asked_not_to_be_named() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let mut carol = Runtime::new("carol", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let c = common::create_profile(&mut carol, "p-c", "Carol");
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");
    let (ac, ca) = connect(&mut alice, &a, &mut carol, &c, "ac");
    let (bc, cb) = connect(&mut bob, &b, &mut carol, &c, "bc");
    macro_rules! settle {
        () => {
            settle_all(&mut [(&mut alice, &a), (&mut bob, &b), (&mut carol, &c)])
        };
    }
    // Alice calls Bob something else; a forward still says the name Bob chose.
    alice.dispatch(
        &a,
        "nick",
        IntentBody::SetContactNickname {
            conversation_id: ab.clone(),
            nickname: Some("Bobby".into()),
        },
    );
    say(&mut bob, &b, "m1", &ba, "news");
    settle!();
    pass_on(&mut alice, &a, "f1", &ab, &ac);
    settle!();
    let got = timeline(&carol, &c, &ca);
    assert_eq!(from(got.last().unwrap()).as_deref(), Some("Bob"));

    // Carol passes it on: Bob stays the one named, never Alice.
    pass_on(&mut carol, &c, "f2", &ca, &cb);
    settle!();
    assert_eq!(
        from(timeline(&bob, &b, &bc).last().unwrap()).as_deref(),
        Some("Bob")
    );

    // One's own message says one's own name.
    say(&mut alice, &a, "m2", &ab, "mine");
    settle!();
    pass_on(&mut alice, &a, "f3", &ab, &ac);
    settle!();
    assert_eq!(
        from(timeline(&carol, &c, &ca).last().unwrap()).as_deref(),
        Some("Alice")
    );

    // Bob asks not to be named. A message of his from then on says so, and his latest ask covers what he sent before.
    choose(&mut bob, &b, "off", "off");
    let first = parts(&timeline(&alice, &a, &ab)[0]).0;
    say(&mut bob, &b, "m3", &ba, "quietly");
    settle!();
    pass_on(&mut alice, &a, "f4", &ab, &ac);
    alice.dispatch(
        &a,
        "f5",
        IntentBody::ForwardMessage {
            source_conversation_id: ab.clone(),
            message_id: first,
            conversation_id: ac.clone(),
            attachments: vec![],
            marked: true,
        },
    );
    settle!();
    let got = timeline(&carol, &c, &ca);
    for item in &got[got.len() - 2..] {
        assert!(marked(item), "still says it was forwarded");
        assert_eq!(from(item), None);
    }
    // Passing on an unnamed forward does not name the one in between.
    pass_on(&mut carol, &c, "f6", &ca, &cb);
    settle!();
    let last = timeline(&bob, &b, &bc);
    assert!(marked(last.last().unwrap()));
    assert_eq!(from(last.last().unwrap()), None);

    // Bob's own forwards of his words say no name either while the choice is off, and do again once it is on.
    pass_on(&mut bob, &b, "f7", &ba, &bc);
    settle!();
    assert_eq!(from(timeline(&carol, &c, &cb).last().unwrap()), None);
    choose(&mut bob, &b, "on", "on");
    pass_on(&mut bob, &b, "f8", &ba, &bc);
    settle!();
    assert_eq!(
        from(timeline(&carol, &c, &cb).last().unwrap()).as_deref(),
        Some("Bob")
    );
}

fn marked(i: &TimelineItem) -> bool {
    match i {
        TimelineItem::Incoming { presentation, .. }
        | TimelineItem::Outgoing { presentation, .. } => {
            presentation.as_ref().is_some_and(|p| p.forwarded)
        }
    }
}

#[test]
fn a_forward_says_so_only_when_chosen_and_an_edit_ends_it() {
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
            conversation_id: ab.clone(),
            draft: Draft {
                text: "hello".into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let src = parts(&timeline(&alice, &a, &ab)[0]).0;
    let forward = |message_id: &str, marked: bool| IntentBody::ForwardMessage {
        source_conversation_id: ab.clone(),
        message_id: message_id.into(),
        conversation_id: ab.clone(),
        attachments: vec![],
        marked,
    };
    alice.dispatch(&a, "f1", forward(&src, true));
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    for items in [timeline(&alice, &a, &ab), timeline(&bob, &b, &ba)] {
        assert!(!marked(&items[0]), "the source says nothing");
        assert!(marked(&items[1]));
    }
    // Forwarding the marked one again without choosing the mark leaves it off.
    let copy = parts(&timeline(&alice, &a, &ab)[1]).0;
    alice.dispatch(&a, "f2", forward(&copy, false));
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert!(!marked(&timeline(&bob, &b, &ba)[2]));
    alice.dispatch(
        &a,
        "e",
        IntentBody::EditMessage {
            conversation_id: ab.clone(),
            message_id: copy,
            text: "my own words now".into(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    for items in [timeline(&alice, &a, &ab), timeline(&bob, &b, &ba)] {
        assert!(!marked(&items[1]), "edited words were not forwarded");
    }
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
            conversation_id: ab.clone(),
            draft: Draft {
                text: "hello".into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let src = parts(&timeline(&alice, &a, &ab)[0]).0;
    alice.dispatch(
        &a,
        "f1",
        IntentBody::ForwardMessage {
            source_conversation_id: ab.clone(),
            message_id: "msg-00".into(),
            conversation_id: ab.clone(),
            attachments: vec![],
            marked: false,
        },
    );
    alice.dispatch(
        &a,
        "f2",
        IntentBody::ForwardMessage {
            source_conversation_id: ab.clone(),
            message_id: src,
            conversation_id: "conv-nope".into(),
            attachments: vec![],
            marked: false,
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    assert_eq!(timeline(&alice, &a, &ab).len(), 1);
    assert_eq!(timeline(&bob, &b, &ba).len(), 1);
}

fn files_of(i: &TimelineItem) -> (String, Vec<AttachmentView>, Option<PresentationView>) {
    match i {
        TimelineItem::Incoming {
            message_id,
            attachments,
            presentation,
            ..
        }
        | TimelineItem::Outgoing {
            message_id,
            attachments,
            presentation,
            ..
        } => (
            message_id.clone(),
            attachments.clone(),
            presentation.clone(),
        ),
    }
}

fn file(rt: &mut Runtime, ctx: &ProfileExecutionContext, media_type: &str, n: u8) -> String {
    let meta = Meta {
        media_type: media_type.into(),
        filename: Some(format!("f{n}")),
        duration_ms: media_type.starts_with("audio/").then_some(1500),
        ..Default::default()
    };
    let bytes = vec![n; 3000];
    rt.prepare_attachment(ctx, &bytes, meta).unwrap().blob_id
}

#[test]
fn a_forward_with_files_seals_each_again_and_takes_no_other_file() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let mut carol = Runtime::new("carol", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let b = common::create_profile(&mut bob, "p-b", "Bob");
    let c = common::create_profile(&mut carol, "p-c", "Carol");
    let (ab, ba) = connect(&mut alice, &a, &mut bob, &b, "ab");
    let (ac, ca) = connect(&mut alice, &a, &mut carol, &c, "ac");

    let voice = file(&mut bob, &b, "audio/ogg", 1);
    let doc = file(&mut bob, &b, "application/pdf", 2);
    bob.dispatch(
        &b,
        "s",
        IntentBody::SendAttachments {
            conversation_id: ba.clone(),
            draft: Draft {
                text: "two files".into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
            attachments: vec![
                AttachmentInput {
                    blob_id: voice,
                    voice_note: Some(VoiceNoteInput {
                        waveform: Some("07".repeat(32)),
                    }),
                    video_note: false,
                    piece: false,
                },
                AttachmentInput {
                    blob_id: doc,
                    voice_note: None,
                    video_note: false,
                    piece: false,
                },
            ],
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b), (&mut carol, &c)]);
    let (src, source_files, source_shown) = files_of(&timeline(&alice, &a, &ab)[0]);
    assert_eq!(source_files.len(), 2);

    let forward = |attachments: Vec<String>| IntentBody::ForwardMessage {
        source_conversation_id: ab.clone(),
        message_id: src.clone(),
        conversation_id: ac.clone(),
        attachments,
        marked: false,
    };
    let rejected =
        |rt: &Runtime, op: &str| matches!(rt.outcome(&a, op), Some(OutcomeClass::Rejected { .. }));
    // No copies, one copy, the two in the wrong order, and a file that is not a copy are all refused.
    let first = alice
        .prepare_forward(&a, &ab, &src, &src, 0)
        .unwrap()
        .blob_id;
    let second = alice
        .prepare_forward(&a, &ab, &src, &src, 1)
        .unwrap()
        .blob_id;
    let other = file(&mut alice, &a, "application/pdf", 9);
    for (op, copies) in [
        ("none", vec![]),
        ("one", vec![first.clone()]),
        ("swapped", vec![second.clone(), first.clone()]),
        ("other", vec![first.clone(), other]),
    ] {
        alice.dispatch(&a, op, forward(copies));
        assert!(rejected(&alice, op), "{op}");
    }
    alice.dispatch(&a, "fw", forward(vec![first.clone(), second]));
    assert!(!rejected(&alice, "fw"));
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b), (&mut carol, &c)]);

    let got = timeline(&carol, &c, &ca);
    assert_eq!(got.len(), 1);
    assert_eq!(parts(&got[0]).1, "two files");
    let (id, files, shown) = files_of(&got[0]);
    assert_ne!(id, src);
    assert_eq!(shown, source_shown, "the voice note stays a voice note");
    for (i, f) in files.iter().enumerate() {
        assert_ne!(f.blob_id, source_files[i].blob_id, "a new object");
        assert_eq!(f.filename, source_files[i].filename);
        assert_eq!(
            carol.fetch_attachment(&c, &id, i).unwrap().plaintext,
            vec![i as u8 + 1; 3000]
        );
    }
    // A copy is used once.
    alice.dispatch(&a, "again", forward(vec![first]));
    assert!(rejected(&alice, "again"));

    // Bytes that are not the source file's, and a message that disappears, give no copy.
    assert_eq!(
        alice.prepare_forward(&a, &ab, "msg-00", &src, 0).err(),
        Some(AttachError::NotFound)
    );
    alice.dispatch(
        &a,
        "timer",
        IntentBody::SetDisappearingTimer {
            conversation_id: ab.clone(),
            seconds: 86400,
        },
    );
    let photo = file(&mut alice, &a, "image/png", 3);
    alice.dispatch(
        &a,
        "gone",
        IntentBody::SendAttachments {
            conversation_id: ab.clone(),
            draft: Draft {
                text: String::new(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
            attachments: vec![AttachmentInput {
                blob_id: photo,
                voice_note: None,
                video_note: false,
                piece: false,
            }],
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b), (&mut carol, &c)]);
    let (gone, ..) = files_of(timeline(&alice, &a, &ab).last().unwrap());
    assert_eq!(
        alice.prepare_forward(&a, &ab, &gone, &gone, 0).err(),
        Some(AttachError::Invalid)
    );
}
