// SPDX-License-Identifier: MPL-2.0
//! ADR-0408: what one of the account's devices sends to another of them rings nothing there.

mod common;

use common::linked_world::{CAROL, LAPTOP, PHONE, World};
use om_core::api::*;

fn send(w: &mut World, from: usize, op: &str, conversation_id: &str, text: &str) {
    w.dispatch(
        from,
        op,
        IntentBody::SendMessage {
            conversation_id: conversation_id.to_string(),
            draft: Draft {
                text: text.into(),
                reply_to: None,
            },
        },
    );
    w.settle();
    w.settle();
}

fn texts(w: &World, who: usize) -> Vec<String> {
    let p = &w.p[who];
    let chats: Vec<ConversationSummary> =
        p.rt.query(Query::GetConversationList { ctx: p.ctx.clone() });
    chats
        .into_iter()
        .flat_map(|c| {
            p.rt.query::<ConversationView>(Query::GetConversationView {
                ctx: p.ctx.clone(),
                conversation_id: c.id,
            })
            .timeline
        })
        .map(|t| match t {
            TimelineItem::Outgoing { text, .. } | TimelineItem::Incoming { text, .. } => text,
        })
        .collect()
}

/// Deposits that would wake a closed app.
fn loud(w: &World) -> u64 {
    w.net.deposit_count() - w.net.quiet_count()
}

#[test]
fn a_message_sent_from_one_device_rings_the_other_person_only() {
    let mut w = World::new("own-quiet");
    w.link(PHONE);
    let (conv, _) = w.meet(LAPTOP, CAROL);
    w.settle();
    w.settle();

    let before = loud(&w);
    send(&mut w, LAPTOP, "first", &conv, "see you at three");
    assert_eq!(loud(&w) - before, 1, "Carol only, not the phone");
    assert!(texts(&w, PHONE).iter().any(|t| t == "see you at three"));
}

#[test]
fn an_older_beacon_still_gets_the_copy_to_the_other_device() {
    let mut w = World::new("own-quiet-old");
    w.link(PHONE);
    let (conv, _) = w.meet(LAPTOP, CAROL);
    w.settle();
    w.net.refuse_quiet(true);

    send(&mut w, LAPTOP, "old", &conv, "still arrives");
    assert!(texts(&w, PHONE).iter().any(|t| t == "still arrives"));
    assert!(texts(&w, CAROL).iter().any(|t| t == "still arrives"));
}
