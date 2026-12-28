// SPDX-License-Identifier: MPL-2.0
//! Authenticated session reset and re-send (ADR-0285; ADR-0120 K3, K4, K11): a device that lost its session (a
//! reinstall) or rolled it back (a restore from a backup) asks the sender, with one signed reset, for what it could not
//! decrypt; the sender re-sends on a fresh session and answers; nothing is lost without a word, and nothing else is
//! touched.

mod common;

use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

struct Pair {
    _net: LoopbackNetwork,
    alice: Runtime,
    bob: Runtime,
    a: ProfileExecutionContext,
    b: ProfileExecutionContext,
    a_conv: String,
    b_conv: String,
}

fn active_pair() -> Pair {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice-reset", &net);
    let mut bob = Runtime::new("bob-reset", &net);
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
        _net: net,
        alice,
        bob,
        a,
        b,
        a_conv,
        b_conv,
    }
}

impl Pair {
    fn settle(&mut self) {
        settle_all(&mut [(&mut self.alice, &self.a), (&mut self.bob, &self.b)]);
    }
    fn alice_says(&mut self, op: &str, t: &str) {
        send(&mut self.alice, &self.a, op, &self.a_conv.clone(), t);
        self.settle();
    }
    fn bob_says(&mut self, op: &str, t: &str) {
        send(&mut self.bob, &self.b, op, &self.b_conv.clone(), t);
        self.settle();
    }
}

