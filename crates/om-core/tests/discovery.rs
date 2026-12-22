// SPDX-License-Identifier: MPL-2.0
//! Discovery by address (ADR-0290): a profile publishes `name@domain`; someone who knows it looks it up through the
//! domain's `/.well-known/om` and the directory it names, sees what was found (with its warnings), and only then sends
//! the same sealed request an invite gets.

mod common;

use common::{app_state, create_profile};
use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

struct World {
    net: LoopbackNetwork,
    alice: Runtime,
    bob: Runtime,
    a: ProfileExecutionContext,
    b: ProfileExecutionContext,
}

fn world() -> World {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = create_profile(&mut alice, "p-alice", "Alice");
    let b = create_profile(&mut bob, "p-bob", "Bob");
    World {
        net,
        alice,
        bob,
        a,
        b,
    }
}

fn publish(
    rt: &mut Runtime,
    ctx: &ProfileExecutionContext,
    op: &str,
    name: &str,
    domain: Option<&str>,
) {
    rt.dispatch(
        ctx,
        op,
        IntentBody::PublishAddress {
            name: name.into(),
            domain: domain.map(str::to_owned),
        },
    );
    rt.flush_net(ctx);
    assert_eq!(rt.outcome(ctx, op), Some(OutcomeClass::Committed));
}

fn find(
    rt: &mut Runtime,
    ctx: &ProfileExecutionContext,
    op: &str,
    address: &str,
) -> Option<OutcomeClass> {
    rt.dispatch(
        ctx,
        op,
        IntentBody::FindAddress {
            address: address.into(),
        },
    );
    rt.flush_net(ctx); // the well-known document
    rt.flush_net(ctx); // the descriptor
    rt.outcome(ctx, op)
}

fn lookup(rt: &Runtime, ctx: &ProfileExecutionContext, op: &str) -> Option<AddressLookupView> {
    rt.query(Query::GetAddressLookup {
        ctx: ctx.clone(),
        operation_id: op.into(),
    })
}

fn request(
    rt: &mut Runtime,
    ctx: &ProfileExecutionContext,
    op: &str,
    lookup_op: &str,
) -> Option<OutcomeClass> {
    rt.dispatch(
        ctx,
        op,
        IntentBody::RequestContactByAddress {
            lookup_operation_id: lookup_op.into(),
        },
    );
    rt.flush_net(ctx);
    rt.outcome(ctx, op)
}

fn intros(rt: &Runtime, ctx: &ProfileExecutionContext) -> Vec<IntroductionRequest> {
    rt.query(Query::GetIntroductions { ctx: ctx.clone() })
}

fn addresses(rt: &Runtime, ctx: &ProfileExecutionContext) -> Vec<AddressView> {
    rt.query(Query::GetAddresses { ctx: ctx.clone() })
}

#[test]
fn an_address_is_found_and_becomes_a_contact() {
    let mut w = world();
    publish(&mut w.alice, &w.a, "pub", "Alice", None);
    let mine = addresses(&w.alice, &w.a);
    assert_eq!(mine.len(), 1);
    assert_eq!(mine[0].address, "alice@loopback.test");
    assert_eq!(mine[0].directory, "https://loopback.test");
    assert!(
        mine[0].well_known.is_none(),
        "the Home's own domain needs no document"
    );

    // Finding sends nothing to Alice: the result waits for Bob.
    let deposits = w.net.deposit_count();
    assert_eq!(
        find(&mut w.bob, &w.b, "find", " ALICE@Loopback.Test "),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(w.net.deposit_count(), deposits);
    let found = lookup(&w.bob, &w.b, "find").expect("a lookup");
    assert_eq!(found.address, "alice@loopback.test");
    assert_eq!(found.label, "Alice");
    assert!(!found.key_changed && found.looks_like.is_none());

    assert_eq!(
        request(&mut w.bob, &w.b, "req", "find"),
        Some(OutcomeClass::Committed)
    );
    assert!(
        lookup(&w.bob, &w.b, "find").is_none(),
        "a lookup is used once"
    );
    w.alice.poll(&w.a);
    let req = intros(&w.alice, &w.a);
    assert_eq!(req.len(), 1);
    assert_eq!(req[0].display_name, "Bob");
    assert_eq!(req[0].verification, VerificationCode::Unverified);
    assert!(req[0].via_address, "it came through the public address");
    w.alice.dispatch(
        &w.a,
        "ok",
        IntentBody::AcceptIntroduction {
            request_id: req[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut w.alice, &w.a), (&mut w.bob, &w.b)]);
    for (rt, ctx) in [(&w.alice, &w.a), (&w.bob, &w.b)] {
        let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: ctx.clone() });
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].relationship, RelationshipStateCode::Active);
    }
    // The address stays published for the next person.
    assert_eq!(addresses(&w.alice, &w.a).len(), 1);
}

