// SPDX-License-Identifier: MPL-2.0
//! A person's own AI agent (ADR-0421, ADR-0427): only a main device connects one, a new connection gets no chat, the
//! contact's chat info says when an agent can read, the person's other devices are told and can remove it, and it ends
//! on its own date.

mod common;

use common::linked_world::{CAROL, DAVE, LAPTOP, PHONE, World};
use om_core::api::*;

const HOUR: u64 = 3_600_000;
/// The loopback clock's start, in milliseconds.
const START: u64 = 1_790_000_000_000;

fn agents(w: &World, who: usize) -> AgentsView {
    let p = &w.p[who];
    p.rt.query(Query::GetAgents { ctx: p.ctx.clone() })
}

fn chat_agents(w: &World, who: usize, conv: &str) -> Option<ChatAgentsView> {
    let p = &w.p[who];
    p.rt.query::<ConversationView>(Query::GetConversationView {
        ctx: p.ctx.clone(),
        conversation_id: conv.into(),
    })
    .summary
    .agents
}

fn run(w: &mut World, who: usize, body: IntentBody) -> OutcomeClass {
    let op = w.op();
    w.dispatch(who, &op, body);
    let p = &w.p[who];
    let outcome = p.rt.outcome(&p.ctx, &op).expect("an outcome");
    w.settle();
    w.settle();
    outcome
}

fn connect(w: &mut World, who: usize, hours: u64) -> OutcomeClass {
    run(
        w,
        who,
        IntentBody::ConnectAgent {
            name: "Helper".into(),
            expires_at: START + hours * HOUR,
        },
    )
}

fn give(w: &mut World, who: usize, conv: &str, access: Option<AgentAccess>) -> OutcomeClass {
    run(
        w,
        who,
        IntentBody::SetAgentChat {
            conversation_id: conv.into(),
            access,
        },
    )
}

fn yours(access: AgentAccess) -> Option<ChatAgentsView> {
    Some(ChatAgentsView {
        yours: Some(access),
        theirs: None,
    })
}

fn theirs(access: AgentAccess) -> Option<ChatAgentsView> {
    Some(ChatAgentsView {
        yours: None,
        theirs: Some(access),
    })
}

#[test]
fn a_contacts_chat_info_follows_what_the_agent_may_do() {
    let mut w = World::new("agent-peer");
    let (lc, cl) = w.meet(LAPTOP, CAROL);
    let (ld, dl) = w.meet(LAPTOP, DAVE);

    assert_eq!(connect(&mut w, LAPTOP, 24), OutcomeClass::Committed);
    let mine = agents(&w, LAPTOP).mine.expect("connected");
    assert_eq!((mine.name.as_str(), mine.chats.len()), ("Helper", 0));
    assert_eq!(
        chat_agents(&w, CAROL, &cl),
        None,
        "no chat yet, nothing to say"
    );

    assert_eq!(
        give(&mut w, LAPTOP, &lc, Some(AgentAccess::Read)),
        OutcomeClass::Committed
    );
    assert_eq!(chat_agents(&w, LAPTOP, &lc), yours(AgentAccess::Read));
    assert_eq!(chat_agents(&w, CAROL, &cl), theirs(AgentAccess::Read));
    assert_eq!(chat_agents(&w, DAVE, &dl), None, "a chat it does not get");
    assert_eq!(chat_agents(&w, LAPTOP, &ld), None);
    let chats = agents(&w, LAPTOP).mine.unwrap().chats;
    assert_eq!(chats.len(), 1);
    assert!(chats[0].ready, "the contact has been told");

    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Ask));
    assert_eq!(chat_agents(&w, CAROL, &cl), theirs(AgentAccess::Ask));
    give(&mut w, LAPTOP, &lc, None);
    assert_eq!(chat_agents(&w, CAROL, &cl), None);

    // Removing the connection takes the line away too.
    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Draft));
    assert_eq!(chat_agents(&w, CAROL, &cl), theirs(AgentAccess::Draft));
    assert_eq!(
        run(&mut w, LAPTOP, IntentBody::RemoveAgent { device_id: None }),
        OutcomeClass::Committed
    );
    assert_eq!(agents(&w, LAPTOP).mine, None);
    assert_eq!(chat_agents(&w, CAROL, &cl), None);
}