fn send(rt: &mut Runtime, ctx: &ProfileExecutionContext, op: &str, conv: &str, t: &str) {
    rt.dispatch(
        ctx,
        op,
        IntentBody::SendMessage {
            conversation_id: conv.into(),
            draft: Draft {
                text: t.into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
}

fn rel(rt: &Runtime, ctx: &ProfileExecutionContext) -> serde_json::Value {
    rt.core.debug_app_state(ctx).unwrap()["relationships"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone()
}

fn texts(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<String> {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    v.timeline
        .into_iter()
        .map(|t| match t {
            TimelineItem::Incoming { text, .. } | TimelineItem::Outgoing { text, .. } => text,
        })
        .collect()
}

fn delivery_of(
    rt: &Runtime,
    ctx: &ProfileExecutionContext,
    conv: &str,
    text: &str,
) -> DeliveryState {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    v.timeline
        .into_iter()
        .find_map(|t| match t {
            TimelineItem::Outgoing {
                text: x, delivery, ..
            } if x == text => Some(delivery),
            _ => None,
        })
        .expect("message")
}

fn notices(rt: &Runtime, ctx: &ProfileExecutionContext) -> Vec<SecurityNoticeCode> {
    let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: ctx.clone() });
    l[0].notices.iter().map(|n| n.code).collect()
}

fn integrity_failures(rt: &Runtime, ctx: &ProfileExecutionContext) -> u64 {
    rel(rt, ctx)["integrityFailures"].as_u64().unwrap_or(0)
}

/// Bob reinstalls and keeps his identity but not his sessions: Alice's next message cannot be decrypted. Bob asks for
/// it again with one signed reset, Alice re-sends it on a fresh session, and Bob reads it. Nothing is lost.
#[test]
fn a_lost_session_is_rebuilt_and_the_message_is_sent_again() {
    let mut p = active_pair();
    p.alice_says("m1", "before");
    assert_eq!(texts(&p.bob, &p.b, &p.b_conv), vec!["before"]);
    let failures = integrity_failures(&p.bob, &p.b);

    let step = p
        .bob
        .core
        .debug_set_sessions(&p.b, Default::default())
        .unwrap();
    p.bob.settle(&step);

    p.alice_says("m2", "after the reinstall");
    assert_eq!(
        texts(&p.bob, &p.b, &p.b_conv),
        vec!["before", "after the reinstall"],
        "the message arrives after the reset"
    );
    let ra = rel(&p.alice, &p.a);
    assert_eq!(
        ra["reset"]["seen"].as_array().map(Vec::len),
        Some(1),
        "Alice handled exactly one reset: {ra}"
    );
    let r = rel(&p.bob, &p.b);
    assert!(
        r["reset"]["fetch"].is_object(),
        "Bob granted a bundle fetch"
    );
    assert!(
        r["reset"]["waiting"].as_array().is_none_or(Vec::is_empty),
        "the answer settled the failure: {r}"
    );
    assert!(
        r["reset"]["lost"].as_u64().unwrap_or(0) == 0,
        "nothing lost"
    );
    assert_eq!(
        integrity_failures(&p.bob, &p.b),
        failures,
        "a reset is not an integrity failure"
    );
    assert!(!notices(&p.bob, &p.b).contains(&SecurityNoticeCode::MessageNotRecovered));
    assert!(!matches!(
        delivery_of(&p.alice, &p.a, &p.a_conv, "after the reinstall"),
        DeliveryState::Rejected { .. }
    ));

    // The fresh session carries on both ways.
    p.bob_says("b1", "hello again");
    p.alice_says("m3", "and again");
    assert_eq!(
        texts(&p.alice, &p.a, &p.a_conv),
        vec!["before", "after the reinstall", "hello again", "and again"]
    );
    assert_eq!(
        texts(&p.bob, &p.b, &p.b_conv),
        vec!["before", "after the reinstall", "hello again", "and again"]
    );
}

/// Bob restores an older copy of his session state (K11): Alice's next message uses ratchet keys Bob's restored copy
/// never had. The reset lets Alice's fresh initiation replace the stale session, and the message arrives.
#[test]
fn a_rolled_back_session_is_replaced_on_request() {
    let mut p = active_pair();
    p.alice_says("m1", "one");
    let old = p.bob.core.debug_sessions(&p.b).unwrap();
    // Two full ratchet turns after the copy: the restored state lacks Bob's newer ratchet key, which Alice now uses.
    p.bob_says("b1", "two");
    p.alice_says("m2", "three");
    p.bob_says("b2", "three and a half");
    let step = p.bob.core.debug_set_sessions(&p.b, old).unwrap();
    p.bob.settle(&step);

    p.alice_says("m3", "four");
    let got = texts(&p.bob, &p.b, &p.b_conv);
    assert_eq!(
        rel(&p.alice, &p.a)["reset"]["seen"]
            .as_array()
            .map(Vec::len),
        Some(1),
        "the rollback was answered by one reset"
    );
    assert!(
        got.contains(&"four".to_string()),
        "the message arrives after the rollback: {got:?}"
    );
    assert!(
        rel(&p.bob, &p.b)["reset"]["waiting"]
            .as_array()
            .is_none_or(Vec::is_empty)
    );
    p.bob_says("b3", "five");
    assert!(texts(&p.alice, &p.a, &p.a_conv).contains(&"five".to_string()));
}

/// Put `app` back as Bob's saved state and start his device again from it (a restore that already happened).
fn rewrite_bob(p: &mut Pair, app: &om_core::state::AppState) {
    use om_core::crypto::cbor::{self, V};
    let rec = p
        .bob
        .store
        .records("p-b")
        .into_iter()
        .find(|r| r.key == "state")
        .unwrap();
    let v = cbor::decode(&rec.value).unwrap();
    let new = cbor::encode(&V::M(vec![
        (0, v.get(0).unwrap().clone()),
        (1, V::B(serde_json::to_vec(app).unwrap())),
    ]));
    p.bob.store.replace_record("p-b", "state", new);
    p.bob.restart();
    p.b = p.bob.open("p-b");
}

/// ADR-0289 (ADR-0120 rule 2): a backup carries the 1:1 downgrade floor. Restoring it raises a live chat's floor and
/// nothing else, and a restored chat's floor holds for a new relationship with the same account: a session below it
/// is refused with a reset, and the sender, which has nothing at that floor, says the message was not delivered.
#[test]
fn a_restored_floor_holds_and_a_live_chat_only_gains_its_floor() {
    use om_core::backup;
    let mut p = active_pair();
    p.alice_says("m1", "before");
    let r = rel(&p.bob, &p.b);
    let dev = r["reset"]["floor"]
        .as_object()
        .and_then(|f| f.keys().next().cloned())
        .expect("a used session records its floor");
    let acct = r["peerAccountId"].as_str().unwrap().to_string();

    let before: om_core::state::AppState =
        serde_json::from_value(p.bob.core.debug_app_state(&p.b).unwrap()).unwrap();
    let chat = |id: &str| backup::ArchivedChat {
        id: id.into(),
        display_name: "Alice".into(),
        nickname: None,
        peer_account_id: acct.clone(),
        created_at: 1,
        canon_id: String::new(),
        messages: vec![],
        one_to_one_floor: [(dev.clone(), 2)].into(),
    };
    let archive = backup::HistoryArchive {
        exported_at_ms: 1,
        owner_label: "Bob".into(),
        channels: Default::default(),
        photo: None,
        chats: vec![chat(&p.b_conv), chat("an-older-chat")],
    };
    let mut app = before.clone();
    let s = backup::apply_import(&mut app, archive, None, 5).unwrap();
    assert_eq!((s.chats_skipped, s.chats_added), (1, 1));
    let mut live = app.relationships[&p.b_conv].clone();
    assert_eq!(live.reset.floor[&dev], 2, "the live floor rose");
    live.reset.floor = before.relationships[&p.b_conv].reset.floor.clone();
    assert_eq!(
        live, before.relationships[&p.b_conv],
        "and nothing else changed"
    );
    assert_eq!(app.restored["an-older-chat"].floor[&dev], 2);
    // A floor never falls: a second, lower restore leaves it.
    let mut again = app.clone();
    let mut low = chat("an-older-chat");
    low.one_to_one_floor = [(dev.clone(), 1)].into();
    backup::apply_import(
        &mut again,
        backup::HistoryArchive {
            exported_at_ms: 2,
            owner_label: "Bob".into(),
            channels: Default::default(),
            photo: None,
            chats: vec![low],
        },
        None,
        6,
    )
    .unwrap();
    assert_eq!(again.restored["an-older-chat"].floor[&dev], 2);

    // Only the restored chat carries the floor; the live relationship keeps its own. Bob then loses his session, so
    // Alice's next message needs a new one, which this build can only offer at generation 1.
    let mut only_restored = before.clone();
    only_restored.restored = app.restored.clone();
    rewrite_bob(&mut p, &only_restored);
    let step = p
        .bob
        .core
        .debug_set_sessions(&p.b, Default::default())
        .unwrap();
    p.bob.settle(&step);
    p.alice_says("m2", "below the floor");
    assert_eq!(texts(&p.bob, &p.b, &p.b_conv), vec!["before"]);
    assert!(
        matches!(
            delivery_of(&p.alice, &p.a, &p.a_conv, "below the floor"),
            DeliveryState::Rejected { .. }
        ),
        "the sender says it was not delivered"
    );
    // The refusal ends there (no answer goes on a refused session), and the next message ends the same way.
    p.alice_says("m3", "still below");
    assert_eq!(texts(&p.bob, &p.b, &p.b_conv), vec!["before"]);
    assert!(matches!(
        delivery_of(&p.alice, &p.a, &p.a_conv, "still below"),
        DeliveryState::Rejected { .. }
    ));
}

/// AI crypto review 2026-12-12, finding F2-1. ADR-0289 item 5 keeps a restored chat's floor for a relationship started
/// again by invitation. That relationship is still Establishing when the inviter's first session (the Hello) arrives,
/// and the floor used to be checked only in an Active relationship, so the restored floor was never applied there.
/// Carol holds a restored chat whose floor for Alice's device is above anything this build speaks: Alice's Hello is
/// refused and the relationship does not become active.
#[test]
fn a_restored_floor_holds_for_a_relationship_started_again_by_invitation() {
    use om_core::crypto::cbor::{self, V};
    let mut p = active_pair();
    p.alice_says("m1", "hello bob");
    let r = rel(&p.bob, &p.b);
    let dev = r["reset"]["floor"]
        .as_object()
        .and_then(|f| f.keys().next().cloned())
        .expect("a used session records its floor");
    let acct = r["peerAccountId"].as_str().unwrap().to_string();

    let invite_carol = |p: &mut Pair, floor: Option<u64>| -> (Runtime, ProfileExecutionContext) {
        let tag = if floor.is_some() {
            "carol-floor"
        } else {
            "carol-plain"
        };
        let mut carol = Runtime::new(tag, &p._net);
        let mut c = common::create_profile(&mut carol, "p-c", "Carol");
        if let Some(fl) = floor {
            let mut app: om_core::state::AppState =
                serde_json::from_value(carol.core.debug_app_state(&c).unwrap()).unwrap();
            app.restored.insert(
                "an-older-chat".into(),
                om_core::state::RestoredChat {
                    id: "an-older-chat".into(),
                    display_name: "Alice".into(),
                    nickname: None,
                    peer_account_id: acct.clone(),
                    created_at: 1,
                    canon_id: None,
                    restored_at: 2,
                    messages: vec![],
                    floor: [(dev.clone(), fl)].into(),
                },
            );
            let rec = carol
                .store
                .records("p-c")
                .into_iter()
                .find(|r| r.key == "state")
                .unwrap();
            let v = cbor::decode(&rec.value).unwrap();
            let new = cbor::encode(&V::M(vec![
                (0, v.get(0).unwrap().clone()),
                (1, V::B(serde_json::to_vec(&app).unwrap())),
            ]));
            carol.store.replace_record("p-c", "state", new);
            c = carol.restart().pop().unwrap();
        }
        let op = format!("inv-{tag}");
        p.alice.dispatch(&p.a, &op, IntentBody::CreateInvite);
        p.alice.flush_net(&p.a);
        let link = p
            .alice
            .query::<Option<InviteView>>(Query::GetInvite {
                ctx: p.a.clone(),
                operation_id: op,
            })
            .unwrap()
            .link;
        carol.dispatch(&c, "acc", IntentBody::AcceptInvitation { link });
        settle_all(&mut [(&mut p.alice, &p.a), (&mut carol, &c)]);
        let intros: Vec<IntroductionRequest> =
            p.alice.query(Query::GetIntroductions { ctx: p.a.clone() });
        let pending = intros.last().unwrap().id.clone();
        p.alice.dispatch(
            &p.a,
            &format!("i-{tag}"),
            IntentBody::AcceptIntroduction {
                request_id: pending,
            },
        );
        settle_all(&mut [(&mut p.alice, &p.a), (&mut carol, &c)]);
        (carol, c)
    };
    let state = |rt: &Runtime, c: &ProfileExecutionContext| {
        let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: c.clone() });
        l[0].relationship
    };

    // Control: without a restored floor the same steps make the relationship active.
    let (plain, pc) = invite_carol(&mut p, None);
    assert_eq!(state(&plain, &pc), RelationshipStateCode::Active);

    // With the restored floor above this build's only generation, Alice's first session is refused.
    let (carol, c) = invite_carol(&mut p, Some(2));
    assert_ne!(state(&carol, &c), RelationshipStateCode::Active);
}