#[test]
fn an_address_takes_many_people_but_each_one_once() {
    let mut w = world();
    let mut carol = Runtime::new("carol", &w.net);
    let c = create_profile(&mut carol, "p-carol", "Carol");
    publish(&mut w.alice, &w.a, "pub", "alice", None);
    for (rt, ctx) in [(&mut w.bob, &w.b), (&mut carol, &c)] {
        assert_eq!(
            find(rt, ctx, "find", "alice@loopback.test"),
            Some(OutcomeClass::Committed)
        );
        assert_eq!(
            request(rt, ctx, "req", "find"),
            Some(OutcomeClass::Committed)
        );
    }
    // Bob asks a second time while the first is pending: refused on his side.
    assert_eq!(
        find(&mut w.bob, &w.b, "find2", "alice@loopback.test"),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(
        request(&mut w.bob, &w.b, "req2", "find2"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Conflict
        })
    );
    w.alice.poll(&w.a);
    let names: Vec<String> = intros(&w.alice, &w.a)
        .into_iter()
        .map(|r| r.display_name)
        .collect();
    assert_eq!(names.len(), 2);
    assert!(names.contains(&"Bob".to_string()) && names.contains(&"Carol".to_string()));
}

#[test]
fn a_directory_cannot_move_a_descriptor_to_another_address() {
    let mut w = world();
    let mut mallory = Runtime::new("mallory", &w.net);
    let m = create_profile(&mut mallory, "p-mallory", "Alice");
    publish(&mut w.alice, &w.a, "pub", "alice", None);
    publish(&mut mallory, &m, "pub", "mallory", None);
    // The directory serves Mallory's signed record under Alice's address id.
    let alice_id = om_core::discovery::alias_id("loopback.test", "alice");
    let mallory_id = om_core::discovery::alias_id("loopback.test", "mallory");
    let forged = w.net.invite_record(&mallory_id).unwrap();
    w.net.set_invite_record(&alice_id, forged);
    assert_eq!(
        find(&mut w.bob, &w.b, "find", "alice@loopback.test"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::IntegrityFailure
        })
    );
    assert!(lookup(&w.bob, &w.b, "find").is_none());
}

