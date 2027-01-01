// SPDX-License-Identifier: MPL-2.0
//! A bot and its side of a group (ADR-0445), with two real Cores for the people and the bot module for the bot. Every
//! frame travels sealed to a route, exactly the bytes a host would deposit. The engine is the test-only fake by default
//! and stock OpenMLS with `--features groups-openmls`. Feature `services` is what both release modules carry (ADR-0448);
//! `scope-engines` turns it on too.
#![cfg(feature = "services")]

use om_codec::cbor::unhex;
use om_core::api::*;
use om_core::crypto::cbor::{self, V};
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::crypto::sig::ds_hash;
use om_core::groups::bot::{Bot, BotEnv, Heard, Step as BotStep};
use om_core::groups::bot_card::{BotLink, SealedCard};
use om_core::groups::carriage::Sealed;
use om_core::groups::flow::*;
use om_core::host::Step;
use om_core::room_control::ObjectKind;
use om_core::route::{RoomRouteOffer, RouteOffer};
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

const INS_SIG: &str = "OM-SERVICE-INSTALLATION-SIG-v1";

struct Party {
    rt: Runtime,
    ctx: ProfileExecutionContext,
    rel: String,
}

fn create_profile(rt: &mut Runtime, id: &str, label: &str) -> ProfileExecutionContext {
    let ctx = rt.open(id);
    rt.dispatch(
        &ctx,
        "create-1",
        IntentBody::CreateIdentityProfile {
            label: label.into(),
        },
    );
    rt.flush_net(&ctx);
    ctx
}

