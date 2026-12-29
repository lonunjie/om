// SPDX-License-Identifier: MPL-2.0
//! A quiet 1:1 chat keeps working past its first delivery keys (ADR-0350). Each side's routes and delivery keys last 90
//! days; before this, nothing renewed them, so every chat stopped at day 90 ("no route" on send). Now each device
//! publishes the next RelaySet version with the same routes and fresh keys at half their life, and sends it again
//! about weekly until the contact acknowledges it, so a contact who was away when it first went out still learns it.

mod common;

use common::{app_state, create_profile};
use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
struct Duo {
    net: LoopbackNetwork,
    alice: Runtime,
    bob: Runtime,
    a: ProfileExecutionContext,
    b: ProfileExecutionContext,
}

impl Duo {
    fn new() -> Self {
        let net = LoopbackNetwork::default();
        let mut alice = Runtime::new("alice", &net);
        let mut bob = Runtime::new("bob", &net);
        let a = create_profile(&mut alice, "p-alice", "Alice");
        let b = create_profile(&mut bob, "p-bob", "Bob");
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
        let req = alice
            .query::<Vec<IntroductionRequest>>(Query::GetIntroductions { ctx: a.clone() })
            .remove(0);
        alice.dispatch(
            &a,
            "ok",
            IntentBody::AcceptIntroduction { request_id: req.id },
        );
        settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
        let mut d = Duo {
            net,
            alice,
            bob,
            a,
            b,
        };
        d.send_alice("hello");
        d.settle();
        assert!(d.bob_texts().contains(&"hello".to_string()));
        d
    }

    fn conv(&self) -> ConversationId {
        self.alice
            .query::<Vec<ConversationSummary>>(Query::GetConversationList {
                ctx: self.a.clone(),
            })[0]
            .id
            .clone()
    }

    fn send_alice(&mut self, text: &str) {
        let conversation_id = self.conv();
        self.alice.dispatch(
            &self.a,
            &format!("m-{text}"),
            IntentBody::SendMessage {
                conversation_id,
                draft: Draft {
                    text: text.into(),
                    reply_to: None,
                    topic_id: None,
                    thread_root_id: None,
                },
            },
        );
    }

    fn settle(&mut self) {
        settle_all(&mut [(&mut self.alice, &self.a), (&mut self.bob, &self.b)]);
    }

    /// Both devices and the Home move on together (wall clocks agree; only the sender's network was gone).
    fn advance(&mut self, ms: u64) {
        self.alice.tick(ms);
        self.bob.tick(ms);
        self.net.set_home_clock(Some(self.alice.clock.get() / 1000));
    }

    fn bob_texts(&self) -> Vec<String> {
        let app = app_state(&self.bob, &self.b);
        app["relationships"]
            .as_object()
            .unwrap()
            .values()
            .flat_map(|r| r["messages"].as_array().cloned().unwrap_or_default())
            .filter_map(|m| m["text"].as_str().map(str::to_string))
            .collect()
    }

    fn send_bob(&mut self, text: &str) {
        let conversation_id =
            self.bob
                .query::<Vec<ConversationSummary>>(Query::GetConversationList {
                    ctx: self.b.clone(),
                })[0]
                .id
                .clone();
        self.bob.dispatch(
            &self.b,
            &format!("m-{text}"),
            IntentBody::SendMessage {
                conversation_id,
                draft: Draft {
                    text: text.into(),
                    reply_to: None,
                    topic_id: None,
                    thread_root_id: None,
                },
            },
        );
    }

    fn alice_texts(&self) -> Vec<String> {
        texts(&self.alice, &self.a)
    }

    /// One day passes; only Alice's device runs and polls (Bob's phone is off). The Home drops what outlived its wrapper.
    fn alice_only_day(&mut self) {
        self.advance(DAY_MS);
        settle_all(&mut [(&mut self.alice, &self.a)]);
        self.net.drop_expired_queued(self.alice.clock.get() / 1000);
    }

