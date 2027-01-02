// SPDX-License-Identifier: MPL-2.0
//! A person's own AI agent (ADR-0421, ADR-0427): only a main device connects one, a new connection gets no chat, the
//! contact's chat info says when an agent can read, the person's other devices are told and can remove it, and it ends
//! on its own date.

mod common;

use common::linked_world::{CAROL, DAVE, LAPTOP, PHONE, World};
use om_core::api::*;

const HOUR: u64 = 3_600_000;
/// Core's `AGENT_NO_END_MS`, as the app sends it.
const AGENT_NO_END_MS: u64 = 253_402_214_400_000;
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
fn it_can_have_no_end() {
    let mut w = World::new("agent-no-end");
    let (lc, cl) = w.meet(LAPTOP, CAROL);
    let forever = |w: &mut World, expires_at| {
        run(
            w,
            LAPTOP,
            IntentBody::ConnectAgent {
                name: "Helper".into(),
                expires_at,
            },
        )
    };
    let invalid = OutcomeClass::Rejected {
        reason: RejectReason::Invalid,
    };
    assert_eq!(
        forever(&mut w, AGENT_NO_END_MS - 1),
        invalid,
        "only the one value"
    );
    assert_eq!(forever(&mut w, AGENT_NO_END_MS), OutcomeClass::Committed);
    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Read));

    w.later(5 * 366 * 24 * HOUR);
    w.say(LAPTOP, &lc, "hello");
    w.settle();
    w.settle();
    assert_eq!(
        agents(&w, LAPTOP).mine.expect("still connected").expires_at,
        AGENT_NO_END_MS
    );
    assert_eq!(chat_agents(&w, CAROL, &cl), theirs(AgentAccess::Read));
    assert_eq!(
        run(&mut w, LAPTOP, IntentBody::RemoveAgent { device_id: None }),
        OutcomeClass::Committed
    );
    assert_eq!(agents(&w, LAPTOP).mine, None);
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

fn send_as_agent(w: &mut World, who: usize, conv: &str, text: &str) -> OutcomeClass {
    let op = w.op();
    w.dispatch(
        who,
        &op,
        IntentBody::SendAgentMessage {
            conversation_id: conv.into(),
            text: text.into(),
        },
    );
    w.settle();
    w.settle();
    let p = &w.p[who];
    p.rt.outcome(&p.ctx, &op).expect("an outcome")
}

/// Who each message with these words is from, and whether it is shown as an agent's.
fn marks(w: &World, who: usize, conv: &str, words: &str) -> Vec<(&'static str, bool)> {
    let p = &w.p[who];
    let v: ConversationView = p.rt.query(Query::GetConversationView {
        ctx: p.ctx.clone(),
        conversation_id: conv.into(),
    });
    v.timeline
        .into_iter()
        .filter_map(|item| match item {
            TimelineItem::Incoming { text, by_agent, .. } if text == words => {
                Some(("in", by_agent))
            }
            TimelineItem::Outgoing { text, by_agent, .. } if text == words => {
                Some(("out", by_agent))
            }
            _ => None,
        })
        .collect()
}

fn mark(w: &mut World, who: usize, on: bool) -> OutcomeClass {
    run(w, who, IntentBody::SetAgentMark { on })
}

#[test]
fn what_it_sends_by_itself_is_the_agents_and_marked_unless_turned_off() {
    let mut w = World::new("agent-send");
    let (lc, cl) = w.meet(LAPTOP, CAROL);
    w.link(PHONE);
    let on_phone = w.chats(PHONE)[0].clone();
    let refused = |reason| OutcomeClass::Rejected { reason };

    connect(&mut w, LAPTOP, 24);
    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Ask));
    assert_eq!(
        send_as_agent(&mut w, LAPTOP, &lc, "not allowed"),
        refused(RejectReason::PolicyDenied),
        "asking is not sending by itself"
    );

    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Send));
    assert_eq!(chat_agents(&w, CAROL, &cl), theirs(AgentAccess::Send));
    assert!(agents(&w, LAPTOP).mine.unwrap().marked, "on by default");
    send_as_agent(&mut w, LAPTOP, &lc, "from the agent");
    assert_eq!(marks(&w, LAPTOP, &lc, "from the agent"), [("out", true)]);
    assert_eq!(marks(&w, CAROL, &cl, "from the agent"), [("in", true)]);
    assert_eq!(
        marks(&w, PHONE, &on_phone, "from the agent"),
        [("out", true)]
    );

    // The person's own words stay theirs.
    w.say(LAPTOP, &lc, "from me");
    w.settle();
    w.settle();
    assert_eq!(marks(&w, CAROL, &cl, "from me"), [("in", false)]);

    // With the mark off the contact sees none; this person still does.
    assert_eq!(mark(&mut w, LAPTOP, false), OutcomeClass::Committed);
    assert!(!agents(&w, LAPTOP).mine.unwrap().marked);
    send_as_agent(&mut w, LAPTOP, &lc, "quietly");
    assert_eq!(marks(&w, CAROL, &cl, "quietly"), [("in", false)]);
    assert_eq!(marks(&w, LAPTOP, &lc, "quietly"), [("out", true)]);
    assert_eq!(
        marks(&w, CAROL, &cl, "from the agent"),
        [("in", true)],
        "what was marked stays marked"
    );
    assert_eq!(
        chat_agents(&w, CAROL, &cl),
        theirs(AgentAccess::Send),
        "the chat info line stays"
    );

    // Connecting again signs a new grant, and the contact hears of it before the next message.
    connect(&mut w, LAPTOP, 48);
    send_as_agent(&mut w, LAPTOP, &lc, "after renewing");
    assert_eq!(marks(&w, CAROL, &cl, "after renewing"), [("in", false)]);

    // Taking the access back stops it.
    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Read));
    assert_eq!(
        send_as_agent(&mut w, LAPTOP, &lc, "too late"),
        refused(RejectReason::PolicyDenied)
    );
    assert!(marks(&w, CAROL, &cl, "too late").is_empty());
}

