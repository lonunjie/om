// SPDX-License-Identifier: MPL-2.0
//! ADR-0321 on two real devices: the issued LAN key-fetch capability travels to the contact inside the relationship,
//! the contact uses it up once for a fetch, and the bundle fetched over the LAN starts the session that a lost one
//! left missing, so the two can write to each other again.
#![cfg(feature = "local-delivery")]

mod common;

use om_core::api::*;
use om_core::lan_async_key::Reply;
use om_core::lan_frame::Frame;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

/// The loopback clock starts at 1,790,000,000 seconds and the scenario moves it by minutes at most.
const START_S: u64 = 1_790_000_000;
const DAY_S: u64 = 24 * 60 * 60;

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
    let mut alice = Runtime::new("alice-lan-grant", &net);
    let mut bob = Runtime::new("bob-lan-grant", &net);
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

fn fetch(p: &mut Pair) -> ([u8; 16], Vec<u8>) {
    let frame = p
        .bob
        .core
        .lan_async_key_request_held(&p.b, &p.b_conv)
        .unwrap()
        .expect("Bob holds a grant from Alice");
    assert!(matches!(frame, Frame::FetchAsyncKey { .. }));
    match p.alice.core.lan_async_key_handle(&p.a, &p.a_conv, &frame) {
        Some(Reply::Bundle {
            request_id,
            sealed_bundle,
        }) => (request_id, sealed_bundle),
        other => panic!("expected a sealed bundle, got {other:?}"),
    }
}

fn grant(p: &mut Pair, expires_at: u64) -> bool {
    let Some((sent, step)) = p
        .alice
        .core
        .lan_async_key_grant(&p.a, &p.a_conv, expires_at)
        .unwrap()
    else {
        return false;
    };
    p.alice.settle(&step);
    p.settle();
    sent
}

fn needs_session(p: &Pair) -> bool {
    p.bob
        .core
        .lan_async_key_needs_session(&p.b, &p.b_conv)
        .unwrap()
}

#[test]
fn a_grant_sent_inside_the_relationship_lets_a_lan_fetched_bundle_start_the_session() {
    let mut p = active_pair();
    p.alice_says("m1", "before");
    assert_eq!(texts(&p.bob, &p.b, &p.b_conv), vec!["before"]);

    // Nothing is issued for longer than seven days, or for an unknown conversation; nothing is held then.
    assert!(!grant(&mut p, START_S + 8 * DAY_S));
    assert!(
        p.alice
            .core
            .lan_async_key_grant(&p.a, "unknown", START_S + DAY_S)
            .unwrap()
            .is_none()
    );
    assert!(
        p.bob
            .core
            .lan_async_key_request_held(&p.b, &p.b_conv)
            .unwrap()
            .is_none(),
        "no grant is held before Alice sends one"
    );

    // With a session in place, nothing asks for a held grant to be spent; an unknown conversation never does.
    assert!(!needs_session(&p));
    assert!(
        !p.bob
            .core
            .lan_async_key_needs_session(&p.b, "unknown")
            .unwrap()
    );

    // While both are online, Alice sends a grant inside the relationship.
    assert!(grant(&mut p, START_S + DAY_S));

    // Both devices lose their sessions (a reinstall on each side), so neither can write to the other.
    for (rt, ctx) in [(&mut p.alice, &p.a), (&mut p.bob, &p.b)] {
        let step = rt.core.debug_set_sessions(ctx, Default::default()).unwrap();
        rt.settle(&step);
    }

    // Now Bob's device says it has no session with Alice, so the host may spend the held grant.
    assert!(needs_session(&p), "a lost session is reported as missing");

    // On the LAN: Bob fetches with the held grant, Alice answers sealed to Bob, Bob opens and starts the session.
    let (request_id, sealed) = fetch(&mut p);
    assert!(
        p.bob
            .core
            .lan_async_key_request_held(&p.b, &p.b_conv)
            .unwrap()
            .is_none(),
        "the grant is used up"
    );
    let (started, step) = p
        .bob
        .core
        .lan_async_key_open_session(&p.b, &p.b_conv, &request_id, &sealed)
        .unwrap()
        .expect("the reply opens and verifies");
    assert!(started, "the bundle started Bob's session with Alice");
    p.bob.settle(&step);
    assert!(!needs_session(&p), "the new session is seen at once");
    assert!(
        p.bob
            .core
            .lan_async_key_open_session(&p.b, &p.b_conv, &request_id, &sealed)
            .unwrap()
            .is_none(),
        "a second open of the same reply is refused"
    );

    // Bob writes on the new session, and the conversation carries on both ways.
    p.bob_says("b1", "over the lan");
    assert_eq!(
        texts(&p.alice, &p.a, &p.a_conv),
        vec!["before", "over the lan"]
    );
    p.alice_says("m2", "got it");
    p.bob_says("b2", "and again");
    assert_eq!(
        texts(&p.bob, &p.b, &p.b_conv),
        vec!["before", "over the lan", "got it", "and again"]
    );
    assert_eq!(
        texts(&p.alice, &p.a, &p.a_conv),
        vec!["before", "over the lan", "got it", "and again"]
    );

    // With a session in place, a later LAN bundle verifies but never replaces it.
    assert!(grant(&mut p, START_S + DAY_S));
    let (request_id, sealed) = fetch(&mut p);
    let (started, step) = p
        .bob
        .core
        .lan_async_key_open_session(&p.b, &p.b_conv, &request_id, &sealed)
        .unwrap()
        .expect("the reply still opens");
    assert!(!started, "an existing session is kept");
    p.bob.settle(&step);
    p.alice_says("m3", "still the same session");
    assert_eq!(
        texts(&p.bob, &p.b, &p.b_conv).last().map(String::as_str),
        Some("still the same session")
    );

    // Retiring the relationship's LAN state drops what Bob still holds.
    assert!(grant(&mut p, START_S + DAY_S));
    p.bob.core.lan_async_key_retire(&p.b, &p.b_conv).unwrap();
    assert!(
        p.bob
            .core
            .lan_async_key_request_held(&p.b, &p.b_conv)
            .unwrap()
            .is_none()
    );
}