    /// One day passes with both devices running.
    fn day(&mut self) {
        self.advance(DAY_MS);
        self.settle();
        self.net.drop_expired_queued(self.alice.clock.get() / 1000);
    }

    fn receive_keys(&self, rt: &Runtime, ctx: &ProfileExecutionContext) -> usize {
        app_state(rt, ctx)["relationships"]
            .as_object()
            .unwrap()
            .values()
            .map(|r| r["myDelivery"].as_array().map_or(0, Vec::len))
            .sum()
    }
}

fn texts(rt: &Runtime, ctx: &ProfileExecutionContext) -> Vec<String> {
    let app = app_state(rt, ctx);
    app["relationships"]
        .as_object()
        .unwrap()
        .values()
        .flat_map(|r| r["messages"].as_array().cloned().unwrap_or_default())
        .filter_map(|m| m["text"].as_str().map(str::to_string))
        .collect()
}

fn both_ways(d: &mut Duo, tag: &str) {
    let (to_bob, to_alice) = (format!("{tag} to bob"), format!("{tag} to alice"));
    d.send_alice(&to_bob);
    d.send_bob(&to_alice);
    d.settle();
    assert!(d.bob_texts().contains(&to_bob), "{to_bob} arrives");
    assert!(d.alice_texts().contains(&to_alice), "{to_alice} arrives");
}

#[test]
fn a_quiet_chat_still_delivers_both_ways_long_after_its_first_keys_end() {
    let mut d = Duo::new();
    for _ in 0..100 {
        d.day();
    }
    both_ways(&mut d, "day 100");
    for _ in 100..200 {
        d.day();
    }
    both_ways(&mut d, "day 200");
    assert!(
        !d.lost(&d.alice, &d.a),
        "a renewed chat is never called lost"
    );
    // Ended keys are dropped: each side holds at most its current and its previous key for its one route.
    assert!(d.receive_keys(&d.alice, &d.a) <= 2);
    assert!(d.receive_keys(&d.bob, &d.b) <= 2);
}

#[test]
fn a_contact_away_when_the_keys_renew_learns_them_on_return() {
    let mut d = Duo::new();
    for _ in 0..40 {
        d.day();
    }
    // Bob's phone is off from day 40 to day 80. Alice renews on day 45; the Home drops that first copy a week later,
    // and Alice sends it again about weekly.
    for _ in 40..80 {
        d.alice_only_day();
    }
    for _ in 80..95 {
        d.day();
    }
    // Day 95: Alice's first keys ended on day 90. Bob can still reach her because he learned the renewed ones.
    both_ways(&mut d, "day 95");
}

impl Duo {
    /// One day passes with both phones off: neither device runs; the Home drops what outlived its wrapper.
    fn both_off_day(&mut self) {
        self.advance(DAY_MS);
        self.net.drop_expired_queued(self.alice.clock.get() / 1000);
    }

    fn lost(&self, rt: &Runtime, ctx: &ProfileExecutionContext) -> bool {
        rt.query::<Vec<ConversationSummary>>(Query::GetConversationList { ctx: ctx.clone() })[0]
            .lost
    }

    fn conversations(&self, rt: &Runtime, ctx: &ProfileExecutionContext) -> Vec<ConversationId> {
        rt.query::<Vec<ConversationSummary>>(Query::GetConversationList { ctx: ctx.clone() })
            .into_iter()
            .map(|c| c.id)
            .collect()
    }
}

fn history(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<String> {
    app_state(rt, ctx)["relationshipHistory"][conv]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|m| m["text"].as_str().map(str::to_string))
        .collect()
}

/// Both phones off from day 40 to day 140, so every route and delivery key either side knows for the other ended on
/// day 90 and neither can seal to the other (ADR-0352).
fn both_away_until_day_140(d: &mut Duo) {
    for _ in 0..40 {
        d.day();
    }
    for _ in 40..140 {
        d.both_off_day();
    }
    d.settle();
    // Each side is told before anything is typed (ADR-0352).
    assert!(d.lost(&d.alice, &d.a) && d.lost(&d.bob, &d.b));
    d.send_alice("lost to bob");
    d.settle();
    assert!(!d.bob_texts().contains(&"lost to bob".to_string()));
}