#[test]
fn it_ends_on_its_date_and_the_date_is_bounded() {
    let mut w = World::new("agent-end");
    let (lc, cl) = w.meet(LAPTOP, CAROL);
    let invalid = OutcomeClass::Rejected {
        reason: RejectReason::Invalid,
    };
    assert_eq!(connect(&mut w, LAPTOP, 0), invalid, "already over");
    assert_eq!(connect(&mut w, LAPTOP, 24 * 367), invalid, "too far ahead");
    assert_eq!(connect(&mut w, LAPTOP, 2), OutcomeClass::Committed);
    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Read));
    assert_eq!(chat_agents(&w, CAROL, &cl), theirs(AgentAccess::Read));

    w.later(3 * HOUR);
    w.say(LAPTOP, &lc, "hello");
    w.settle();
    w.settle();
    assert_eq!(agents(&w, LAPTOP).mine, None);
    assert_eq!(chat_agents(&w, LAPTOP, &lc), None);
    assert_eq!(chat_agents(&w, CAROL, &cl), None);
    assert_eq!(
        give(&mut w, LAPTOP, &lc, Some(AgentAccess::Read)),
        invalid,
        "nothing to give it to"
    );
}

#[test]
fn other_devices_are_told_and_can_remove_it() {
    let mut w = World::new("agent-own");
    let (lc, cl) = w.meet(LAPTOP, CAROL);
    w.link(PHONE);
    let on_phone = w.chats(PHONE)[0].clone();
    let laptop = w.current_device(LAPTOP);

    // A device that is not a main one cannot connect an agent.
    assert!(!agents(&w, PHONE).can_connect);
    assert_eq!(
        connect(&mut w, PHONE, 24),
        OutcomeClass::Rejected {
            reason: RejectReason::Unauthorized
        }
    );

    assert!(agents(&w, LAPTOP).can_connect);
    connect(&mut w, LAPTOP, 24);
    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Ask));
    w.settle();

    let seen = agents(&w, PHONE);
    assert_eq!(seen.mine, None);
    assert_eq!(seen.others.len(), 1);
    assert_eq!(
        (
            seen.others[0].device_id.as_str(),
            seen.others[0].name.as_str(),
            seen.others[0]
                .chats
                .iter()
                .map(|c| (c.conversation_id.clone(), c.access))
                .collect::<Vec<_>>(),
        ),
        (
            laptop.as_str(),
            "Helper",
            vec![(on_phone.clone(), AgentAccess::Ask)]
        )
    );
    assert_eq!(chat_agents(&w, PHONE, &on_phone), yours(AgentAccess::Ask));
    let devices: DevicesView = w.p[PHONE].rt.query(Query::GetDevices {
        ctx: w.p[PHONE].ctx.clone(),
    });
    assert!(
        devices
            .notices
            .iter()
            .any(|n| n.code == DeviceNoticeCode::AgentConnected && n.device_id == laptop),
        "the other device says so"
    );

    assert_eq!(
        run(
            &mut w,
            PHONE,
            IntentBody::RemoveAgent {
                device_id: Some(laptop.clone())
            }
        ),
        OutcomeClass::Committed
    );
    w.settle();
    w.settle();
    assert_eq!(agents(&w, LAPTOP).mine, None, "removed where it ran");
    assert!(agents(&w, PHONE).others.is_empty());
    assert_eq!(chat_agents(&w, CAROL, &cl), None);
    assert_eq!(chat_agents(&w, PHONE, &on_phone), None);
}
