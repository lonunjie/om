// SPDX-License-Identifier: MPL-2.0
//! ADR-0311: Core names the mailboxes it polls for a one-to-one chat, so the host can stop closed-app alerts for a muted
//! chat. Only the asked chats' own mailboxes; unknown ids give nothing.

mod common;

use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

#[test]
fn a_chat_names_exactly_the_mailboxes_this_install_polls_for_it() {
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
    let intros = common::intros(&mut alice, &a);
    alice.dispatch(
        &a,
        "i",
        IntentBody::AcceptIntroduction {
            request_id: intros[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);

    let list: Vec<ConversationSummary> = alice.query(Query::GetConversationList { ctx: a.clone() });
    let conv = list[0].id.clone();
    let boxes = |ids: Vec<String>| -> Vec<String> {
        alice.query(Query::GetConversationMailboxes {
            ctx: a.clone(),
            conversation_ids: ids,
        })
    };

    let state = common::app_state(&alice, &a);
    let rel = &state["relationships"][&conv];
    let mut expected: Vec<String> = rel["myBoxes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|b| b["closed"] != true)
        .map(|b| b["mailbox"].as_str().unwrap().to_string())
        .chain(std::iter::once(
            rel["myMailbox"].as_str().unwrap().to_string(),
        ))
        .collect();
    expected.sort();
    expected.dedup();

    let got = boxes(vec![conv.clone()]);
    assert!(!got.is_empty());
    assert!(
        got.iter()
            .all(|m| m.len() == 32 && m.chars().all(|c| c.is_ascii_hexdigit()))
    );
    assert_eq!(got, expected);
    assert_eq!(boxes(vec![conv.clone(), conv.clone()]), expected);
    assert!(boxes(vec!["no-such-chat".into()]).is_empty());
    assert!(boxes(vec![]).is_empty());
    // Bob's chat is his own: Alice's query never names his mailboxes.
    let bobs: Vec<ConversationSummary> = bob.query(Query::GetConversationList { ctx: b.clone() });
    let bob_boxes: Vec<String> = bob.query(Query::GetConversationMailboxes {
        ctx: b.clone(),
        conversation_ids: vec![bobs[0].id.clone()],
    });
    assert!(bob_boxes.iter().all(|m| !got.contains(m)));
}