#[test]
fn a_new_key_at_a_known_address_and_a_look_alike_are_shown_before_sending() {
    let mut w = world();
    publish(&mut w.alice, &w.a, "pub", "alice", None);
    find(&mut w.bob, &w.b, "find", "alice@loopback.test");
    request(&mut w.bob, &w.b, "req", "find");

    // Alice takes the address down and someone else publishes it.
    w.alice.dispatch(
        &w.a,
        "unpub",
        IntentBody::RevokeInvite {
            invite_id: "pub".into(),
        },
    );
    w.alice.flush_net(&w.a);
    assert!(addresses(&w.alice, &w.a).is_empty());
    assert_eq!(
        find(&mut w.bob, &w.b, "gone", "alice@loopback.test"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
    let mut eve = Runtime::new("eve", &w.net);
    let e = create_profile(&mut eve, "p-eve", "Alice");
    publish(&mut eve, &e, "pub", "alice", None);
    assert_eq!(
        find(&mut w.bob, &w.b, "again", "alice@loopback.test"),
        Some(OutcomeClass::Committed)
    );
    assert!(lookup(&w.bob, &w.b, "again").unwrap().key_changed);

    // An address that looks like one Bob wrote to.
    publish(&mut eve, &e, "pub2", "a1ice", None);
    assert_eq!(
        find(&mut w.bob, &w.b, "alike", "a1ice@loopback.test"),
        Some(OutcomeClass::Committed)
    );
    let v = lookup(&w.bob, &w.b, "alike").unwrap();
    assert_eq!(v.looks_like.as_deref(), Some("alice@loopback.test"));
    assert!(!v.key_changed);
}

#[test]
fn another_domain_points_at_the_home_and_unknown_names_are_not_found() {
    let mut w = world();
    publish(&mut w.alice, &w.a, "pub", "alice", Some("example.org"));
    let mine = addresses(&w.alice, &w.a);
    let line = mine[0]
        .well_known
        .clone()
        .expect("the line example.org must publish");
    let doc: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(doc["names"]["alice"], "https://loopback.test");

    // Until example.org serves the document, nobody finds the address.
    assert_eq!(
        find(&mut w.bob, &w.b, "f0", "alice@example.org"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
    w.net.set_well_known("example.org", Some(&line));
    assert_eq!(
        find(&mut w.bob, &w.b, "f1", "alice@example.org"),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(
        find(&mut w.bob, &w.b, "f2", "bob@example.org"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        }),
        "a name the document does not list"
    );
    // The same name at the Home's own domain is another address.
    assert_eq!(
        find(&mut w.bob, &w.b, "f3", "alice@loopback.test"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
    // Typing mistakes never reach the network.
    for bad in [
        "alice",
        "al ice@example.org",
        "alice@localhost",
        "раураl@example.org",
    ] {
        let v: AddressCheckView = w.bob.query(Query::CheckAddress {
            ctx: w.b.clone(),
            text: bad.into(),
        });
        assert!(v.error.is_some(), "{bad}");
    }
}

#[test]
fn tickets_rotate_and_the_previous_one_still_works() {
    let mut w = world();
    publish(&mut w.alice, &w.a, "pub", "alice", None);
    let first = addresses(&w.alice, &w.a)[0].renews_by;
    // Eleven days on, Bob looks up just before Alice's app renews, and writes just after: his ticket is the previous one.
    let later = 11 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000;
    w.alice.tick(later);
    w.bob.tick(later);
    find(&mut w.bob, &w.b, "find", "alice@loopback.test");
    w.alice.pump(&w.a); // the poll cycle's tick renews a ticket due within three days
    w.bob.tick(20 * 60 * 1000);
    let second = addresses(&w.alice, &w.a)[0].renews_by;
    assert!(second > first);
    let st = app_state(&w.alice, &w.a);
    let inv = &st["invites"]["pub"];
    assert!(inv["previousTicket"].is_string() && inv["ticketId"] != inv["previousTicket"]);
    // ADR-0308: the new ticket brings a new request key; the old one is kept only for the previous ticket.
    assert!(inv["previousRequestDigest"].is_string());
    assert_ne!(inv["requestDigest"], inv["previousRequestDigest"]);
    assert_eq!(
        request(&mut w.bob, &w.b, "req", "find"),
        Some(OutcomeClass::Committed)
    );
    w.alice.poll(&w.a);
    let req = intros(&w.alice, &w.a);
    assert_eq!(req.len(), 1);
    // Accepting a request sealed to the previous key binds that key, so the contact completes. (The two clocks are
    // brought level first: each side refuses a binding signed too far in its future.)
    w.alice.tick(20 * 60 * 1000);
    w.alice.dispatch(
        &w.a,
        "ok",
        IntentBody::AcceptIntroduction {
            request_id: req[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut w.alice, &w.a), (&mut w.bob, &w.b)]);
    for (rt, ctx) in [(&w.alice, &w.a), (&w.bob, &w.b)] {
        let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: ctx.clone() });
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].relationship, RelationshipStateCode::Active);
    }
    // Once the previous ticket ends, its key is wiped with it.
    w.alice.tick(15 * 24 * 60 * 60 * 1000);
    w.alice.pump(&w.a);
    let st = app_state(&w.alice, &w.a);
    let inv = &st["invites"]["pub"];
    assert!(inv.get("previousRequestSeed").is_none_or(|v| v.is_null()));
    assert!(inv.get("previousTicket").is_none_or(|v| v.is_null()));
}

#[test]
fn a_profile_cannot_take_the_same_address_twice_or_find_its_own() {
    let mut w = world();
    publish(&mut w.alice, &w.a, "pub", "alice", None);
    w.alice.dispatch(
        &w.a,
        "pub2",
        IntentBody::PublishAddress {
            name: "ALICE".into(),
            domain: None,
        },
    );
    assert_eq!(
        w.alice.outcome(&w.a, "pub2"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Conflict
        })
    );
    w.alice.dispatch(
        &w.a,
        "self",
        IntentBody::FindAddress {
            address: "alice@loopback.test".into(),
        },
    );
    assert_eq!(
        w.alice.outcome(&w.a, "self"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Invalid
        })
    );
}

