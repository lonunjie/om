// SPDX-License-Identifier: MPL-2.0
//! ADR-0401: a contact passes on a card its subject chose to share; the receiver asks to connect on their own press.

mod common;

use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

struct P {
    rt: Runtime,
    ctx: ProfileExecutionContext,
}

impl P {
    fn new(net: &LoopbackNetwork, name: &str) -> P {
        let mut rt = Runtime::new(&name.to_lowercase(), net);
        let ctx = common::create_profile(&mut rt, &format!("p-{name}"), name);
        P { rt, ctx }
    }

    fn list(&self) -> Vec<ConversationSummary> {
        self.rt.query(Query::GetConversationList {
            ctx: self.ctx.clone(),
        })
    }

    fn chat(&self, name: &str) -> ConversationSummary {
        self.list()
            .into_iter()
            .find(|c| c.display_name == name)
            .unwrap_or_else(|| panic!("no chat with {name}"))
    }

    fn requests(&self) -> Vec<IntroductionRequest> {
        self.rt.query(Query::GetIntroductions {
            ctx: self.ctx.clone(),
        })
    }

    /// `(message id, card)` of the last card shown in the chat with `name`.
    fn card(&self, name: &str) -> Option<(String, ContactCardView)> {
        let view: ConversationView = self.rt.query(Query::GetConversationView {
            ctx: self.ctx.clone(),
            conversation_id: self.chat(name).id,
        });
        view.timeline.into_iter().rev().find_map(|i| match i {
            TimelineItem::Incoming {
                message_id,
                presentation,
                ..
            }
            | TimelineItem::Outgoing {
                message_id,
                presentation,
                ..
            } => presentation
                .and_then(|p| p.contact_card)
                .map(|c| (message_id, c)),
        })
    }

    fn act(&mut self, op: &str, body: IntentBody) {
        self.rt.dispatch(&self.ctx, op, body);
    }
}

fn settle(all: &mut [&mut P]) {
    let mut pairs: Vec<(&mut Runtime, &ProfileExecutionContext)> =
        all.iter_mut().map(|p| (&mut p.rt, &p.ctx)).collect();
    settle_all(&mut pairs);
}

fn connect(inviter: &mut P, invitee: &mut P, op: &str) {
    inviter.act(op, IntentBody::CreateInvite);
    inviter.rt.flush_net(&inviter.ctx);
    let link = inviter
        .rt
        .query::<Option<InviteView>>(Query::GetInvite {
            ctx: inviter.ctx.clone(),
            operation_id: op.into(),
        })
        .unwrap()
        .link;
    invitee.act(op, IntentBody::AcceptInvitation { link });
    settle(&mut [inviter, invitee]);
    let request_id = inviter.requests()[0].id.clone();
    inviter.act(
        &format!("{op}-ok"),
        IntentBody::AcceptIntroduction { request_id },
    );
    settle(&mut [inviter, invitee]);
}

fn share(from: &mut P, op: &str, whose: &str, into: &str) {
    let person_id = from.chat(whose).person_id;
    let conversation_id = from.chat(into).id;
    from.act(
        op,
        IntentBody::ShareContact {
            person_id,
            scope: ShareScope::Full,
            conversation_id,
            introduce: false,
        },
    );
}

/// Share and sign the introduction (ADR-0435).
fn introduce(from: &mut P, op: &str, whose: &str, into: &str) {
    let person_id = from.chat(whose).person_id;
    let conversation_id = from.chat(into).id;
    from.act(
        op,
        IntentBody::ShareContact {
            person_id,
            scope: ShareScope::Full,
            conversation_id,
            introduce: true,
        },
    );
}

fn press_connect(p: &mut P, op: &str, chat: &str) {
    let conversation_id = p.chat(chat).id;
    let message_id = p.card(chat).unwrap().0;
    p.act(
        op,
        IntentBody::ConnectContactCard {
            conversation_id,
            message_id,
        },
    );
}