fn connected() -> [Party; 2] {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = create_profile(&mut alice, "p-alice", "Alice");
    let b = create_profile(&mut bob, "p-bob", "Bob");
    alice.dispatch(&a, "inv-1", IntentBody::CreateInvite);
    alice.flush_net(&a);
    let invite: Option<InviteView> = alice.query(Query::GetInvite {
        ctx: a.clone(),
        operation_id: "inv-1".into(),
    });
    bob.dispatch(
        &b,
        "acc-1",
        IntentBody::AcceptInvitation {
            link: invite.unwrap().link,
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let intros: Vec<IntroductionRequest> = alice.query(Query::GetIntroductions { ctx: a.clone() });
    alice.dispatch(
        &a,
        "intro-1",
        IntentBody::AcceptIntroduction {
            request_id: intros[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let al: Vec<ConversationSummary> = alice.query(Query::GetConversationList { ctx: a.clone() });
    let bl: Vec<ConversationSummary> = bob.query(Query::GetConversationList { ctx: b.clone() });
    [
        Party {
            rt: alice,
            ctx: a,
            rel: al[0].id.clone(),
        },
        Party {
            rt: bob,
            ctx: b,
            rel: bl[0].id.clone(),
        },
    ]
}

impl Party {
    fn dob(&mut self, intent: GroupIntent) -> Result<GroupReply, om_core::groups::GroupError> {
        let (out, step): (_, Step) = self.rt.core.group_do(&self.ctx, intent).unwrap();
        assert!(self.rt.settle(&step));
        let mut rep = out?;
        loop {
            let (r, step) = self.rt.core.group_settle(&self.ctx).unwrap();
            assert!(self.rt.settle(&step));
            let r = r.unwrap();
            if r.is_empty() {
                return Ok(rep);
            }
            for x in r {
                rep.events.extend(x.events);
                rep.out.extend(x.out);
            }
        }
    }
    fn send_lane(&mut self, rep: &GroupReply) {
        for o in &rep.out {
            if let Target::Relationship(rel) = &o.to
                && matches!(*o.wire, GroupWire::Invite { .. } | GroupWire::Accept { .. })
            {
                self.rt.supply_routes(4);
                let (r, step) = self
                    .rt
                    .core
                    .group_lane_send(&self.ctx, rel, &o.wire)
                    .unwrap();
                r.unwrap();
                assert!(self.rt.settle(&step));
            }
        }
    }
    fn pump_lane(&mut self) -> Vec<GroupReply> {
        let (out, step) = self.rt.core.group_lane_pump(&self.ctx).unwrap();
        assert!(self.rt.settle(&step));
        let mut all: Vec<GroupReply> = out.into_iter().map(|(_, r)| r.unwrap()).collect();
        loop {
            let (r, step) = self.rt.core.group_settle(&self.ctx).unwrap();
            assert!(self.rt.settle(&step));
            let r = r.unwrap();
            if r.is_empty() {
                return all;
            }
            all.extend(r);
        }
    }
    fn seal(&mut self, o: &Outbound) -> Vec<Sealed> {
        self.rt.supply_routes(4);
        let (r, step) = self.rt.core.group_frame_send(&self.ctx, o).unwrap();
        assert!(self.rt.settle(&step));
        r.unwrap_or_else(|e| panic!("{e}: {o:?}"))
    }
    fn open(&mut self, wrapper: &[u8]) -> GroupReply {
        let (r, step) = self
            .rt
            .core
            .group_frame_receive(&self.ctx, wrapper)
            .unwrap();
        assert!(self.rt.settle(&step));
        r.unwrap()
    }
    fn messages(&self, conv: &[u8]) -> Vec<GroupMsg> {
        match self
            .rt
            .core
            .group_query(
                &self.ctx,
                GroupQuery::Messages {
                    conversation_id: conv.to_vec(),
                },
            )
            .unwrap()
            .unwrap()
        {
            GroupView::Messages(m) => m,
            _ => unreachable!(),
        }
    }
    fn texts(&self, conv: &[u8]) -> Vec<String> {
        self.messages(conv).into_iter().map(|m| m.text).collect()
    }
    fn account(&self) -> [u8; 32] {
        self.rt.core.debug_account_id(&self.ctx).unwrap()
    }
    fn device(&self) -> Vec<u8> {
        let st = self.rt.core.debug_app_state(&self.ctx).unwrap();
        let mine = st["groupCarriage"]["mine"]
            .as_object()
            .unwrap()
            .values()
            .next()
            .unwrap()[0]["record"]
            .as_str()
            .unwrap()
            .to_string();
        om_core::groups::carriage::envelope_signer(&unhex(&mine))
            .unwrap()
            .to_vec()
    }
}

/// Alice makes a group with Bob in it.
fn group() -> ([Party; 2], Vec<u8>) {
    let mut p = connected();
    let rel = p[0].rel.clone();
    let rep = p[0]
        .dob(GroupIntent::Create {
            name: "Book club".into(),
            relationship_ids: vec![rel],
        })
        .unwrap();
    join(&mut p, &rep);
    let conv = only_group(&p[0]);
    (p, conv)
}

fn only_group(who: &Party) -> Vec<u8> {
    match who
        .rt
        .core
        .group_query(&who.ctx, GroupQuery::Groups)
        .unwrap()
        .unwrap()
    {
        GroupView::Groups(g) => unhex(&g[0].conversation_id),
        _ => unreachable!(),
    }
}

/// Bob takes the invitation `rep` carries and joins. What Alice's Core says to send meanwhile.
fn join(p: &mut [Party; 2], rep: &GroupReply) -> Vec<Outbound> {
    p[0].send_lane(rep);
    {
        let [a, b] = &mut *p;
        settle_all(&mut [(&mut a.rt, &a.ctx), (&mut b.rt, &b.ctx)]);
    }
    let id = p[1]
        .pump_lane()
        .iter()
        .flat_map(|r| r.events.clone())
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .unwrap();
    let rep = p[1]
        .dob(GroupIntent::Accept {
            invite_id: id,
            siblings: vec![],
        })
        .unwrap();
    p[1].send_lane(&rep);
    {
        let [a, b] = &mut *p;
        settle_all(&mut [(&mut a.rt, &a.ctx), (&mut b.rt, &b.ctx)]);
    }
    let out: Vec<Outbound> = p[0].pump_lane().into_iter().flat_map(|r| r.out).collect();
    let w = p[0]
        .rt
        .core
        .group_outbox(&p[0].ctx)
        .unwrap()
        .into_iter()
        .find(|o| matches!(*o.wire, GroupWire::Welcome { .. }))
        .expect("a Welcome")
        .to_outbound()
        .unwrap();
    let sealed = p[0].seal(&w);
    p[1].open(&sealed[0].wrapper);
    out
}

struct Robot {
    bot: Bot,
    rng: InsecureTestRng,
    now_ms: u64,
    offers: Vec<RoomRouteOffer>,
}

impl Robot {
    fn new(now_ms: u64, service: [u8; 32]) -> Self {
        let mut rng = InsecureTestRng::from_label(b"robot");
        let bot = Bot::new(&mut rng, service).unwrap();
        let offers = (1u8..=8)
            .map(|i| RoomRouteOffer {
                route: RouteOffer {
                    mailbox: vec![0xb0 + i; 16],
                    relay_uri: "https://bot-home.test.invalid/v1/deposit".into(),
                    capability: vec![0xc0 + i; 32],
                    priority: 0,
                },
                id: vec![0xd0 + i; 16],
                expires_at: now_ms / 1000 + 60 * 60 * 24 * 60,
            })
            .collect();
        Robot {
            bot,
            rng,
            now_ms,
            offers,
        }
    }
    fn env<T>(&mut self, f: impl FnOnce(&mut Bot, &mut BotEnv<'_, InsecureTestRng>) -> T) -> T {
        let mut env = BotEnv {
            rng: &mut self.rng,
            now_ms: self.now_ms,
            offers: &mut self.offers,
        };
        f(&mut self.bot, &mut env)
    }
    fn open(&mut self, wrapper: &[u8]) -> BotStep {
        self.env(|b, e| b.receive(e, wrapper, None)).unwrap()
    }
    fn say(&mut self, conv: &str, text: &str) -> Vec<Sealed> {
        self.now_ms += 1;
        self.env(|b, e| b.send(e, conv, text)).unwrap().1
    }
}

/// Carry everything `rep` says to send, from person `from`, to whoever it is for. Returns what the other person's
/// device and the bot made of it.
fn carry(p: &mut [Party; 2], robot: &mut Robot, from: usize, out: &[Outbound]) -> Vec<BotStep> {
    let endpoint = robot.bot.identity().endpoint_id.to_vec();
    let mut heard = vec![];
    for o in out {
        let Target::Device { device, .. } = &o.to else {
            continue;
        };
        let sealed = p[from].seal(o);
        for s in sealed {
            if s.device == endpoint {
                heard.push(robot.open(&s.wrapper));
            } else if s.device == *device {
                p[1 - from].open(&s.wrapper);
            }
        }
    }
    heard
}

/// The bot's sealed frames, each to the person whose device it is for.
fn from_bot(p: &mut [Party; 2], frames: &[Sealed]) -> Vec<GroupReply> {
    let devices = [p[0].device(), p[1].device()];
    let mut replies = vec![];
    for s in frames {
        let to = devices
            .iter()
            .position(|d| *d == s.device)
            .expect("a member");
        replies.push(p[to].open(&s.wrapper));
    }
    replies
}

fn set(m: &mut V, key: u64, val: Option<V>) {
    let V::M(fields) = m else { panic!("map") };
    fields.retain(|(k, _)| *k != key);
    if let Some(v) = val {
        fields.push((key, v));
    }
    fields.sort_by_key(|(k, _)| *k);
}

fn digest(h: [u8; 32]) -> V {
    V::M(vec![(0, V::U(1)), (1, V::B(h.to_vec()))])
}

fn account(a: &[u8]) -> V {
    V::M(vec![(0, V::U(1)), (1, V::B(a.to_vec()))])
}

fn vector(id: &str) -> V {
    let doc: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../verification/prototypes/services-wire/vectors.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let v = doc["positive"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == id)
        .unwrap();
    let env = cbor::decode(&unhex(v["wire_hex"].as_str().unwrap())).unwrap();
    cbor::decode(env.get(1).unwrap().b().unwrap()).unwrap()
}

/// The bot's control head, controlled by `owner`: its one endpoint with its key, mode remote_om.
fn head(robot: &Robot, owner: &[u8; 32]) -> Vec<u8> {
    let id = robot.bot.identity();
    let mut v = vector("p02-service-control-genesis");
    set(&mut v, 2, Some(V::B(id.service_id.to_vec())));
    set(&mut v, 3, Some(V::U(1)));
    set(&mut v, 4, None);
    set(&mut v, 5, Some(V::A(vec![account(owner)])));
    set(&mut v, 6, Some(V::U(1)));
    set(
        &mut v,
        7,
        Some(V::A(vec![V::M(vec![
            (0, V::B(id.endpoint_id.to_vec())),
            (1, V::U(1)),
            (2, V::U(1)),
            (3, V::B(id.endpoint_key)),
            (4, V::U(2)),
        ])])),
    );
    cbor::encode(&v)
}

/// The installation that lets the bot post in this group.
fn install(conv: &[u8], service: &[u8], creator: &[u8], head_body: &[u8]) -> Vec<u8> {
    let mut v = vector("p07-install-selected");
    set(&mut v, 2, Some(V::B(vec![1; 16])));
    set(&mut v, 3, Some(V::B(service.to_vec())));
    set(
        &mut v,
        4,
        Some(V::M(vec![(0, V::U(2)), (1, V::B(conv.to_vec()))])),
    );
    set(&mut v, 5, Some(V::A(vec![V::T("message.send".into())])));
    set(&mut v, 6, Some(V::U(3)));
    set(
        &mut v,
        9,
        Some(V::M(vec![(0, account(creator)), (1, digest([4; 32]))])),
    );
    set(&mut v, 10, Some(account(creator)));
    set(&mut v, 11, Some(V::U(1)));
    set(
        &mut v,
        13,
        Some(V::M(vec![
            (0, V::U(1)),
            (1, digest(ds_hash("OM-SERVICE-CONTROL-HASH-v1", head_body))),
        ])),
    );
    set(&mut v, 14, Some(V::U(1)));
    set(&mut v, 15, None);
    cbor::encode(&v)
}

#[test]
fn a_bot_is_added_reads_what_people_write_answers_as_itself_and_is_removed() {
    let (mut p, conv) = group();
    let conv_hex = om_core::crypto::hex(&conv);
    let now = p[0].rt.clock.get();
    let service = [0x5b; 32];
    let mut robot = Robot::new(now, service);
    let owner = p[0].account();

    // the owner publishes the bot's control head in the group
    let head_body = head(&robot, &owner);
    let signed = p[0]
        .rt
        .core
        .debug_sign_room_control(&p[0].ctx, ObjectKind::Service, &head_body)
        .unwrap();
    let rep = p[0]
        .dob(GroupIntent::PublishScopeHead {
            conversation_id: conv.clone(),
            object: 1,
            signed,
        })
        .unwrap();
    carry(&mut p, &mut robot, 0, &rep.out);

    // and adds it with what it offered
    let profile = om_core::groups::migration::NEW_GROUP_PROFILE;
    let offer = robot.env(|b, e| b.offer(e, profile)).unwrap();
    p[0].rt.supply_routes(4);
    let rep = p[0]
        .dob(GroupIntent::AdmitScopeMember {
            conversation_id: conv.clone(),
            object: 1,
            id: service.to_vec(),
            key_packages: vec![offer.key_package],
            routes: vec![offer.route],
        })
        .unwrap();
    let steps = carry(&mut p, &mut robot, 0, &rep.out);
    let joined: Vec<_> = steps.iter().flat_map(|s| s.heard.clone()).collect();
    assert_eq!(
        joined,
        vec![Heard::Joined {
            conversation_id: conv_hex.clone(),
            name: "Book club".into()
        }]
    );
    // it tells both people where it is
    let announce: Vec<Sealed> = steps.into_iter().flat_map(|s| s.out).collect();
    assert_eq!(announce.len(), 2);
    from_bot(&mut p, &announce);

    // before the group lets it post, nothing it says is taken
    let early = robot.say(&conv_hex, "too early");
    let replies = from_bot(&mut p, &early);
    assert!(replies.iter().all(|r| {
        r.events
            .iter()
            .any(|e| matches!(e, GroupEvent::Dropped("service_not_installed")))
    }));

    let record = install(&conv, &service, &owner, &head_body);
    let record = p[0]
        .rt
        .core
        .debug_sign_device_record(&p[0].ctx, INS_SIG, &record)
        .unwrap();
    let rep = p[0]
        .dob(GroupIntent::AnnounceScopeRecord {
            conversation_id: conv.clone(),
            object: 1,
            record,
            head: None,
        })
        .unwrap();
    carry(&mut p, &mut robot, 0, &rep.out);

    // both people's words reach it, and its words reach both, marked as a bot's
    let rep = p[0]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "hello bot".into(),
        })
        .unwrap();
    let steps = carry(&mut p, &mut robot, 0, &rep.out);
    assert!(
        matches!(&steps[0].heard[..], [Heard::Message { text, .. }] if text == "hello bot"),
        "{steps:?}"
    );
    // the program is restarted: it is still in the group
    let mut robot = Robot {
        bot: Bot::load(&robot.bot.save()).unwrap(),
        ..robot
    };
    let rep = p[1]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "and from Bob".into(),
        })
        .unwrap();
    let steps = carry(&mut p, &mut robot, 1, &rep.out);
    assert!(
        matches!(&steps[..], [s] if matches!(&s.heard[..], [Heard::Message { text, .. }] if text == "and from Bob")),
        "{steps:?}"
    );
    let answer = robot.say(&conv_hex, "hello people");
    assert_eq!(answer.len(), 2);
    from_bot(&mut p, &answer);
    for x in &p {
        let m = x.messages(&conv);
        let last = m.last().unwrap();
        assert_eq!(last.text, "hello people");
        assert!(last.automated);
        assert_eq!(last.sender_account, om_core::crypto::hex(&service));
        assert!(!x.texts(&conv).contains(&"too early".to_string()));
        assert!(m.iter().filter(|m| m.automated).count() == 1);
    }

    // the owner takes it out: it learns so and is told nothing more
    let rep = p[0]
        .dob(GroupIntent::RemoveScopeMember {
            conversation_id: conv.clone(),
            object: 1,
            id: service.to_vec(),
        })
        .unwrap();
    let steps = carry(&mut p, &mut robot, 0, &rep.out);
    let heard: Vec<_> = steps.iter().flat_map(|s| s.heard.clone()).collect();
    assert_eq!(
        heard,
        vec![Heard::Removed {
            conversation_id: conv_hex.clone()
        }]
    );
    assert!(robot.bot.groups().is_empty());
    let rep = p[0]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "after".into(),
        })
        .unwrap();
    let endpoint = robot.bot.identity().endpoint_id.to_vec();
    assert!(
        rep.out
            .iter()
            .all(|o| !matches!(&o.to, Target::Device { device, .. } if *device == endpoint))
    );
}

