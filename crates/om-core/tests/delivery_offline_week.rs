// SPDX-License-Identifier: MPL-2.0
//! Reliable delivery after a long time without signal: a 1:1 message written while the sender could not reach the Home
//! for more than a week is sealed afresh when it finally goes out, so the Home neither refuses it as `expired` nor keeps
//! it for less than a full retention from the day it arrives (SEALED_SENDER_DELIVERY_PROFILE section 7: a newly sealed
//! wrapper with a fresh `delivery_id`; the inner EventID dedupes). A short outage keeps the exact-retry bytes.

mod common;

use common::{app_state, create_profile};
use om_core::api::*;
use om_core::crypto::cbor;
use om_core::runtime::{LOOPBACK_RELAY_URI, LoopbackNetwork, Runtime, settle_all};

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// Core's `WRAPPER_TTL_S` and `WRAPPER_REFRESH_S`.
const WRAPPER_TTL_S: u64 = 7 * 24 * 60 * 60;
const WRAPPER_REFRESH_S: u64 = 24 * 60 * 60;

/// Key 7 (`expires_at`) of a `SealedDeliveryEnvelope` (type 23), readable without any key.
fn wrapper_expiry(b: &[u8]) -> Option<u64> {
    let v = cbor::decode(b).ok()?;
    (v.get(0).ok()?.u().ok()? == 23).then_some(())?;
    v.get(7).ok()?.u().ok()
}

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

    fn delivery(&self, text: &str) -> DeliveryState {
        let v: ConversationView = self.alice.query(Query::GetConversationView {
            ctx: self.a.clone(),
            conversation_id: self.conv(),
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

    /// The bytes of every 1:1 deposit still queued on Alice's device.
    fn queued_wrappers(&self) -> Vec<Vec<u8>> {
        let app = app_state(&self.alice, &self.a);
        app["outbox"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["failover"].is_object())
            .filter_map(|e| e["call"]["bytes"].as_str())
            .map(|h| om_core::crypto::unhex(h).unwrap())
            .collect()
    }
}

fn is_pending(d: &DeliveryState) -> bool {
    matches!(
        d,
        DeliveryState::PendingNetwork | DeliveryState::PendingReconciliation
    )
}

#[test]
fn a_message_written_a_week_offline_still_arrives() {
    let mut d = Duo::new();
    d.net.set_home_clock(Some(d.alice.clock.get() / 1000));
    d.net.block_home(LOOPBACK_RELAY_URI);
    d.send_alice("written without signal");
    d.alice.flush_net(&d.a);
    assert!(is_pending(&d.delivery("written without signal")));
    let queued = d.queued_wrappers();
    assert_eq!(queued.len(), 1, "one sealed deposit waits on the device");

    // Eight days later the phone finds signal again. The wrapper sealed on day 0 is past its own expiry.
    d.advance(8 * DAY_MS);
    d.net.unblock_home(LOOPBACK_RELAY_URI);
    d.settle();

    assert!(
        d.bob_texts()
            .contains(&"written without signal".to_string()),
        "the message reaches Bob"
    );
    let state = d.delivery("written without signal");
    assert!(
        matches!(state, DeliveryState::Sent | DeliveryState::Delivered),
        "not failed: {state:?}"
    );
    // What the Home stored was sealed afresh: its expiry runs a full week from the day it arrived.
    let now_s = d.alice.clock.get() / 1000;
    let stored = d
        .net
        .all_deposited_bytes()
        .into_iter()
        .filter_map(|b| wrapper_expiry(&b))
        .max()
        .unwrap();
    assert!(stored + WRAPPER_REFRESH_S >= now_s + WRAPPER_TTL_S);
    assert!(!d.net.all_deposited_bytes().contains(&queued[0]));
}

#[test]
fn a_home_that_refuses_the_old_wrapper_gets_a_fresh_one() {
    // The refusal path alone: the device hands the old wrapper out before anything else runs, the Home answers
    // `expired`, and Core seals afresh instead of failing the message.
    let mut d = Duo::new();
    d.net.block_home(LOOPBACK_RELAY_URI);
    d.send_alice("late");
    d.alice.flush_net(&d.a);
    let old = d.queued_wrappers().remove(0);
    d.advance(8 * DAY_MS);
    d.net.unblock_home(LOOPBACK_RELAY_URI);
    // One drain only: the expired wrapper goes out and is refused.
    d.alice.flush_net(&d.a);
    let after = d.queued_wrappers();
    assert!(
        is_pending(&d.delivery("late")) || after.is_empty(),
        "never rejected: {:?}",
        d.delivery("late")
    );
    assert!(
        !after.contains(&old),
        "the expired bytes are not sent again"
    );
    d.settle();
    assert!(d.bob_texts().contains(&"late".to_string()));
}

#[test]
fn a_short_outage_retries_the_exact_same_bytes() {
    let mut d = Duo::new();
    d.net.set_home_clock(Some(d.alice.clock.get() / 1000));
    d.net.block_home(LOOPBACK_RELAY_URI);
    d.send_alice("brief");
    d.alice.flush_net(&d.a);
    let first = d.queued_wrappers();
    d.advance(6 * 60 * 60 * 1000);
    d.alice.flush_net(&d.a);
    assert_eq!(
        d.queued_wrappers(),
        first,
        "under a day old: exact retry, no reseal"
    );
    d.net.unblock_home(LOOPBACK_RELAY_URI);
    d.settle();
    assert!(d.net.all_deposited_bytes().contains(&first[0]));
    assert!(d.bob_texts().contains(&"brief".to_string()));
}