/// ADR-0334: an issued capability and the grant that carries it survive a restart on both sides, with their expiry,
/// and a use that was committed stays used after a restart.
#[test]
fn grants_and_the_issued_table_survive_a_restart() {
    let mut p = active_pair();
    assert!(grant(&mut p, START_S + DAY_S));

    p.a = p.alice.restart().remove(0);
    assert!(
        !grant(&mut p, START_S + DAY_S),
        "an unused grant issued today is enough: a refresh at start sends nothing"
    );
    p.b = p.bob.restart().remove(0);

    let frame = p
        .bob
        .core
        .lan_async_key_request_held(&p.b, &p.b_conv)
        .unwrap()
        .expect("Bob still holds Alice's grant after his restart");
    assert!(
        matches!(
            p.alice.core.lan_async_key_handle(&p.a, &p.a_conv, &frame),
            Some(Reply::Bundle { .. })
        ),
        "Alice still answers the capability she issued before her restart"
    );

    // Each side commits something, so the use is kept on both sides.
    p.alice_says("m1", "after restart");
    p.bob_says("b1", "me too");
    p.a = p.alice.restart().remove(0);
    p.b = p.bob.restart().remove(0);
    assert!(
        matches!(
            p.alice.core.lan_async_key_handle(&p.a, &p.a_conv, &frame),
            Some(Reply::Error(_))
        ),
        "a used capability stays used after a restart"
    );
    assert!(
        p.bob
            .core
            .lan_async_key_request_held(&p.b, &p.b_conv)
            .unwrap()
            .is_none(),
        "a spent grant does not come back after a restart"
    );

    // An expired grant is not used after a restart either.
    assert!(grant(&mut p, START_S + 2 * 60 * 60));
    p.bob.tick(3 * 60 * 60 * 1000);
    p.b = p.bob.restart().remove(0);
    assert!(
        p.bob
            .core
            .lan_async_key_request_held(&p.b, &p.b_conv)
            .unwrap()
            .is_none(),
        "an expired grant is dropped"
    );
}