/// The link the bot program hands out once its card is in its BlobStore.
fn link_of(card: &SealedCard) -> String {
    BotLink {
        blob_id: card.blob_id,
        key: card.key,
        digest: card.digest,
        size: card.size,
        read_cap: vec![7; 32],
        locations: vec![format!(
            "https://bot-home.test.invalid/v1/blobs/{}",
            "0b".repeat(16)
        )],
    }
    .encode()
    .unwrap()
}

#[test]
fn a_bot_added_from_its_link_posts_at_once_and_a_wrong_link_adds_nothing() {
    let (mut p, conv) = group();
    let conv_hex = om_core::crypto::hex(&conv);
    let now = p[0].rt.clock.get();
    let service = [0x6c; 32];
    let mut robot = Robot::new(now, service);
    let profile = om_core::groups::migration::NEW_GROUP_PROFILE;
    let card = robot.env(|b, e| b.card(e, profile, "Weather bot")).unwrap();
    assert!(
        robot
            .env(|b, e| b.card(e, profile, "Bad\u{7}name"))
            .is_err()
    );
    let link = link_of(&card);
    assert!(link.starts_with("om:bot/"));
    assert_eq!(BotLink::parse(&link).unwrap().encode().unwrap(), link);
    assert_eq!(
        BotLink::parse(&link)
            .unwrap()
            .open(&card.ciphertext, now / 1000)
            .unwrap()
            .name,
        "Weather bot"
    );

    // a changed blob, a card that has ended and a link that is not one add nothing
    let mut wrong = card.ciphertext.clone();
    wrong[3] ^= 1;
    for (link, blob) in [
        (link.clone(), wrong),
        ("om:bot/AAAA".to_string(), card.ciphertext.clone()),
    ] {
        let e = p[0]
            .dob(GroupIntent::AddBot {
                conversation_id: conv.clone(),
                link,
                blob,
            })
            .unwrap_err();
        assert_eq!(e.0, "bot_link_invalid");
    }
    assert_eq!(
        BotLink::parse(&link)
            .unwrap()
            .open(&card.ciphertext, now / 1000 + 8 * 86400)
            .unwrap_err()
            .0,
        "bot_link_expired"
    );

    p[0].rt.supply_routes(4);
    let rep = p[0]
        .dob(GroupIntent::AddBot {
            conversation_id: conv.clone(),
            link: link.clone(),
            blob: card.ciphertext.clone(),
        })
        .unwrap();
    let steps = carry(&mut p, &mut robot, 0, &rep.out);
    let joined: Vec<_> = steps.iter().flat_map(|s| s.heard.clone()).collect();
    assert_eq!(
        joined,
        vec![Heard::Joined {
            conversation_id: conv_hex.clone(),
            name: "Book club".into()
        }]
    );
    let announce: Vec<Sealed> = steps.into_iter().flat_map(|s| s.out).collect();
    from_bot(&mut p, &announce);

    // both are told in the chat that one more reads it
    for x in &p {
        let GroupView::Notices(notices) =
            x.rt.core
                .group_query(
                    &x.ctx,
                    GroupQuery::Notices {
                        conversation_id: conv.clone(),
                    },
                )
                .unwrap()
                .unwrap()
        else {
            panic!("notices")
        };
        assert!(
            (notices.iter().flat_map(|n| &n.changes)).any(|c| c.field == "bot_added" && c.loosened)
        );
    }

    // both people see it by name, able to post, without another step
    for x in &p {
        let GroupView::Scope(scope) =
            x.rt.core
                .group_query(
                    &x.ctx,
                    GroupQuery::Scope {
                        conversation_id: conv.clone(),
                    },
                )
                .unwrap()
                .unwrap()
        else {
            panic!("scope")
        };
        assert_eq!(scope.len(), 1);
        assert_eq!(scope[0].name.as_deref(), Some("Weather bot"));
        assert!(scope[0].posts);
    }
    let answer = robot.say(&conv_hex, "rain at three");
    from_bot(&mut p, &answer);
    for x in &p {
        let last = x.messages(&conv).pop().unwrap();
        assert_eq!(last.text, "rain at three");
        assert!(last.automated);
    }

    // adding it again is refused while it is there
    let e = p[0]
        .dob(GroupIntent::AddBot {
            conversation_id: conv.clone(),
            link,
            blob: card.ciphertext,
        })
        .unwrap_err();
    assert_eq!(e.0, "already_member");
}

