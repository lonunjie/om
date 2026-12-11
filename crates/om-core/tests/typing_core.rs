// SPDX-License-Identifier: MPL-2.0
//! Typing hints at the Core boundary (ADR-0288 adopting ADR-0235; TYPE-03): both switches off by default and after a restart;
//! each direction is its own switch; Maximum Privacy needs the separate acknowledgement; only an active, unblocked 1:1
//! relationship with a pair seed qualifies; and no typing step reaches the network or a Home.

mod common;

use om_core::api::*;
use om_core::host::Step;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};
use om_core::typing::{ACK_TTL_MS, AcknowledgementNeeded, TypingPrefs};

struct Pair {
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
        alice,
        bob,
        a,
        b,
        a_conv,
        b_conv,
    }
}

fn set(
    rt: &mut Runtime,
    ctx: &ProfileExecutionContext,
    p: TypingPrefs,
    ticket: Option<u64>,
) -> Result<TypingPrefs, AcknowledgementNeeded> {
    let (r, commit) = rt.core.typing_prefs_set(ctx, p, ticket).unwrap();
    assert!(rt.settle(&Step {
        commit,
        handle: None
    }));
    r
}

const BOTH: TypingPrefs = TypingPrefs {
    send: true,
    show: true,
};

#[test]
fn type_03_off_by_default_on_by_choice_and_kept_across_restart() {
    let mut p = active_pair();
    assert_eq!(
        p.alice.core.typing_prefs(&p.a).unwrap(),
        TypingPrefs::default()
    );
    let a = p.alice.core.typing_allowed(&p.a, &p.a_conv).unwrap();
    assert!(!a.send && !a.show, "nothing until the person turns it on");

    let show_only = TypingPrefs {
        send: false,
        show: true,
    };
    assert_eq!(set(&mut p.alice, &p.a, show_only, None), Ok(show_only));
    let a = p.alice.core.typing_allowed(&p.a, &p.a_conv).unwrap();
    assert!(a.show && !a.send, "showing never turns sending on");

    assert_eq!(set(&mut p.alice, &p.a, BOTH, None), Ok(BOTH));
    let ctxs = p.alice.restart();
    let a_ctx = ctxs.into_iter().next().unwrap();
    assert_eq!(
        p.alice.core.typing_prefs(&a_ctx).unwrap(),
        BOTH,
        "the choice is durable"
    );
    // The other person's choice is theirs: still off.
    let b = p.bob.core.typing_allowed(&p.b, &p.b_conv).unwrap();
    assert!(!b.send && !b.show);
}

#[test]
fn type_03_only_a_live_one_to_one_relationship_qualifies() {
    let mut p = active_pair();
    set(&mut p.bob, &p.b, BOTH, None).unwrap();
    let a = p
        .bob
        .core
        .typing_allowed(&p.b, "no-such-conversation")
        .unwrap();
    assert!(
        !a.send && !a.show,
        "a Room or an unknown channel never qualifies"
    );
    let chat: ConversationView = p.bob.query(Query::GetConversationView {
        ctx: p.b.clone(),
        conversation_id: p.b_conv.clone(),
    });
    let confirmation =
        common::confirmation(&mut p.bob, &p.b, "BlockPerson", &chat.summary.person_id);
    p.bob.dispatch(
        &p.b,
        "block",
        IntentBody::BlockPerson {
            person_id: chat.summary.person_id,
            scope: BlockScope::Local,
            confirmation,
        },
    );
    let a = p.bob.core.typing_allowed(&p.b, &p.b_conv).unwrap();
    assert!(
        !a.send && !a.show,
        "blocking ends typing in both directions"
    );
}

#[test]
fn type_03_maximum_privacy_needs_the_separate_acknowledgement_and_carries_no_channel() {
    let mut p = active_pair();
    let code = serde_json::to_value(PrivacyPolicyLevel::Maximum).unwrap();
    let token = common::confirmation(
        &mut p.alice,
        &p.a,
        "ChangePrivacyPolicy",
        code.as_str().unwrap(),
    );
    p.alice.dispatch(
        &p.a,
        "max",
        IntentBody::ChangePrivacyPolicy {
            policy: PrivacyPolicyLevel::Maximum,
            confirmation: token,
        },
    );
    assert_eq!(p.alice.outcome(&p.a, "max"), Some(OutcomeClass::Committed));
    let Err(AcknowledgementNeeded { ticket }) = set(&mut p.alice, &p.a, BOTH, None) else {
        panic!("Maximum Privacy asks first");
    };
    assert_eq!(
        p.alice.core.typing_prefs(&p.a).unwrap(),
        TypingPrefs::default(),
        "a refusal changes nothing"
    );
    // A ticket names exactly the change it was minted for: a different change spends it and asks again.
    let send_only = TypingPrefs {
        send: true,
        show: false,
    };
    let Err(AcknowledgementNeeded { ticket: second }) =
        set(&mut p.alice, &p.a, send_only, Some(ticket))
    else {
        panic!("another change needs its own acknowledgement");
    };
    assert_ne!(second, ticket);
    // The spent ticket is gone, even for the change it was minted for.
    assert!(set(&mut p.alice, &p.a, send_only, Some(ticket)).is_err());
    // A made-up ticket is no acknowledgement.
    assert!(set(&mut p.alice, &p.a, BOTH, Some(9_999)).is_err());
    let Err(AcknowledgementNeeded { ticket: fresh }) = set(&mut p.alice, &p.a, BOTH, None) else {
        panic!("asks again");
    };
    assert_eq!(set(&mut p.alice, &p.a, BOTH, Some(fresh)), Ok(BOTH));
    // Turning off never asks.
    assert_eq!(
        set(&mut p.alice, &p.a, TypingPrefs::default(), None),
        Ok(TypingPrefs::default())
    );
    // A ticket lapses.
    let Err(AcknowledgementNeeded { ticket: old }) = set(&mut p.alice, &p.a, BOTH, None) else {
        panic!("asks again");
    };
    p.alice.tick(ACK_TTL_MS + 1);
    assert!(
        set(&mut p.alice, &p.a, BOTH, Some(old)).is_err(),
        "an expired ticket is refused"
    );
    // The direct channel itself is not available at this level (ADR-0158 section 9), so nothing qualifies anyway.
    let a = p.alice.core.typing_allowed(&p.a, &p.a_conv).unwrap();
    assert!(!a.send && !a.show);
}

#[test]
fn type_03_no_typing_step_reaches_the_network() {
    let net = LoopbackNetwork::default();
    let mut rt = Runtime::new("solo", &net);
    let ctx = common::create_profile(&mut rt, "p", "Solo");
    let before = (net.deposit_count(), net.deposit_log().len());
    set(&mut rt, &ctx, BOTH, None).unwrap();
    rt.core.typing_allowed(&ctx, "anything").unwrap();
    assert_eq!(rt.flush_net(&ctx), 0, "no network operation was queued");
    assert_eq!((net.deposit_count(), net.deposit_log().len()), before);
}
