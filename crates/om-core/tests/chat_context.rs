// SPDX-License-Identifier: MPL-2.0
//! Everyday chat context between two people (MESSENGER_BASELINE_V1, EVENT_MODEL `message.create`): a reply names a
//! message of the same conversation by EventID, the quoted text is derived locally and never sent, and a reply to a
//! message that is not there shows as unavailable.

mod common;

use om_core::api::*;
use om_core::crypto::cbor::V;
use om_core::crypto::unhex;
use om_core::events::{self, Header, Hlc};
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

struct Pair {
    #[allow(dead_code)]
    net: LoopbackNetwork,
    alice: Runtime,
    bob: Runtime,
    a: ProfileExecutionContext,
    b: ProfileExecutionContext,
    a_conv: String,
    b_conv: String,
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
    let conv = |rt: &Runtime, c: &ProfileExecutionContext| {
        let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: c.clone() });
        assert_eq!(l[0].relationship, RelationshipStateCode::Active);
        l[0].id.clone()
    };
    let (a_conv, b_conv) = (conv(&alice, &a), conv(&bob, &b));
    Pair {
        net,
        alice,
        bob,
        a,
        b,
        a_conv,
        b_conv,
    }
}

fn settle(p: &mut Pair) {
    settle_all(&mut [(&mut p.alice, &p.a), (&mut p.bob, &p.b)]);
}