/// The bot's frames for the only person of a one-to-one chat.
fn to_owner(p: &mut [Party; 2], frames: &[Sealed]) {
    let mine = p[0].device();
    for s in frames {
        assert_eq!(s.device, mine);
        p[0].open(&s.wrapper);
    }
}

// ADR-0468: a one-to-one bot chat is a group whose only person is the one who made it.
#[test]
fn a_person_alone_with_a_bot_talks_both_ways_and_can_leave() {
    let mut p = connected();
    p[0].dob(GroupIntent::Create {
        name: "Weather bot".into(),
        relationship_ids: vec![],
    })
    .unwrap();
    let conv = only_group(&p[0]);
    let conv_hex = om_core::crypto::hex(&conv);
    let mut robot = Robot::new(p[0].rt.clock.get(), [0x6d; 32]);
    // A chat with a bot is on the hybrid post-quantum group profile, like every new group (ADR-0306). The bot offers
    // a key for that profile only, and a key joins only a group on its profile's suite, so the join below proves it.
    let profile = om_core::groups::migration::NEW_GROUP_PROFILE;
    assert_eq!(
        profile,
        om_core::groups::migration::HYBRID_PQ_DRAFT_GROUP_PROFILE
    );
    let card = robot.env(|b, e| b.card(e, profile, "Weather bot")).unwrap();
    p[0].rt.supply_routes(4);
    let rep = p[0]
        .dob(GroupIntent::AddBot {
            conversation_id: conv.clone(),
            link: link_of(&card),
            blob: card.ciphertext,
        })
        .unwrap();
    let steps = carry(&mut p, &mut robot, 0, &rep.out);
    assert!(
        steps
            .iter()
            .flat_map(|s| &s.heard)
            .any(|h| matches!(h, Heard::Joined { .. }))
    );
    let announce: Vec<Sealed> = steps.into_iter().flat_map(|s| s.out).collect();
    to_owner(&mut p, &announce);

    let rep = p[0]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "rain today?".into(),
        })
        .unwrap();
    let heard = carry(&mut p, &mut robot, 0, &rep.out);
    assert!(
        heard
            .iter()
            .flat_map(|s| &s.heard)
            .any(|h| matches!(h, Heard::Message { text, .. } if text == "rain today?"))
    );
    let answer = robot.say(&conv_hex, "rain at three");
    to_owner(&mut p, &answer);
    let last = p[0].messages(&conv).pop().unwrap();
    assert_eq!(last.text, "rain at three");
    assert!(last.automated);

    // The only person leaves: the chat is forgotten here, with no one to ask.
    let rep = p[0]
        .dob(GroupIntent::Leave {
            conversation_id: conv.clone(),
        })
        .unwrap();
    assert!(
        rep.events
            .iter()
            .any(|e| matches!(e, GroupEvent::NoLongerMember { .. }))
    );
}

