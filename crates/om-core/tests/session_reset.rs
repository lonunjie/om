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
