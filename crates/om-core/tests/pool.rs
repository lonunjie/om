// SPDX-License-Identifier: MPL-2.0
//! The storage pool on a device (ADR-0419): turning it on, keeping a file, the sealed list, getting the files back with the
//! files code or the recovery key, and a deleted message leaving the pool.

mod common;

use om_core::api::*;
use om_core::engine::{PoolOp, PoolReply, PoolView};
use om_core::pool::{STORE_BEACON, STORE_S3};
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

struct Pair {
    alice: Runtime,
    bob: Runtime,
    a: ProfileExecutionContext,
    b: ProfileExecutionContext,
    a_conv: String,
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
    let list: Vec<ConversationSummary> = alice.query(Query::GetConversationList { ctx: a.clone() });
    let a_conv = list[0].id.clone();
    Pair {
        alice,
        bob,
        a,
        b,
        a_conv,
    }
}

fn view(rt: &mut Runtime, ctx: &ProfileExecutionContext) -> PoolView {
    rt.pool(ctx, PoolOp::View).view.expect("view")
}

fn refused(r: &PoolReply) -> Option<&str> {
    r.refused
}

/// Alice sends Bob a file; answers its message id.
fn send_file(p: &mut Pair, plain: &[u8]) -> String {
    let prep = p
        .alice
        .prepare_attachment(
            &p.a,
            plain,
            om_core::attach::Meta {
                media_type: "video/mp4".into(),
                filename: Some("trip.mp4".into()),
                ..Default::default()
            },
        )
        .unwrap();
    p.alice.dispatch(
        &p.a,
        "s1",
        IntentBody::SendAttachments {
            conversation_id: p.a_conv.clone(),
            draft: Draft {
                text: String::new(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
            attachments: vec![AttachmentInput {
                blob_id: prep.blob_id,
                voice_note: None,
                video_note: false,
                piece: false,
            }],
        },
    );
    settle_all(&mut [(&mut p.alice, &p.a), (&mut p.bob, &p.b)]);
    let v: ConversationView = p.alice.query(Query::GetConversationView {
        ctx: p.a.clone(),
        conversation_id: p.a_conv.clone(),
    });
    match v.timeline.last().unwrap() {
        TimelineItem::Outgoing { message_id, .. } => message_id.clone(),
        TimelineItem::Incoming { message_id, .. } => message_id.clone(),
    }
}

fn recovery_key(p: &mut Pair) -> String {
    new_key(&mut p.alice, &p.a, "rk")
}

fn new_key(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str) -> String {
    rt.dispatch(ctx, op, IntentBody::ReplaceRecoveryKey);
    let k: RecoveryKeyView = rt
        .query::<Option<RecoveryKeyView>>(Query::GetRecoveryKey {
            ctx: ctx.clone(),
            key_operation_id: op.into(),
        })
        .expect("a new key");
    rt.dispatch(
        ctx,
        &format!("{op}-saved"),
        IntentBody::ConfirmRecoveryKeyStored {
            key_operation_id: op.into(),
        },
    );
    k.groups.join(" ")
}

#[test]
fn a_kept_file_is_found_again_with_the_key_alone_and_leaves_when_its_message_is_deleted() {
    let mut p = active_pair();
    let plain: Vec<u8> = (0..50_000u32).map(|i| (i % 251) as u8).collect();
    let mid = send_file(&mut p, &plain);
    let key = recovery_key(&mut p);

    assert!(view(&mut p.alice, &p.a).needs_recovery_key);
    let wrong = p.alice.pool(&p.a, PoolOp::TurnOn { secret: None });
    assert_eq!(refused(&wrong), Some("wrong_key"));
    let on = p
        .alice
        .pool(
            &p.a,
            PoolOp::TurnOn {
                secret: Some(key.clone()),
            },
        )
        .view
        .unwrap();
    assert!(on.on && on.recovery_key && on.code.is_none());

    for (store, location) in [(STORE_BEACON, "home.example"), (STORE_S3, "nas.example/om")] {
        p.alice.pool(
            &p.a,
            PoolOp::AddStore {
                store,
                label: location.into(),
                location: location.into(),
                cap: 0,
            },
        );
    }
    let kept = p.alice.pool(
        &p.a,
        PoolOp::Keep {
            message_id: mid.clone(),
            index: 0,
        },
    );
    let v = kept.view.expect("kept");
    let file = &v.files[0];
    assert_eq!(
        (file.name.as_str(), file.size, file.copies),
        ("trip.mp4", 50_000, 0)
    );
    let blob = file.pieces[0].blob_id.clone();

    let source = p.alice.pool(
        &p.a,
        PoolOp::Source {
            blob_id: blob.clone(),
        },
    );
    assert_eq!(
        (source.message_id.as_deref(), source.index),
        (Some(mid.as_str()), Some(0))
    );
    let sealed = p.alice.pool(
        &p.a,
        PoolOp::SealPiece {
            blob_id: blob.clone(),
            plaintext: om_core::crypto::hex(&plain),
        },
    );
    let sealed = sealed.bytes.expect("sealed");

    for s in &v.stores {
        let v = p
            .alice
            .pool(
                &p.a,
                PoolOp::Stored {
                    blob_id: blob.clone(),
                    store_id: s.store_id.clone(),
                },
            )
            .view
            .unwrap();
        assert!(v.files[0].copies >= 1);
    }
    assert_eq!(view(&mut p.alice, &p.a).files[0].copies, 2);

    let object = p.alice.pool(&p.a, PoolOp::ListObject);
    let object = object.bytes.expect("list");
    // The stores see no file name.
    assert!(!object.contains(&om_core::crypto::hex(b"trip.mp4")));

    // A device with nothing but the recovery key.
    let net = LoopbackNetwork::default();
    let mut carol = Runtime::new("carol", &net);
    let c = common::create_profile(&mut carol, "p-c", "Alice again");
    let bad = carol.pool(
        &c,
        PoolOp::Join {
            secret: "A".repeat(56),
            objects: vec![object.clone()],
        },
    );
    assert_eq!(refused(&bad), Some("wrong_key"));
    let found = carol
        .pool(
            &c,
            PoolOp::Join {
                secret: key,
                objects: vec![object],
            },
        )
        .view
        .expect("joined");
    assert_eq!(found.files.len(), 1);
    assert_eq!(found.files[0].copies, 2);
    let opened = carol.pool(
        &c,
        PoolOp::OpenPiece {
            blob_id: blob,
            ciphertext: sealed,
        },
    );
    assert_eq!(opened.bytes, Some(om_core::crypto::hex(&plain)));

    // Deleted content is not kept.
    p.alice.dispatch(
        &p.a,
        "del",
        IntentBody::DeleteMessage {
            conversation_id: p.a_conv.clone(),
            message_id: mid,
        },
    );
    let after = view(&mut p.alice, &p.a);
    assert!(after.files.is_empty());
    assert_eq!(after.removed_pieces.len(), 1);
}

#[test]
fn without_a_recovery_key_a_files_code_is_made_and_shown_until_saved() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    // Every new account has a recovery key; an account without one is played by taking its policy away.
    let step = alice
        .core
        .debug_change_app_state(&a, |s| s.recovery_policy = None)
        .unwrap();
    assert!(alice.settle(&step));
    let v = view(&mut alice, &a);
    assert!(!v.on && !v.needs_recovery_key, "{v:?}");
    let on = alice
        .pool(&a, PoolOp::TurnOn { secret: None })
        .view
        .unwrap();
    let code = on.code.expect("a code");
    assert!(!on.recovery_key);
    let again = view(&mut alice, &a);
    assert_eq!(again.code.as_ref(), Some(&code));
    let saved = alice.pool(&a, PoolOp::CodeSaved).view.unwrap();
    assert!(saved.code.is_none());
    let object = alice.pool(&a, PoolOp::ListObject).bytes.unwrap();
    let mut other = Runtime::new("carol", &net);
    let c = common::create_profile(&mut other, "p-c", "Alice");
    let joined = other.pool(
        &c,
        PoolOp::Join {
            secret: code.join(" "),
            objects: vec![object],
        },
    );
    assert!(joined.view.unwrap().on);
}

#[test]
fn a_new_recovery_key_opens_the_files_without_being_typed_again() {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let a = common::create_profile(&mut alice, "p-a", "Alice");
    let first = new_key(&mut alice, &a, "rk1");
    assert!(
        alice
            .pool(
                &a,
                PoolOp::TurnOn {
                    secret: Some(first.clone())
                }
            )
            .view
            .unwrap()
            .on
    );
    let second = new_key(&mut alice, &a, "rk2");
    let object = alice.pool(&a, PoolOp::ListObject).bytes.unwrap();
    let mut other = Runtime::new("carol", &net);
    let c = common::create_profile(&mut other, "p-c", "Alice");
    let old = other.pool(
        &c,
        PoolOp::Join {
            secret: first,
            objects: vec![object.clone()],
        },
    );
    assert_eq!(refused(&old), Some("wrong_key"));
    let new = other.pool(
        &c,
        PoolOp::Join {
            secret: second,
            objects: vec![object],
        },
    );
    assert!(new.view.unwrap().recovery_key);
}