// Bridges are not in a release (ADR-0345): the release feature set starts nothing for one.
#[cfg(not(feature = "scope-engines"))]
#[test]
fn a_release_build_starts_nothing_for_a_bridge() {
    let (mut p, conv) = group();
    for intent in [
        GroupIntent::PublishScopeHead {
            conversation_id: conv.clone(),
            object: 2,
            signed: vec![],
        },
        GroupIntent::AnnounceScopeRecord {
            conversation_id: conv.clone(),
            object: 2,
            record: vec![],
            head: None,
        },
        GroupIntent::AdmitScopeMember {
            conversation_id: conv.clone(),
            object: 2,
            id: vec![7; 32],
            key_packages: vec![],
            routes: vec![],
        },
    ] {
        assert_eq!(p[0].dob(intent).unwrap_err().0, "not_in_this_build");
    }
}

#[test]
fn the_link_vectors_read_back_to_the_same_link_and_nothing_else_reads() {
    let doc: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../verification/prototypes/service-card-wire/vectors.json"),
        )
        .unwrap(),
    )
    .unwrap();
    for v in doc["links"]["positive"].as_array().unwrap() {
        let text = v["link"].as_str().unwrap();
        let link = BotLink::parse(text).unwrap();
        assert_eq!(link.size, v["size"].as_u64().unwrap());
        assert_eq!(link.encode().unwrap(), text);
    }
    let negative = doc["links"]["negative"].as_array().unwrap();
    assert!(negative.len() >= 7, "corpus shrank");
    for v in negative {
        let text = v["link"].as_str().unwrap();
        assert!(BotLink::parse(text).is_err(), "{}", v["id"]);
    }
}

