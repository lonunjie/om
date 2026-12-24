// SPDX-License-Identifier: MPL-2.0
//! ADR-0378: a chat that starts after two devices were linked reaches every other device of the account, whichever
//! device it started on, with the messages of both sides. A removed device gets none.

mod common;

use common::confirmation as nonce;
use common::linked_world::{CAROL, DAVE, LAPTOP, PHONE, TABLET, World};
use om_core::api::*;

#[test]
fn a_chat_started_after_the_link_reaches_the_other_device_both_ways() {
    let mut w = World::new("newchat");
    let (old, _) = w.meet(LAPTOP, CAROL);
    w.link(PHONE);
    assert_eq!(w.chats(PHONE), vec![old]);
    // Started on the first device, by its own invite.
    let (dave, daves) = w.meet(LAPTOP, DAVE);
    w.settle();
    w.everyone_talks(&dave, &[LAPTOP, PHONE], DAVE, &daves);

    // Started on the linked device, by taking someone else's invite.
    let mut w = World::new("newchat-phone");
    w.meet(LAPTOP, CAROL);
    w.link(PHONE);
    let (daves, dave) = w.meet(DAVE, PHONE);
    w.settle();
    w.everyone_talks(&dave, &[LAPTOP, PHONE], DAVE, &daves);
}

#[test]
fn devices_linked_before_any_chat_share_the_first_one() {
    for starter in [LAPTOP, PHONE] {
        let mut w = World::new(&format!("firstchat{starter}"));
        w.link(PHONE);
        assert!(w.chats(LAPTOP).is_empty() && w.chats(PHONE).is_empty());
        let (chat, carols) = w.meet(starter, CAROL);
        w.settle();
        w.everyone_talks(&chat, &[LAPTOP, PHONE], CAROL, &carols);
    }
}

#[test]
fn what_was_said_while_the_other_device_was_away_arrives_with_the_chat() {
    let mut w = World::new("away");
    w.link(PHONE);
    let (chat, carols) = w.meet(LAPTOP, CAROL);
    w.say(LAPTOP, &chat, "hello");
    w.settle_only(&[LAPTOP, CAROL]);
    w.say(CAROL, &carols, "hi there");
    w.settle_only(&[LAPTOP, CAROL]);
    assert!(w.chats(PHONE).is_empty());
    w.settle();
    w.settle();
    assert_eq!(w.chats(PHONE), vec![chat.clone()]);
    assert_eq!(w.texts(PHONE, &chat), vec!["in hi there", "out hello"]);
    w.everyone_talks(&chat, &[LAPTOP, PHONE], CAROL, &carols);
}

#[test]
fn a_lost_handover_is_sent_again() {
    let mut w = World::new("lost");
    w.link(PHONE);
    let (chat, carols) = w.meet(LAPTOP, CAROL);
    // Everything the Home holds for the phone is lost.
    w.settle_only(&[LAPTOP, CAROL]);
    let phone = &w.p[PHONE];
    let mut lost = 0;
    for t in phone.rt.core.poll_targets(&phone.ctx).unwrap() {
        for bytes in w.net.mailbox_bytes(&t.mailbox) {
            lost += usize::from(w.net.lose_queued(&t.mailbox, &bytes));
        }
    }
    assert!(lost > 0);
    w.settle();
    assert!(w.chats(PHONE).is_empty());
    w.later(31_000);
    w.settle();
    w.everyone_talks(&chat, &[LAPTOP, PHONE], CAROL, &carols);
}

#[test]
fn a_removed_device_gets_no_new_chat_and_no_new_message() {
    let mut w = World::new("removed");
    let (old, carols) = w.meet(LAPTOP, CAROL);
    w.link(PHONE);
    let device_id = w.current_device(PHONE);
    let l = &mut w.p[LAPTOP];
    let confirmation = nonce(&mut l.rt, &l.ctx, "RevokeDevice", &device_id);
    l.rt.dispatch(
        &l.ctx,
        "revoke",
        IntentBody::RevokeDevice {
            device_id,
            confirmation,
        },
    );
    assert_eq!(
        l.rt.outcome(&l.ctx, "revoke"),
        Some(OutcomeClass::Committed)
    );
    // The phone does not hear of it before the new chat starts, and later comes back.
    w.settle_only(&[LAPTOP, CAROL]);
    let (dave, daves) = w.meet(LAPTOP, DAVE);
    w.say(DAVE, &daves, "just for you");
    w.say(CAROL, &carols, "after the removal");
    w.settle();
    w.later(7 * 60 * 60 * 1000);
    assert!(w.chats(LAPTOP).contains(&dave));
    assert_eq!(w.chats(PHONE), vec![old.clone()], "no new chat");
    assert!(w.texts(PHONE, &old).is_empty(), "no new message");
    // What the removed device starts itself does not come back to the account either.
    let before = w.chats(LAPTOP);
    w.say(PHONE, &old, "still here");
    w.later(60_000);
    assert_eq!(w.chats(LAPTOP), before);
    assert!(
        !w.texts(LAPTOP, &old)
            .iter()
            .any(|t| t.contains("still here"))
    );
}

#[test]
fn a_blocked_person_is_not_brought_back_by_the_other_device() {
    let mut w = World::new("blocked");
    let (old, _) = w.meet(LAPTOP, CAROL);
    w.link(PHONE);
    let p = &mut w.p[PHONE];
    let person_id = p
        .rt
        .query::<Vec<ConversationSummary>>(Query::GetConversationList { ctx: p.ctx.clone() })[0]
        .person_id
        .clone();
    let confirmation = nonce(&mut p.rt, &p.ctx, "BlockPerson", &person_id);
    p.rt.dispatch(
        &p.ctx,
        "block",
        IntentBody::BlockPerson {
            person_id,
            scope: BlockScope::Local,
            confirmation,
        },
    );
    assert_eq!(p.rt.outcome(&p.ctx, "block"), Some(OutcomeClass::Committed));
    let had = w.chats(PHONE);
    // The same person again, in a second chat on the laptop.
    w.meet(CAROL, LAPTOP);
    w.settle();
    w.later(60_000);
    assert_eq!(w.chats(PHONE), had);
    assert!(had.contains(&old) || had.is_empty());
}

#[test]
fn three_devices_share_a_chat_whichever_starts_it() {
    let mut w = World::new("three");
    w.link(PHONE);
    w.link(TABLET);
    let devices = [LAPTOP, PHONE, TABLET];
    let mut known = vec![];
    for (starter, peer) in [(PHONE, CAROL), (TABLET, DAVE)] {
        let (chat, theirs) = w.meet(starter, peer);
        w.settle();
        w.settle();
        w.everyone_talks(&chat, &devices, peer, &theirs);
        known.push(chat);
    }
    known.sort();
    for d in devices {
        let mut got = w.chats(d);
        got.sort();
        assert_eq!(got, known, "device {d}");
    }
}

#[test]
fn a_chat_whose_routes_changed_before_the_handover_works_both_ways() {
    // One chat from before the link and one from after it, each with a second Home added to it first.
    for before in [true, false] {
        let mut w = World::new(&format!("homes{before}"));
        if !before {
            w.link(PHONE);
        }
        let (chat, carols) = w.meet(LAPTOP, CAROL);
        w.p[LAPTOP].rt.homes = vec![0, 1];
        w.say(LAPTOP, &chat, "now at two Homes");
        w.settle_only(&[LAPTOP, CAROL]);
        if before {
            w.link(PHONE);
        }
        w.settle();
        w.settle();
        w.everyone_talks(&chat, &[LAPTOP, PHONE], CAROL, &carols);
    }
}