#[test]
fn a_shared_card_leads_to_a_request_and_stops_working_when_sharing_is_turned_off() {
    let net = LoopbackNetwork::default();
    let (mut alice, mut bob, mut carol, mut dave) = (
        P::new(&net, "Alice"),
        P::new(&net, "Bob"),
        P::new(&net, "Carol"),
        P::new(&net, "Dave"),
    );
    connect(&mut alice, &mut carol, "ac");
    connect(&mut carol, &mut bob, "cb");
    connect(&mut carol, &mut dave, "cd");
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);

    // Off by default: there is nothing to share.
    assert!(!carol.chat("Alice").shareable_contact);
    share(&mut carol, "s0", "Alice", "Bob");
    assert!(carol.card("Bob").is_none());

    alice.act("on", IntentBody::SetContactSharing { enabled: true });
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    let on: ContactSharingView = alice.rt.query(Query::GetContactSharing {
        ctx: alice.ctx.clone(),
    });
    assert!(on.enabled);
    assert!(carol.chat("Alice").shareable_contact);
    assert!(
        !carol.chat("Bob").shareable_contact,
        "Bob never turned it on"
    );

    share(&mut carol, "s1", "Alice", "Bob");
    share(&mut carol, "s2", "Alice", "Dave");
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    assert_eq!(carol.card("Bob").unwrap().1.state, ContactCardState::Shared);
    let (_, card) = bob.card("Carol").unwrap();
    assert_eq!(card.name, "Alice");
    assert_eq!(card.state, ContactCardState::Connect);
    assert!(alice.requests().is_empty(), "nothing is sent on arrival");

    press_connect(&mut bob, "go", "Carol");
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    assert_eq!(
        bob.card("Carol").unwrap().1.state,
        ContactCardState::Requested
    );
    let requests = alice.requests();
    assert_eq!(requests.len(), 1);
    assert!(requests[0].via_contact_card && !requests[0].via_address);
    assert_eq!(requests[0].display_name, "Bob");

    alice.act(
        "yes",
        IntentBody::AcceptIntroduction {
            request_id: requests[0].id.clone(),
        },
    );
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    assert_eq!(
        bob.chat("Alice").relationship,
        RelationshipStateCode::Active
    );

    // Turning it off withdraws the card from contacts and closes the record it names.
    alice.act("off", IntentBody::SetContactSharing { enabled: false });
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    assert!(!carol.chat("Alice").shareable_contact);
    press_connect(&mut dave, "late", "Carol");
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    assert!(alice.requests().is_empty());
    assert!(dave.list().iter().all(|c| c.display_name != "Alice"));
}

#[test]
fn an_edited_message_keeps_no_card() {
    let net = LoopbackNetwork::default();
    let (mut alice, mut bob, mut carol) = (
        P::new(&net, "Alice"),
        P::new(&net, "Bob"),
        P::new(&net, "Carol"),
    );
    connect(&mut alice, &mut carol, "ac");
    connect(&mut carol, &mut bob, "cb");
    alice.act("on", IntentBody::SetContactSharing { enabled: true });
    settle(&mut [&mut alice, &mut bob, &mut carol]);
    share(&mut carol, "s1", "Alice", "Bob");
    settle(&mut [&mut alice, &mut bob, &mut carol]);
    let message_id = carol.card("Bob").unwrap().0;
    let conversation_id = carol.chat("Bob").id;
    carol.act(
        "edit",
        IntentBody::EditMessage {
            conversation_id,
            message_id,
            text: "Contact: Mallory".into(),
        },
    );
    settle(&mut [&mut alice, &mut bob, &mut carol]);
    assert!(bob.card("Carol").is_none());
    assert!(carol.card("Bob").is_none());
}

#[test]
fn a_card_is_renewed_before_it_expires() {
    const DAY: u64 = 24 * 60 * 60 * 1000;
    let net = LoopbackNetwork::default();
    let (mut alice, mut bob, mut carol) = (
        P::new(&net, "Alice"),
        P::new(&net, "Bob"),
        P::new(&net, "Carol"),
    );
    connect(&mut alice, &mut carol, "ac");
    connect(&mut carol, &mut bob, "cb");
    alice.act("on", IntentBody::SetContactSharing { enabled: true });
    settle(&mut [&mut alice, &mut bob, &mut carol]);
    share(&mut carol, "s1", "Alice", "Bob");
    settle(&mut [&mut alice, &mut bob, &mut carol]);
    let first = bob.card("Carol").unwrap().1.expires_at;

    for p in [&mut alice, &mut bob, &mut carol] {
        p.rt.tick(12 * DAY);
    }
    settle(&mut [&mut alice, &mut bob, &mut carol]);
    share(&mut carol, "s2", "Alice", "Bob");
    settle(&mut [&mut alice, &mut bob, &mut carol]);
    let second = bob.card("Carol").unwrap().1;
    assert!(second.expires_at > first);
    assert_eq!(second.state, ContactCardState::Connect);
}