/// A second head that withdraws the bot's one endpoint.
fn withdrawn(robot: &Robot, owner: &[u8; 32], first: &[u8]) -> Vec<u8> {
    let mut v = cbor::decode(&head(robot, owner)).unwrap();
    set(&mut v, 3, Some(V::U(2)));
    set(
        &mut v,
        4,
        Some(digest(ds_hash("OM-SERVICE-CONTROL-HASH-v1", first))),
    );
    let V::A(endpoints) = v.get(7).unwrap() else {
        panic!("endpoints")
    };
    let mut endpoint = endpoints[0].clone();
    set(&mut endpoint, 1, Some(V::U(3)));
    set(&mut v, 7, Some(V::A(vec![endpoint])));
    cbor::encode(&v)
}

/// Alice adds the robot by hand: head, admit, installation. Returns the head's body.
fn added(p: &mut [Party; 2], robot: &mut Robot, conv: &[u8], service: [u8; 32]) -> Vec<u8> {
    let owner = p[0].account();
    let head_body = head(robot, &owner);
    let signed = p[0]
        .rt
        .core
        .debug_sign_room_control(&p[0].ctx, ObjectKind::Service, &head_body)
        .unwrap();
    let rep = p[0]
        .dob(GroupIntent::PublishScopeHead {
            conversation_id: conv.to_vec(),
            object: 1,
            signed,
        })
        .unwrap();
    carry(p, robot, 0, &rep.out);
    let profile = om_core::groups::migration::NEW_GROUP_PROFILE;
    let offer = robot.env(|b, e| b.offer(e, profile)).unwrap();
    p[0].rt.supply_routes(4);
    let rep = p[0]
        .dob(GroupIntent::AdmitScopeMember {
            conversation_id: conv.to_vec(),
            object: 1,
            id: service.to_vec(),
            key_packages: vec![offer.key_package],
            routes: vec![offer.route],
        })
        .unwrap();
    let announce: Vec<Sealed> = carry(p, robot, 0, &rep.out)
        .into_iter()
        .flat_map(|s| s.out)
        .collect();
    from_bot(p, &announce);
    let record = install(conv, &service, &owner, &head_body);
    let record = p[0]
        .rt
        .core
        .debug_sign_device_record(&p[0].ctx, INS_SIG, &record)
        .unwrap();
    let rep = p[0]
        .dob(GroupIntent::AnnounceScopeRecord {
            conversation_id: conv.to_vec(),
            object: 1,
            record,
            head: None,
        })
        .unwrap();
    carry(p, robot, 0, &rep.out);
    head_body
}