#[test]
fn its_words_are_not_rewritten_and_it_cannot_send_without_end() {
    let mut w = World::new("agent-limit");
    let (lc, cl) = w.meet(LAPTOP, CAROL);
    connect(&mut w, LAPTOP, 24);
    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Send));
    send_as_agent(&mut w, LAPTOP, &lc, "first");
    let message_id = {
        let p = &w.p[LAPTOP];
        let v: ConversationView = p.rt.query(Query::GetConversationView {
            ctx: p.ctx.clone(),
            conversation_id: lc.clone(),
        });
        match v.timeline.last() {
            Some(TimelineItem::Outgoing { message_id, .. }) => message_id.clone(),
            other => panic!("{other:?}"),
        }
    };
    assert_eq!(
        run(
            &mut w,
            LAPTOP,
            IntentBody::EditMessage {
                conversation_id: lc.clone(),
                message_id,
                text: "as if I said it".into(),
            }
        ),
        OutcomeClass::Rejected {
            reason: RejectReason::Unauthorized
        }
    );

    for n in 1..60 {
        send_as_agent(&mut w, LAPTOP, &lc, &format!("more {n}"));
    }
    assert_eq!(
        send_as_agent(&mut w, LAPTOP, &lc, "one too many"),
        OutcomeClass::Rejected {
            reason: RejectReason::RateLimited
        }
    );
    assert!(marks(&w, CAROL, &cl, "one too many").is_empty());
    w.later(HOUR);
    send_as_agent(&mut w, LAPTOP, &lc, "an hour on");
    assert_eq!(marks(&w, CAROL, &cl, "an hour on"), [("in", true)]);
}

/// The whole-account switch: every chat, later ones too, sending on its own, until it is turned off again.
#[test]
fn the_whole_account_switch_covers_later_chats_and_gives_back_the_old_choices() {
    let mut w = World::new("agent-all");
    let (lc, cl) = w.meet(LAPTOP, CAROL);
    connect(&mut w, LAPTOP, 24);
    give(&mut w, LAPTOP, &lc, Some(AgentAccess::Read));
    let all = |on| IntentBody::SetAgentAll { on };
    assert_eq!(run(&mut w, LAPTOP, all(true)), OutcomeClass::Committed);
    assert_eq!(chat_agents(&w, CAROL, &cl), theirs(AgentAccess::Send));

    let (ld, dl) = w.meet(LAPTOP, DAVE);
    w.settle();
    w.settle();
    assert_eq!(chat_agents(&w, DAVE, &dl), theirs(AgentAccess::Send));
    let mine = agents(&w, LAPTOP).mine.unwrap();
    assert!(mine.all);
    assert_eq!(mine.chats.len(), 2);
    assert!(
        mine.chats
            .iter()
            .all(|c| c.access == AgentAccess::Send && c.ready)
    );
    let send = IntentBody::SendAgentMessage {
        conversation_id: ld.clone(),
        text: "hi".into(),
    };
    let sent = run(&mut w, LAPTOP, send);
    assert!(!matches!(sent, OutcomeClass::Rejected { .. }), "{sent:?}");

    assert_eq!(run(&mut w, LAPTOP, all(false)), OutcomeClass::Committed);
    assert_eq!(chat_agents(&w, CAROL, &cl), theirs(AgentAccess::Read));
    assert_eq!(chat_agents(&w, DAVE, &dl), None);
}