#[test]
fn blocking_a_holder_replaces_the_card() {
    let net = LoopbackNetwork::default();
    let (mut alice, mut carol, mut dave) = (
        P::new(&net, "Alice"),
        P::new(&net, "Carol"),
        P::new(&net, "Dave"),
    );
    connect(&mut alice, &mut carol, "ac");
    connect(&mut carol, &mut dave, "cd");
    alice.act("on", IntentBody::SetContactSharing { enabled: true });
    settle(&mut [&mut alice, &mut carol, &mut dave]);
    share(&mut carol, "s1", "Alice", "Dave");
    settle(&mut [&mut alice, &mut carol, &mut dave]);

    let person_id = alice.chat("Carol").person_id;
    let confirmation = common::confirmation(&mut alice.rt, &alice.ctx, "BlockPerson", &person_id);
    alice.act(
        "block",
        IntentBody::BlockPerson {
            person_id,
            scope: BlockScope::Local,
            confirmation,
        },
    );
    settle(&mut [&mut alice, &mut carol, &mut dave]);
    assert!(alice.chat("Carol").blocked);

    // The card Carol passed on before the block opens nothing now.
    press_connect(&mut dave, "late", "Carol");
    settle(&mut [&mut alice, &mut carol, &mut dave]);
    assert!(alice.requests().is_empty());
}

/// Alice, who shares her card, with contacts Carol and (through Carol) Bob and Dave.
fn four() -> (P, P, P, P) {
    let net = LoopbackNetwork::default();
    let (mut alice, mut bob, mut carol, mut dave) = (
        P::new(&net, "Alice"),
        P::new(&net, "Bob"),
        P::new(&net, "Carol"),
        P::new(&net, "Dave"),
    );
    connect(&mut alice, &mut carol, "ac");
    connect(&mut carol, &mut bob, "cb");
    connect(&mut carol, &mut dave, "cd");
    alice.act("on", IntentBody::SetContactSharing { enabled: true });
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    (alice, bob, carol, dave)
}

fn request_from<'a>(all: &'a [IntroductionRequest], name: &str) -> &'a IntroductionRequest {
    all.iter().find(|r| r.display_name == name).unwrap()
}

#[test]
fn the_subject_is_told_who_introduced_someone_only_when_the_sharer_chose_it() {
    let (mut alice, mut bob, mut carol, mut dave) = four();
    introduce(&mut carol, "s1", "Alice", "Bob");
    share(&mut carol, "s2", "Alice", "Dave");
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    assert!(bob.card("Carol").unwrap().1.introduces);
    assert!(!dave.card("Carol").unwrap().1.introduces);

    press_connect(&mut bob, "go-b", "Carol");
    press_connect(&mut dave, "go-d", "Carol");
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    let requests = alice.requests();
    assert_eq!(
        request_from(&requests, "Bob").introduced_by.as_deref(),
        Some("Carol")
    );
    assert_eq!(request_from(&requests, "Dave").introduced_by, None);

    // Once Carol is blocked, their word is not shown.
    let person_id = alice.chat("Carol").person_id;
    let confirmation = common::confirmation(&mut alice.rt, &alice.ctx, "BlockPerson", &person_id);
    alice.act(
        "block",
        IntentBody::BlockPerson {
            person_id,
            scope: BlockScope::Local,
            confirmation,
        },
    );
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    assert!(alice.requests().iter().all(|r| r.introduced_by.is_none()));
}

#[test]
fn an_introduction_still_counts_for_the_card_before_a_renewal() {
    const DAY: u64 = 24 * 60 * 60 * 1000;
    let (mut alice, mut bob, mut carol, mut dave) = four();
    introduce(&mut carol, "s1", "Alice", "Bob");
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    // Alice's app renews the card; Bob still holds the one Carol passed on before.
    for p in [&mut alice, &mut bob, &mut carol, &mut dave] {
        p.rt.tick(12 * DAY);
    }
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    press_connect(&mut bob, "go", "Carol");
    settle(&mut [&mut alice, &mut bob, &mut carol, &mut dave]);
    assert_eq!(alice.requests()[0].introduced_by.as_deref(), Some("Carol"));
}