fn publish(p: &[Party; 2], conv: &[u8], body: &[u8]) -> GroupIntent {
    GroupIntent::PublishScopeHead {
        conversation_id: conv.to_vec(),
        object: 1,
        signed: p[0]
            .rt
            .core
            .debug_sign_room_control(&p[0].ctx, ObjectKind::Service, body)
            .unwrap(),
    }
}

/// `person`'s Core runs until it has nothing left to do, as a host runs it; what it wants sent.
fn settled(p: &mut [Party; 2], person: usize) -> Vec<Outbound> {
    let mut out = vec![];
    loop {
        let (r, step) = p[person].rt.core.group_settle(&p[person].ctx).unwrap();
        assert!(p[person].rt.settle(&step));
        let r = r.unwrap();
        if r.is_empty() {
            return out;
        }
        out.extend(r.into_iter().flat_map(|r| r.out));
    }
}

/// Alice publishes `body` and it reaches everyone before her Core does anything about it.
fn published(p: &mut [Party; 2], robot: &mut Robot, conv: &[u8], body: &[u8]) {
    let intent = publish(p, conv, body);
    let (out, step) = p[0].rt.core.group_do(&p[0].ctx, intent).unwrap();
    assert!(p[0].rt.settle(&step));
    carry(p, robot, 0, &out.unwrap().out);
}

fn removed(steps: &[BotStep]) -> bool {
    let heard: Vec<_> = steps.iter().flat_map(|s| s.heard.clone()).collect();
    matches!(&heard[..], [Heard::Removed { .. }])
}

#[test]
fn a_withdrawn_bot_endpoint_is_taken_out_at_once_by_the_coordinator() {
    let (mut p, conv) = group();
    let now = p[0].rt.clock.get();
    let service = [0x7d; 32];
    let mut robot = Robot::new(now, service);
    let first = added(&mut p, &mut robot, &conv, service);
    let owner = p[0].account();

    let second = withdrawn(&robot, &owner, &first);
    published(&mut p, &mut robot, &conv, &second);
    let out = settled(&mut p, 0);
    assert!(removed(&carry(&mut p, &mut robot, 0, &out)));

    // the group goes on without it, on both devices
    let endpoint = robot.bot.identity().endpoint_id.to_vec();
    for from in [0, 1] {
        let rep = p[from]
            .dob(GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: format!("after {from}"),
            })
            .unwrap();
        assert!(
            rep.out
                .iter()
                .all(|o| !matches!(&o.to, Target::Device { device, .. } if *device == endpoint))
        );
        carry(&mut p, &mut robot, from, &rep.out);
    }
    assert!(p[0].texts(&conv).contains(&"after 1".to_string()));
    assert!(p[1].texts(&conv).contains(&"after 0".to_string()));

    // it holds no leaf, and somebody who may can still take it off the roster
    let rep = p[0]
        .dob(GroupIntent::RemoveScopeMember {
            conversation_id: conv.clone(),
            object: 1,
            id: service.to_vec(),
        })
        .unwrap();
    carry(&mut p, &mut robot, 0, &rep.out);
    let rep = p[0]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "people only".into(),
        })
        .unwrap();
    carry(&mut p, &mut robot, 0, &rep.out);
    assert!(p[1].texts(&conv).contains(&"people only".to_string()));
}

#[test]
fn any_member_takes_a_withdrawn_endpoint_out_once_the_coordinator_is_late() {
    let (mut p, conv) = group();
    let now = p[0].rt.clock.get();
    let service = [0x7e; 32];
    let mut robot = Robot::new(now, service);
    let first = added(&mut p, &mut robot, &conv, service);
    let owner = p[0].account();

    // Alice publishes the withdrawal and goes away before her Core does anything about it
    let second = withdrawn(&robot, &owner, &first);
    published(&mut p, &mut robot, &conv, &second);
    assert!(
        settled(&mut p, 1).is_empty(),
        "Bob waits for the coordinator"
    );
    p[1].rt.clock.set(p[1].rt.clock.get() + 301_000);
    let out = settled(&mut p, 1);
    assert!(removed(&carry(&mut p, &mut robot, 1, &out)));
    let rep = p[1]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "Bob did it".into(),
        })
        .unwrap();
    carry(&mut p, &mut robot, 1, &rep.out);
    assert!(p[0].texts(&conv).contains(&"Bob did it".to_string()));
}

