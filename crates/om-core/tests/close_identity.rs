// SPDX-License-Identifier: MPL-2.0
//! ADR-0294: "Delete this identity". A sole controller signs its AccountRetirement; the contact verifies it, shows the
//! chat as closed and sends nothing more; the closed profile refuses every intent and lists its Home queues to retire.

mod common;

use common::confirmation;
use common::history_world::World;
use om_core::api::*;

fn summary(rt: &om_core::runtime::Runtime, ctx: &ProfileExecutionContext) -> ConversationSummary {
    let l: Vec<ConversationSummary> = rt.query(Query::GetConversationList { ctx: ctx.clone() });
    l.into_iter().next().unwrap()
}

fn send(w: &mut World, alice: bool, op: &str) -> Option<OutcomeClass> {
    let (rt, ctx, conv) = if alice {
        (&mut w.alice, &w.a, w.a_conv.clone())
    } else {
        (&mut w.carol, &w.c, w.c_conv.clone())
    };
    rt.dispatch(
        ctx,
        op,
        IntentBody::SendMessage {
            conversation_id: conv,
            draft: Draft {
                text: "still there?".into(),
                reply_to: None,
                topic_id: None,
                thread_root_id: None,
            },
        },
    );
    rt.outcome(ctx, op)
}

#[test]
fn closing_an_identity_reaches_the_contact_and_ends_everything() {
    let mut w = World::new("close");
    w.talk(1);
    let account = summary(&w.carol, &w.c).peer_account.unwrap();
    assert!(!summary(&w.carol, &w.c).closed);
    let devices =
        |w: &World| -> DevicesView { w.alice.query(Query::GetDevices { ctx: w.a.clone() }) };
    assert_eq!(devices(&w).account_id.as_deref(), Some(account.as_str()));
    assert!(devices(&w).can_close_identity);
    assert!(
        w.alice
            .core
            .closed_identity_queues(&w.a)
            .unwrap()
            .is_empty()
    );

    // The confirmation names the identity: one issued for another account does not close this one.
    let wrong = confirmation(&mut w.alice, &w.a, "CloseIdentity", &"11".repeat(32));
    w.alice.dispatch(
        &w.a,
        "close-wrong",
        IntentBody::CloseIdentity {
            account_id: account.clone(),
            confirmation: wrong,
        },
    );
    assert_eq!(
        w.alice.outcome(&w.a, "close-wrong"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Unauthorized
        })
    );

    w.alice.dispatch(&w.a, "inv2", IntentBody::CreateInvite);
    w.settle();
    let invite = |w: &World| {
        w.alice.query::<Option<InviteView>>(Query::GetInvite {
            ctx: w.a.clone(),
            operation_id: "inv2".into(),
        })
    };
    assert!(invite(&w).is_some());
    let token = confirmation(&mut w.alice, &w.a, "CloseIdentity", &account);
    w.alice.dispatch(
        &w.a,
        "close",
        IntentBody::CloseIdentity {
            account_id: account.clone(),
            confirmation: token,
        },
    );
    assert_eq!(
        w.alice.outcome(&w.a, "close"),
        Some(OutcomeClass::Committed)
    );
    w.settle();

    // The open invitation was revoked at the Home with it.
    assert!(invite(&w).is_none());
    // Carol verified it: the chat shows closed and nothing more can be sent.
    assert!(summary(&w.carol, &w.c).closed);
    assert_eq!(
        send(&mut w, false, "after"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Unavailable
        })
    );

    // Alice's profile takes nothing more, and lists the queues its host retires before wiping.
    assert_eq!(
        send(&mut w, true, "after-a"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Revoked
        })
    );
    assert!(!devices(&w).can_close_identity);
    let queues = w.alice.core.closed_identity_queues(&w.a).unwrap();
    assert!(!queues.is_empty());
    assert!(
        queues
            .iter()
            .all(|q| q.request_id.len() == 32 && q.mailbox.len() == 32)
    );
    assert_eq!(queues, w.alice.core.closed_identity_queues(&w.a).unwrap());
}

#[test]
fn a_linked_device_closes_with_the_identity() {
    let mut w = World::new("close-linked");
    let account = summary(&w.carol, &w.c).peer_account.unwrap();
    assert_eq!(w.link(), Some(OutcomeClass::Committed));
    w.settle();
    // The linked phone is a messaging device: Alice's controller alone holds the vote.
    let token = confirmation(&mut w.alice, &w.a, "CloseIdentity", &account);
    w.alice.dispatch(
        &w.a,
        "close",
        IntentBody::CloseIdentity {
            account_id: account,
            confirmation: token,
        },
    );
    assert_eq!(
        w.alice.outcome(&w.a, "close"),
        Some(OutcomeClass::Committed)
    );
    w.settle();
    assert!(summary(&w.carol, &w.c).closed);
    // The phone verified the retirement against its own head and takes nothing more either.
    w.phone.dispatch(&w.n, "after-n", IntentBody::CreateInvite);
    assert_eq!(
        w.phone.outcome(&w.n, "after-n"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Revoked
        })
    );
}