fn timeline(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<TimelineItem> {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    v.timeline
}

fn send(p: &mut Pair, from_alice: bool, op: &str, text: &str, reply_to: Option<&str>) -> MessageId {
    let draft = Draft {
        text: text.into(),
        reply_to: reply_to.map(str::to_string),
        topic_id: None,
        thread_root_id: None,
    };
    if from_alice {
        p.alice.dispatch(
            &p.a,
            op,
            IntentBody::SendMessage {
                conversation_id: p.a_conv.clone(),
                draft,
            },
        );
    } else {
        p.bob.dispatch(
            &p.b,
            op,
            IntentBody::SendMessage {
                conversation_id: p.b_conv.clone(),
                draft,
            },
        );
    }
    let (rt, ctx) = if from_alice {
        (&p.alice, &p.a)
    } else {
        (&p.bob, &p.b)
    };
    let id = rt
        .core
        .debug_app_state(ctx)
        .unwrap()
        .get("ops")
        .and_then(|o| o.get(op))
        .and_then(|o| o.get("messageId"))
        .and_then(|m| m.as_str())
        .map(str::to_string);
    settle(p);
    id.unwrap_or_default()
}

fn id_of(items: &[TimelineItem], text: &str) -> MessageId {
    items
        .iter()
        .find_map(|i| match i {
            TimelineItem::Outgoing {
                message_id,
                text: t,
                ..
            }
            | TimelineItem::Incoming {
                message_id,
                text: t,
                ..
            } if t == text => Some(message_id.clone()),
            _ => None,
        })
        .unwrap_or_else(|| panic!("no message {text}"))
}

fn reply_of(items: &[TimelineItem], text: &str) -> Option<ReplyView> {
    items.iter().find_map(|i| match i {
        TimelineItem::Outgoing { text: t, reply, .. }
        | TimelineItem::Incoming { text: t, reply, .. }
            if t == text =>
        {
            reply.clone()
        }
        _ => None,
    })
}

#[test]
fn a_reply_quotes_the_original_for_both_people() {
    let mut p = active_pair();
    send(&mut p, true, "m1", "dinner at 7?", None);
    let orig = id_of(&timeline(&p.bob, &p.b, &p.b_conv), "dinner at 7?");
    send(&mut p, false, "m2", "sounds good", Some(&orig));

    // Bob's own view: his reply quotes Alice's message (not his).
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    let r = reply_of(&bob, "sounds good").expect("bob sees the quote");
    assert!(r.available && !r.outgoing);
    assert_eq!(r.preview, "dinner at 7?");
    assert_eq!(r.message_id, orig);

    // Alice received it: the quote resolves to her own message.
    let alice = timeline(&p.alice, &p.a, &p.a_conv);
    let r = reply_of(&alice, "sounds good").expect("alice sees the quote");
    assert!(r.available && r.outgoing);
    assert_eq!(r.preview, "dinner at 7?");
    assert_eq!(r.message_id, id_of(&alice, "dinner at 7?"));
    // The original itself carries no reply.
    assert!(reply_of(&alice, "dinner at 7?").is_none());
}

#[test]
fn the_reply_event_carries_the_event_id_and_never_the_quoted_text() {
    let mut p = active_pair();
    send(&mut p, true, "m1", "a secret plan", None);
    let orig = id_of(&timeline(&p.bob, &p.b, &p.b_conv), "a secret plan");
    send(&mut p, false, "m2", "ok", Some(&orig));
    let st = common::app_state(&p.bob, &p.b);
    let rel = st["relationships"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap();
    let msgs = rel["messages"].as_array().unwrap();
    let reply = msgs.iter().find(|m| m["text"] == "ok").unwrap();
    assert_eq!(reply["social"]["replyTo"], orig.trim_start_matches("msg-"));
    // Only the reply's own text is in the reply record.
    assert!(!reply.to_string().contains("secret"));
}

#[test]
fn replying_to_something_that_is_not_in_the_conversation_is_refused() {
    let mut p = active_pair();
    send(&mut p, true, "m1", "hello", None);
    let bogus = format!("msg-{}", "ab".repeat(16));
    send(&mut p, false, "m2", "nope", Some(&bogus));
    assert_eq!(
        p.bob.outcome(&p.b, "m2"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    assert_eq!(bob.len(), 1, "nothing was sent or shown");
    let alice = timeline(&p.alice, &p.a, &p.a_conv);
    assert_eq!(alice.len(), 1);
}

struct Author {
    canon: [u8; 32],
    acct: [u8; 32],
    dev: [u8; 16],
}

/// The identifiers of Alice as Bob knows her: what a sender that builds its own events must use.
fn alice_as_author(p: &Pair) -> Author {
    let st = common::app_state(&p.bob, &p.b);
    let r = st["relationships"]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone();
    let h = |k: &str| unhex(r[k].as_str().unwrap()).unwrap();
    Author {
        canon: h("canonId").try_into().unwrap(),
        acct: h("peerAccountId").try_into().unwrap(),
        dev: h("peerDeviceId").try_into().unwrap(),
    }
}

fn alice_sends(p: &mut Pair, payload: &[u8]) {
    let step = p
        .alice
        .core
        .debug_inject_payload(&p.a, &p.a_conv, payload)
        .unwrap();
    p.alice.settle(&step);
    settle(p);
}

#[test]
fn a_reply_to_a_message_that_never_arrived_shows_as_unavailable() {
    let mut p = active_pair();
    let au = alice_as_author(&p);
    let ev = Header {
        event_id: [9; 16],
        conversation_id: au.canon,
        author_account: au.acct,
        author_device: au.dev,
        clock: Hlc {
            physical_ms: 1_790_000_000_000,
            logical: 0,
        },
        kind: events::K_CREATE,
        body: events::message_create_body_reply(Some("re: ?"), vec![], Some([7; 16])),
    }
    .encode();
    alice_sends(&mut p, &ev);
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    let r = reply_of(&bob, "re: ?").expect("the message is shown with a placeholder quote");
    assert!(!r.available);
    assert!(r.preview.is_empty());
    assert_eq!(r.message_id, format!("msg-{}", "07".repeat(16)));
}

#[test]
fn a_reply_to_itself_is_not_a_reply() {
    let mut p = active_pair();
    let au = alice_as_author(&p);
    let ev = Header {
        event_id: [9; 16],
        conversation_id: au.canon,
        author_account: au.acct,
        author_device: au.dev,
        clock: Hlc {
            physical_ms: 1_790_000_000_000,
            logical: 0,
        },
        kind: events::K_CREATE,
        body: events::message_create_body_reply(Some("loop"), vec![], Some([9; 16])),
    }
    .encode();
    alice_sends(&mut p, &ev);
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    assert!(reply_of(&bob, "loop").is_none());
}

#[test]
fn the_reply_body_is_canonical_w0() {
    let body: V = events::message_create_body_reply(Some("x"), vec![], Some([1; 16]));
    let bytes = Header {
        event_id: [2; 16],
        conversation_id: [3; 32],
        author_account: [4; 32],
        author_device: [5; 16],
        clock: Hlc {
            physical_ms: 1_790_000_000_000,
            logical: 0,
        },
        kind: events::K_CREATE,
        body,
    }
    .encode();
    om_codec::Registry::load()
        .check("ConversationEvent", &bytes, false)
        .expect("a reply is a valid W0 ConversationEvent");
}

// ---------------------------------------------------------------------------------------------- reactions

fn react(p: &mut Pair, from_alice: bool, op: &str, msg: &str, key: &str, present: bool) {
    let intent = |conv: &str| IntentBody::SetReaction {
        conversation_id: conv.into(),
        message_id: msg.into(),
        reaction: key.into(),
        present,
    };
    if from_alice {
        let c = p.a_conv.clone();
        p.alice.dispatch(&p.a, op, intent(&c));
    } else {
        let c = p.b_conv.clone();
        p.bob.dispatch(&p.b, op, intent(&c));
    }
    settle(p);
}

fn reactions_of(items: &[TimelineItem], text: &str) -> Vec<ReactionView> {
    items
        .iter()
        .find_map(|i| match i {
            TimelineItem::Outgoing {
                text: t, reactions, ..
            }
            | TimelineItem::Incoming {
                text: t, reactions, ..
            } if t == text => Some(reactions.clone()),
            _ => None,
        })
        .unwrap_or_else(|| panic!("no message {text}"))
}

fn rv(key: &str, count: u32, mine: bool) -> ReactionView {
    ReactionView {
        key: key.into(),
        count,
        mine,
    }
}

#[test]
fn a_reaction_reaches_the_other_person_and_can_be_replaced_or_removed() {
    let mut p = active_pair();
    send(&mut p, true, "m1", "big news", None);
    let on_bob = id_of(&timeline(&p.bob, &p.b, &p.b_conv), "big news");
    react(&mut p, false, "r1", &on_bob, "\u{1F44D}", true);
    assert_eq!(
        p.bob.outcome(&p.b, "r1"),
        Some(OutcomeClass::Committed),
        "accepted by the delivery service"
    );

    // Bob sees his own; Alice sees one from someone else on her message.
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    assert_eq!(
        reactions_of(&bob, "big news"),
        vec![rv("\u{1F44D}", 1, true)]
    );
    let alice = timeline(&p.alice, &p.a, &p.a_conv);
    assert_eq!(
        reactions_of(&alice, "big news"),
        vec![rv("\u{1F44D}", 1, false)]
    );
    // The reaction is not a message: nothing was added to either timeline.
    assert_eq!((bob.len(), alice.len()), (1, 1));

    // Alice reacts the same way: one key, two people.
    let on_alice = id_of(&alice, "big news");
    react(&mut p, true, "r2", &on_alice, "\u{1F44D}", true);
    let alice = timeline(&p.alice, &p.a, &p.a_conv);
    assert_eq!(
        reactions_of(&alice, "big news"),
        vec![rv("\u{1F44D}", 2, true)]
    );
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    assert_eq!(
        reactions_of(&bob, "big news"),
        vec![rv("\u{1F44D}", 2, true)]
    );

    // Bob replaces his thumbs-up by a heart (remove, then add): the key is the register.
    react(&mut p, false, "r3", &on_bob, "\u{1F44D}", false);
    react(&mut p, false, "r4", &on_bob, "\u{2764}\u{FE0F}", true);
    let alice = timeline(&p.alice, &p.a, &p.a_conv);
    assert_eq!(
        reactions_of(&alice, "big news"),
        vec![rv("\u{1F44D}", 1, true), rv("\u{2764}\u{FE0F}", 1, false)]
    );

    // Removing the last one of a key drops it from the view.
    react(&mut p, true, "r5", &on_alice, "\u{1F44D}", false);
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    assert_eq!(
        reactions_of(&bob, "big news"),
        vec![rv("\u{2764}\u{FE0F}", 1, true)]
    );
}

#[test]
fn a_reaction_to_something_that_is_not_there_is_refused_and_a_bad_key_is_invalid() {
    let mut p = active_pair();
    send(&mut p, true, "m1", "hi", None);
    let on_bob = id_of(&timeline(&p.bob, &p.b, &p.b_conv), "hi");
    let bogus = format!("msg-{}", "cd".repeat(16));
    react(&mut p, false, "r1", &bogus, "\u{1F44D}", true);
    assert_eq!(
        p.bob.outcome(&p.b, "r1"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::NotFound
        })
    );
    for (i, k) in ["", "  ", &"x".repeat(65), "a\u{0007}b"].iter().enumerate() {
        react(&mut p, false, &format!("bad{i}"), &on_bob, k, true);
        assert_eq!(
            p.bob.outcome(&p.b, &format!("bad{i}")),
            Some(OutcomeClass::Rejected {
                reason: RejectReason::Invalid
            }),
            "{k:?}"
        );
    }
}

fn reaction_event(
    au: &Author,
    id: u8,
    ms: u64,
    target: [u8; 16],
    key: &str,
    present: bool,
) -> Vec<u8> {
    Header {
        event_id: [id; 16],
        conversation_id: au.canon,
        author_account: au.acct,
        author_device: au.dev,
        clock: Hlc {
            physical_ms: ms,
            logical: 0,
        },
        kind: events::K_REACTION,
        body: V::M(vec![
            (0, V::B(target.to_vec())),
            (1, V::T(key.into())),
            (2, V::Bool(present)),
        ]),
    }
    .encode()
}

#[test]
fn reordered_and_repeated_reactions_converge_and_a_dangling_one_changes_nothing() {
    let mut p = active_pair();
    let au = alice_as_author(&p);
    send(&mut p, false, "m1", "from bob", None);
    let on_alice = id_of(&timeline(&p.alice, &p.a, &p.a_conv), "from bob");
    let target: [u8; 16] = unhex(on_alice.trim_start_matches("msg-"))
        .unwrap()
        .try_into()
        .unwrap();
    // Alice's remove (later clock) arrives before her add (earlier clock): the later one wins, the add cannot revive it.
    alice_sends(
        &mut p,
        &reaction_event(&au, 21, 1_790_000_000_500, target, "\u{1F389}", false),
    );
    alice_sends(
        &mut p,
        &reaction_event(&au, 22, 1_790_000_000_100, target, "\u{1F389}", true),
    );
    assert!(reactions_of(&timeline(&p.bob, &p.b, &p.b_conv), "from bob").is_empty());
    // A newer add wins again; sending the same event twice changes nothing.
    let again = reaction_event(&au, 23, 1_790_000_000_900, target, "\u{1F389}", true);
    alice_sends(&mut p, &again);
    alice_sends(&mut p, &again);
    assert_eq!(
        reactions_of(&timeline(&p.bob, &p.b, &p.b_conv), "from bob"),
        vec![rv("\u{1F389}", 1, false)]
    );
    // Aimed at a message that does not exist: accepted, no effect, nothing shown.
    alice_sends(
        &mut p,
        &reaction_event(&au, 24, 1_790_000_001_000, [0xee; 16], "\u{1F389}", true),
    );
    assert_eq!(timeline(&p.bob, &p.b, &p.b_conv).len(), 1);
}

#[test]
fn a_person_cannot_make_us_keep_an_unbounded_number_of_reactions() {
    let mut p = active_pair();
    let au = alice_as_author(&p);
    send(&mut p, false, "m1", "from bob", None);
    let on_alice = id_of(&timeline(&p.alice, &p.a, &p.a_conv), "from bob");
    let target: [u8; 16] = unhex(on_alice.trim_start_matches("msg-"))
        .unwrap()
        .try_into()
        .unwrap();
    for i in 0..40u8 {
        let key = format!("k{i}");
        alice_sends(
            &mut p,
            &reaction_event(
                &au,
                30 + i,
                1_790_000_002_000 + u64::from(i),
                target,
                &key,
                true,
            ),
        );
    }
    let shown = reactions_of(&timeline(&p.bob, &p.b, &p.b_conv), "from bob");
    assert_eq!(shown.len(), 16);
}

#[test]
fn a_reaction_event_is_canonical_w0() {
    let ev = reaction_event(
        &Author {
            canon: [1; 32],
            acct: [2; 32],
            dev: [3; 16],
        },
        4,
        1_790_000_000_000,
        [5; 16],
        "\u{1F44D}",
        true,
    );
    om_codec::Registry::load()
        .check("ConversationEvent", &ev, false)
        .expect("a reaction is a valid W0 ConversationEvent");
}

// ---------------------------------------------------------------------------------------------- edit and delete

fn edit(p: &mut Pair, from_alice: bool, op: &str, msg: &str, text: &str) {
    let (conv, rt, ctx) = if from_alice {
        (p.a_conv.clone(), &mut p.alice, p.a.clone())
    } else {
        (p.b_conv.clone(), &mut p.bob, p.b.clone())
    };
    rt.dispatch(
        &ctx,
        op,
        IntentBody::EditMessage {
            conversation_id: conv,
            message_id: msg.into(),
            text: text.into(),
        },
    );
    settle(p);
}

fn delete(p: &mut Pair, from_alice: bool, op: &str, msg: &str) {
    let (conv, rt, ctx) = if from_alice {
        (p.a_conv.clone(), &mut p.alice, p.a.clone())
    } else {
        (p.b_conv.clone(), &mut p.bob, p.b.clone())
    };
    rt.dispatch(
        &ctx,
        op,
        IntentBody::DeleteMessage {
            conversation_id: conv,
            message_id: msg.into(),
        },
    );
    settle(p);
}

fn edited_of(items: &[TimelineItem], text: &str) -> Option<bool> {
    items.iter().find_map(|i| match i {
        TimelineItem::Outgoing {
            text: t, edited, ..
        }
        | TimelineItem::Incoming {
            text: t, edited, ..
        } if t == text => Some(*edited),
        _ => None,
    })
}

fn rejected(rt: &Runtime, ctx: &ProfileExecutionContext, op: &str, reason: RejectReason) {
    assert_eq!(
        rt.outcome(ctx, op),
        Some(OutcomeClass::Rejected { reason }),
        "{op}"
    );
}

#[test]
fn an_edit_replaces_the_text_for_both_people_and_is_marked_edited() {
    let mut p = active_pair();
    send(&mut p, true, "m1", "meet at sevn", None);
    let mine = id_of(&timeline(&p.alice, &p.a, &p.a_conv), "meet at sevn");
    edit(&mut p, true, "e1", &mine, "meet at seven");
    assert_eq!(p.alice.outcome(&p.a, "e1"), Some(OutcomeClass::Committed));
    let alice = timeline(&p.alice, &p.a, &p.a_conv);
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    assert_eq!(alice.len(), 1);
    assert_eq!(edited_of(&alice, "meet at seven"), Some(true));
    assert_eq!(edited_of(&bob, "meet at seven"), Some(true));
    assert!(edited_of(&bob, "meet at sevn").is_none());
    // A second edit wins over the first, and the message keeps its place.
    edit(&mut p, true, "e2", &mine, "meet at eight");
    assert_eq!(
        edited_of(&timeline(&p.bob, &p.b, &p.b_conv), "meet at eight"),
        Some(true)
    );
    // A message never edited carries no marker.
    send(&mut p, true, "m2", "plain", None);
    assert_eq!(
        edited_of(&timeline(&p.bob, &p.b, &p.b_conv), "plain"),
        Some(false)
    );
}

#[test]
fn only_the_author_can_edit_or_delete_and_a_bad_edit_is_refused() {
    let mut p = active_pair();
    send(&mut p, true, "m1", "alice says", None);
    let theirs = id_of(&timeline(&p.bob, &p.b, &p.b_conv), "alice says");
    edit(&mut p, false, "e1", &theirs, "bob rewrites");
    rejected(&p.bob, &p.b, "e1", RejectReason::NotFound);
    delete(&mut p, false, "d1", &theirs);
    rejected(&p.bob, &p.b, "d1", RejectReason::NotFound);
    let mine = id_of(&timeline(&p.alice, &p.a, &p.a_conv), "alice says");
    edit(&mut p, true, "e2", &mine, "   ");
    rejected(&p.alice, &p.a, "e2", RejectReason::Invalid);
    edit(&mut p, true, "e3", &mine, &"x".repeat(8001));
    rejected(&p.alice, &p.a, "e3", RejectReason::Invalid);
    let bogus = format!("msg-{}", "ab".repeat(16));
    edit(&mut p, true, "e4", &bogus, "x");
    rejected(&p.alice, &p.a, "e4", RejectReason::NotFound);
    assert!(edited_of(&timeline(&p.bob, &p.b, &p.b_conv), "alice says").is_some());
}

#[test]
fn delete_for_everyone_removes_the_message_for_both_and_a_reply_to_it_shows_unavailable() {
    let mut p = active_pair();
    send(&mut p, true, "m1", "oops wrong chat", None);
    let on_bob = id_of(&timeline(&p.bob, &p.b, &p.b_conv), "oops wrong chat");
    send(&mut p, false, "m2", "what?", Some(&on_bob));
    react(&mut p, false, "r1", &on_bob, "\u{1F44D}", true);
    let mine = id_of(&timeline(&p.alice, &p.a, &p.a_conv), "oops wrong chat");
    delete(&mut p, true, "d1", &mine);
    assert_eq!(p.alice.outcome(&p.a, "d1"), Some(OutcomeClass::Committed));
    let alice = timeline(&p.alice, &p.a, &p.a_conv);
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    for t in [&alice, &bob] {
        assert_eq!(t.len(), 1, "only the reply is left");
        let r = reply_of(t, "what?").expect("the reply keeps its quote block");
        assert!(!r.available && r.preview.is_empty());
    }
    // The text is gone from the stored record, not just hidden.
    let st = common::app_state(&p.bob, &p.b);
    assert!(!st.to_string().contains("oops wrong chat"));
    // A deleted message cannot be edited, reacted to or replied to.
    edit(&mut p, true, "e1", &mine, "back again");
    rejected(&p.alice, &p.a, "e1", RejectReason::NotFound);
    send(&mut p, false, "m3", "x", Some(&on_bob));
    rejected(&p.bob, &p.b, "m3", RejectReason::NotFound);
}

fn edit_event(au: &Author, id: u8, ms: u64, target: [u8; 16], text: &str) -> Vec<u8> {
    Header {
        event_id: [id; 16],
        conversation_id: au.canon,
        author_account: au.acct,
        author_device: au.dev,
        clock: Hlc {
            physical_ms: ms,
            logical: 0,
        },
        kind: events::K_EDIT,
        body: V::M(vec![
            (0, V::B(target.to_vec())),
            (1, events::rich_text(text)),
        ]),
    }
    .encode()
}

#[test]
fn an_early_delete_applies_when_its_message_arrives_after_restart() {
    let mut p = active_pair();
    let au = alice_as_author(&p);
    let event = |event_id, kind, body, physical_ms| {
        Header {
            event_id,
            conversation_id: au.canon,
            author_account: au.acct,
            author_device: au.dev,
            clock: Hlc {
                physical_ms,
                logical: 0,
            },
            kind,
            body,
        }
        .encode()
    };
    let target = [8; 16];
    alice_sends(
        &mut p,
        &event(
            [9; 16],
            events::K_DELETE,
            V::M(vec![(0, V::B(target.to_vec()))]),
            1_790_000_000_100,
        ),
    );
    assert!(timeline(&p.bob, &p.b, &p.b_conv).is_empty());
    p.b = p.bob.restart().remove(0);
    alice_sends(
        &mut p,
        &event(
            target,
            events::K_CREATE,
            events::message_create_body_with(Some("initial"), vec![]),
            1_790_000_000_000,
        ),
    );
    assert!(timeline(&p.bob, &p.b, &p.b_conv).is_empty());
}

#[test]
fn reordered_edits_converge_on_the_latest_and_a_stale_edit_changes_nothing() {
    let mut p = active_pair();
    let au = alice_as_author(&p);
    let create = Header {
        event_id: [8; 16],
        conversation_id: au.canon,
        author_account: au.acct,
        author_device: au.dev,
        clock: Hlc {
            physical_ms: 1_790_000_000_000,
            logical: 0,
        },
        kind: events::K_CREATE,
        body: events::message_create_body_with(Some("v1"), vec![]),
    }
    .encode();
    alice_sends(&mut p, &create);
    // v3 arrives before v2: v3 stands, the older v2 cannot overwrite it.
    alice_sends(
        &mut p,
        &edit_event(&au, 41, 1_790_000_000_300, [8; 16], "v3"),
    );
    alice_sends(
        &mut p,
        &edit_event(&au, 42, 1_790_000_000_200, [8; 16], "v2"),
    );
    let bob = timeline(&p.bob, &p.b, &p.b_conv);
    assert_eq!(edited_of(&bob, "v3"), Some(true));
    assert_eq!(bob.len(), 1);
    // An edit that would leave nothing to show is ignored.
    alice_sends(
        &mut p,
        &edit_event(&au, 43, 1_790_000_000_400, [8; 16], " "),
    );
    assert_eq!(
        edited_of(&timeline(&p.bob, &p.b, &p.b_conv), "v3"),
        Some(true)
    );
}