#[test]
fn someone_who_joins_a_group_with_a_bot_hears_it_and_is_heard_by_it() {
    let mut p = connected();
    let rep = p[0]
        .dob(GroupIntent::Create {
            name: "Book club".into(),
            relationship_ids: vec![],
        })
        .unwrap();
    assert!(rep.out.is_empty());
    let conv = only_group(&p[0]);
    let conv_hex = om_core::crypto::hex(&conv);
    let now = p[0].rt.clock.get();
    let service = [0x8a; 32];
    let mut robot = Robot::new(now, service);
    let profile = om_core::groups::migration::NEW_GROUP_PROFILE;
    let card = robot.env(|b, e| b.card(e, profile, "Weather bot")).unwrap();
    p[0].rt.supply_routes(4);
    let rep = p[0]
        .dob(GroupIntent::AddBot {
            conversation_id: conv.clone(),
            link: link_of(&card),
            blob: card.ciphertext,
        })
        .unwrap();
    let announce: Vec<Sealed> = carry(&mut p, &mut robot, 0, &rep.out)
        .into_iter()
        .flat_map(|s| s.out)
        .collect();
    let owner_device = p[0].device();
    for s in announce {
        assert_eq!(s.device, owner_device);
        p[0].open(&s.wrapper);
    }

    // Bob comes in afterwards
    let rel = p[0].rel.clone();
    let rep = p[0]
        .dob(GroupIntent::Invite {
            conversation_id: conv.clone(),
            relationship_id: rel,
        })
        .unwrap();
    let out = join(&mut p, &rep);
    // the bot learns of Bob from the Commit that added him
    let announce: Vec<Sealed> = carry(&mut p, &mut robot, 0, &out)
        .into_iter()
        .flat_map(|s| s.out)
        .collect();
    from_bot(&mut p, &announce);
    let GroupView::Scope(scope) = p[1]
        .rt
        .core
        .group_query(
            &p[1].ctx,
            GroupQuery::Scope {
                conversation_id: conv.clone(),
            },
        )
        .unwrap()
        .unwrap()
    else {
        panic!("scope")
    };
    assert_eq!(scope.len(), 1);
    assert_eq!(scope[0].name.as_deref(), Some("Weather bot"));
    assert!(scope[0].posts, "{scope:?}");

    // the bot hears him, and he hears it
    let rep = p[1]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "hello from Bob".into(),
        })
        .unwrap();
    let heard: Vec<_> = carry(&mut p, &mut robot, 1, &rep.out)
        .iter()
        .flat_map(|s| s.heard.clone())
        .collect();
    assert!(
        matches!(&heard[..], [Heard::Message { text, .. }] if text == "hello from Bob"),
        "{heard:?}"
    );
    let answer = robot.say(&conv_hex, "welcome");
    assert_eq!(answer.len(), 2);
    from_bot(&mut p, &answer);
    for x in &p {
        let last = x.messages(&conv).pop().unwrap();
        assert_eq!(last.text, "welcome");
        assert!(last.automated);
    }
}

#[test]
fn the_person_who_added_a_bot_withdraws_its_key_and_nobody_else_can() {
    let (mut p, conv) = group();
    let now = p[0].rt.clock.get();
    let service = [0x7f; 32];
    let mut robot = Robot::new(now, service);
    added(&mut p, &mut robot, &conv, service);
    let mine = |x: &Party| {
        let GroupView::Scope(scope) =
            x.rt.core
                .group_query(
                    &x.ctx,
                    GroupQuery::Scope {
                        conversation_id: conv.clone(),
                    },
                )
                .unwrap()
                .unwrap()
        else {
            panic!("scope")
        };
        (scope[0].mine, scope[0].usable_endpoints)
    };
    assert_eq!(mine(&p[0]), (true, 1));
    assert_eq!(mine(&p[1]), (false, 1));
    let withdraw = || GroupIntent::WithdrawBotKey {
        conversation_id: conv.clone(),
        id: service.to_vec(),
    };
    assert_eq!(p[1].dob(withdraw()).unwrap_err().0, "not_authorized");

    let (out, step) = p[0].rt.core.group_do(&p[0].ctx, withdraw()).unwrap();
    assert!(p[0].rt.settle(&step));
    carry(&mut p, &mut robot, 0, &out.unwrap().out);
    let out = settled(&mut p, 0);
    assert!(removed(&carry(&mut p, &mut robot, 0, &out)));
    assert_eq!(mine(&p[0]), (true, 0));
    assert_eq!(mine(&p[1]), (false, 0));
    assert_eq!(p[0].dob(withdraw()).unwrap_err().0, "already_known");
}