/// After the fresh introduction: the same one chat on each side, its history kept, delivering both ways and renewing.
fn back_in_the_same_chat(d: &mut Duo, conv_a: &[ConversationId], conv_b: &[ConversationId]) {
    d.day();
    assert!(!d.lost(&d.alice, &d.a) && !d.lost(&d.bob, &d.b));
    assert_eq!(
        d.conversations(&d.alice, &d.a),
        conv_a,
        "Alice keeps one chat, the old one"
    );
    assert_eq!(
        d.conversations(&d.bob, &d.b),
        conv_b,
        "Bob keeps one chat, the old one"
    );
    // The old chat's messages stay in the same thread, read-only, as for a contact who recovered their account.
    assert!(
        history(&d.bob, &d.b, &conv_b[0]).contains(&"hello".to_string()),
        "Bob keeps the history"
    );
    assert!(
        history(&d.alice, &d.a, &conv_a[0]).contains(&"hello".to_string()),
        "Alice keeps the history"
    );
    both_ways(d, "day 141");
    for _ in 141..240 {
        d.day();
    }
    both_ways(d, "day 240");
}

fn accept_the_request(d: &mut Duo) {
    let req = d
        .alice
        .query::<Vec<IntroductionRequest>>(Query::GetIntroductions { ctx: d.a.clone() })
        .remove(0);
    d.alice.dispatch(
        &d.a,
        "ok-back",
        IntentBody::AcceptIntroduction { request_id: req.id },
    );
    d.settle();
}

/// A fresh invitation between the same two accounts brings the old chat back: same conversation, same history, and
/// no second chat.
#[test]
fn both_phones_off_for_three_months_come_back_in_the_same_chat_through_a_fresh_invitation() {
    let mut d = Duo::new();
    let (conv_a, conv_b) = (
        d.conversations(&d.alice, &d.a),
        d.conversations(&d.bob, &d.b),
    );
    both_away_until_day_140(&mut d);
    // Alice shares a new invite through any other channel; Bob opens it and Alice accepts, as for any new contact.
    d.alice.dispatch(&d.a, "inv-back", IntentBody::CreateInvite);
    d.alice.flush_net(&d.a);
    let link = d
        .alice
        .query::<Option<InviteView>>(Query::GetInvite {
            ctx: d.a.clone(),
            operation_id: "inv-back".into(),
        })
        .unwrap()
        .link;
    d.bob
        .dispatch(&d.b, "acc-back", IntentBody::AcceptInvitation { link });
    d.settle();
    accept_the_request(&mut d);
    back_in_the_same_chat(&mut d, &conv_a, &conv_b);
}

/// The same through Alice's published address: Bob looks up alice@loopback.test and asks again.
#[test]
fn both_phones_off_for_three_months_come_back_in_the_same_chat_through_an_address() {
    let mut d = Duo::new();
    d.alice.dispatch(
        &d.a,
        "pub",
        IntentBody::PublishAddress {
            name: "Alice".into(),
            domain: None,
        },
    );
    d.alice.flush_net(&d.a);
    let (conv_a, conv_b) = (
        d.conversations(&d.alice, &d.a),
        d.conversations(&d.bob, &d.b),
    );
    both_away_until_day_140(&mut d);
    d.bob.dispatch(
        &d.b,
        "find",
        IntentBody::FindAddress {
            address: "alice@loopback.test".into(),
        },
    );
    d.settle();
    d.bob.dispatch(
        &d.b,
        "req",
        IntentBody::RequestContactByAddress {
            lookup_operation_id: "find".into(),
        },
    );
    d.settle();
    accept_the_request(&mut d);
    back_in_the_same_chat(&mut d, &conv_a, &conv_b);
}