#[test]
fn blocking_a_pending_request_sets_it_aside_until_unblocked() {
    let mut w = world();
    publish(&mut w.alice, &w.a, "pub", "alice", None);
    assert_eq!(
        find(&mut w.bob, &w.b, "find", "alice@loopback.test"),
        Some(OutcomeClass::Committed)
    );
    assert_eq!(
        request(&mut w.bob, &w.b, "req", "find"),
        Some(OutcomeClass::Committed)
    );
    w.alice.poll(&w.a);
    let req = intros(&w.alice, &w.a);
    assert_eq!(req.len(), 1);
    let nonce = common::confirmation(&mut w.alice, &w.a, "BlockPerson", &req[0].from);
    w.alice.dispatch(
        &w.a,
        "block",
        IntentBody::BlockPerson {
            person_id: req[0].from.clone(),
            scope: BlockScope::Local,
            confirmation: nonce,
        },
    );
    // Before ADR-0295 this was NotFound: a pending sender has no relationship yet.
    assert_eq!(
        w.alice.outcome(&w.a, "block"),
        Some(OutcomeClass::Committed)
    );
    let blocked = intros(&w.alice, &w.a);
    assert!(blocked.len() == 1 && blocked[0].blocked);
    let st = app_state(&w.alice, &w.a);
    assert_eq!(st["blockedRequesters"].as_array().map(Vec::len), Some(1));
    // It cannot be accepted while blocked.
    w.alice.dispatch(
        &w.a,
        "acc-blocked",
        IntentBody::AcceptIntroduction {
            request_id: blocked[0].id.clone(),
        },
    );
    assert_eq!(
        w.alice.outcome(&w.a, "acc-blocked"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
    // Unblocking brings the same request back and forgets the refusal (ADR-0362).
    w.alice.dispatch(
        &w.a,
        "unblock",
        IntentBody::UnblockPerson {
            person_id: blocked[0].from.clone(),
        },
    );
    assert_eq!(
        w.alice.outcome(&w.a, "unblock"),
        Some(OutcomeClass::Committed)
    );
    let back = intros(&w.alice, &w.a);
    assert!(back.len() == 1 && !back[0].blocked);
    let st = app_state(&w.alice, &w.a);
    // An empty set is not written out.
    assert!(st["blockedRequesters"].is_null());
    // The address itself stays published for everyone else.
    assert_eq!(addresses(&w.alice, &w.a).len(), 1);
}
