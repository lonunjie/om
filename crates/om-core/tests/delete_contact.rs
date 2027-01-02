// SPDX-License-Identifier: MPL-2.0
//! ADR-0476 "Delete contact": the chat goes from this device and the account's others, the contact is not told, and what
//! they write afterwards shows as a message request.

mod common;

use common::confirmation as nonce;
use common::linked_world::{CAROL, LAPTOP, PHONE, World};
use om_core::api::*;
use om_core::runtime::Runtime;

fn chats(rt: &Runtime, ctx: &ProfileExecutionContext) -> Vec<ConversationSummary> {
    rt.query(Query::GetConversationList { ctx: ctx.clone() })
}

fn requests(rt: &Runtime, ctx: &ProfileExecutionContext) -> Vec<IntroductionRequest> {
    rt.query(Query::GetIntroductions { ctx: ctx.clone() })
}

fn texts(rt: &Runtime, ctx: &ProfileExecutionContext, conv: &str) -> Vec<String> {
    let v: ConversationView = rt.query(Query::GetConversationView {
        ctx: ctx.clone(),
        conversation_id: conv.into(),
    });
    (v.timeline.into_iter())
        .map(|i| match i {
            TimelineItem::Incoming { text, .. } | TimelineItem::Outgoing { text, .. } => text,
        })
        .filter(|t| !t.is_empty())
        .collect()
}

fn delete(w: &mut World, who: usize, conv: &str, op: &str) {
    let p = &mut w.p[who];
    p.rt.dispatch(
        &p.ctx,
        op,
        IntentBody::DeleteContact {
            conversation_id: conv.into(),
        },
    );
    assert_eq!(p.rt.outcome(&p.ctx, op), Some(OutcomeClass::Committed));
}

#[test]
fn a_deleted_contact_is_gone_untold_and_asks_again_when_they_write() {
    let mut w = World::new("delete");
    let (conv, theirs) = w.meet(LAPTOP, CAROL);
    w.say(LAPTOP, &conv, "mine");
    w.say(CAROL, &theirs, "theirs");
    w.settle();
    let before = texts(&w.p[CAROL].rt, &w.p[CAROL].ctx, &theirs);
    // Still waiting to go out: it is dropped, not sent.
    w.say(LAPTOP, &conv, "never sent");
    delete(&mut w, LAPTOP, &conv, "del");
    w.settle();
    assert!(chats(&w.p[LAPTOP].rt, &w.p[LAPTOP].ctx).is_empty());
    assert!(requests(&w.p[LAPTOP].rt, &w.p[LAPTOP].ctx).is_empty());
    assert_eq!(chats(&w.p[CAROL].rt, &w.p[CAROL].ctx).len(), 1);
    assert_eq!(texts(&w.p[CAROL].rt, &w.p[CAROL].ctx, &theirs), before);

    w.say(CAROL, &theirs, "still there?");
    w.settle();
    assert!(chats(&w.p[LAPTOP].rt, &w.p[LAPTOP].ctx).is_empty());
    let asked = requests(&w.p[LAPTOP].rt, &w.p[LAPTOP].ctx);
    assert_eq!(asked.len(), 1);
    assert!(!asked[0].blocked);
    let p = &mut w.p[LAPTOP];
    p.rt.dispatch(
        &p.ctx,
        "accept",
        IntentBody::AcceptIntroduction {
            request_id: asked[0].id.clone(),
        },
    );
    assert_eq!(
        p.rt.outcome(&p.ctx, "accept"),
        Some(OutcomeClass::Committed)
    );
    w.settle();
    let (rt, ctx) = (&w.p[LAPTOP].rt, &w.p[LAPTOP].ctx);
    assert!(requests(rt, ctx).is_empty());
    assert_eq!(texts(rt, ctx, &conv), ["still there?"], "no old history");
    w.say(LAPTOP, &conv, "yes");
    w.settle();
    assert_eq!(
        texts(&w.p[CAROL].rt, &w.p[CAROL].ctx, &theirs)
            .last()
            .unwrap(),
        "yes"
    );
}

#[test]
fn blocking_the_request_drops_what_was_written() {
    let mut w = World::new("delete-block");
    let (conv, theirs) = w.meet(LAPTOP, CAROL);
    delete(&mut w, LAPTOP, &conv, "del");
    w.say(CAROL, &theirs, "hello again");
    w.settle();
    let from = requests(&w.p[LAPTOP].rt, &w.p[LAPTOP].ctx)[0].from.clone();
    let p = &mut w.p[LAPTOP];
    let confirmation = nonce(&mut p.rt, &p.ctx, "BlockPerson", &from);
    p.rt.dispatch(
        &p.ctx,
        "block",
        IntentBody::BlockPerson {
            person_id: from,
            scope: BlockScope::Local,
            confirmation,
        },
    );
    assert_eq!(p.rt.outcome(&p.ctx, "block"), Some(OutcomeClass::Committed));
    assert!(requests(&p.rt, &p.ctx).is_empty());
    assert!(chats(&p.rt, &p.ctx)[0].blocked);
    assert!(texts(&p.rt, &p.ctx, &conv).is_empty());
    // A block stays a block: unblocking comes first.
    p.rt.dispatch(
        &p.ctx,
        "del-blocked",
        IntentBody::DeleteContact {
            conversation_id: conv.clone(),
        },
    );
    assert_eq!(
        p.rt.outcome(&p.ctx, "del-blocked"),
        Some(OutcomeClass::Rejected {
            reason: RejectReason::Conflict
        })
    );
    assert!(chats(&p.rt, &p.ctx)[0].blocked);
}

#[test]
fn a_deletion_reaches_the_other_device() {
    let mut w = World::new("delete-linked");
    let (conv, _) = w.meet(LAPTOP, CAROL);
    w.link(PHONE);
    assert_eq!(w.chats(PHONE).len(), 1);
    delete(&mut w, LAPTOP, &conv, "del");
    w.settle();
    w.later(60_000);
    assert!(w.chats(LAPTOP).is_empty());
    assert!(w.chats(PHONE).is_empty());
}
