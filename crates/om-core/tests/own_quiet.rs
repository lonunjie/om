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
                topic_id: None,
                thread_root_id: None,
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

/// Laptop and phone on one account, both holding one unread message from Carol. Returns the laptop's and the phone's
/// id for that chat, and the message's time.
fn one_unread(w: &mut World) -> (String, String, u64) {
    w.link(PHONE);
    let (conv, carol_conv) = w.meet(LAPTOP, CAROL);
    w.settle();
    w.settle();
    send(w, CAROL, "hello", &carol_conv, "are you there?");
    let phone_conv = w.chats(PHONE)[0].clone();
    let v: ConversationView = w.p[PHONE].rt.query(Query::GetConversationView {
        ctx: w.p[PHONE].ctx.clone(),
        conversation_id: phone_conv.clone(),
    });
    let at = v
        .timeline
        .iter()
        .find_map(|t| match t {
            TimelineItem::Incoming { sent_at, .. } => Some(*sent_at),
            TimelineItem::Outgoing { .. } => None,
        })
        .expect("Carol's message");
    (conv, phone_conv, at)
}

fn read_marks(w: &World, who: usize) -> std::collections::BTreeMap<String, u64> {
    let p = &w.p[who];
    p.rt.query::<SeenMarksView>(Query::GetSeenMarks { ctx: p.ctx.clone() })
        .marks
}

fn open(w: &mut World, who: usize, op: &str, conversation_id: &str) {
    w.dispatch(
        who,
        op,
        IntentBody::MarkConversationSeen {
            conversation_id: conversation_id.to_string(),
        },
    );
    w.settle();
    w.settle();
}

#[test]
fn a_chat_opened_on_one_device_is_read_on_the_other_and_rings_nobody() {
    let mut w = World::new("own-seen");
    let (conv, phone_conv, at) = one_unread(&mut w);
    assert!(read_marks(&w, PHONE).is_empty(), "nothing read yet");

    let before = loud(&w);
    open(&mut w, LAPTOP, "open", &conv);
    assert_eq!(read_marks(&w, PHONE).get(&phone_conv), Some(&at));
    assert_eq!(loud(&w), before, "no notice anywhere for reading");

    // Looking again with nothing new sends nothing again.
    let deposits = w.net.deposit_count();
    w.later(60_000);
    let idle = w.net.deposit_count() - deposits;
    let deposits = w.net.deposit_count();
    open(&mut w, LAPTOP, "again", &conv);
    w.later(60_000);
    assert_eq!(w.net.deposit_count() - deposits, idle);
}

#[test]
fn an_older_beacon_never_gets_the_read_note_the_loud_way() {
    let mut w = World::new("own-seen-old");
    let (conv, phone_conv, _) = one_unread(&mut w);
    w.net.refuse_quiet(true);
    let before = loud(&w);
    open(&mut w, LAPTOP, "open", &conv);
    w.later(60_000);
    assert_eq!(loud(&w), before);
    assert!(!read_marks(&w, PHONE).contains_key(&phone_conv));
}
