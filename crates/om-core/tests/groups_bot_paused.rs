// SPDX-License-Identifier: MPL-2.0
//! A bot whose adder left (ADR-0463): nobody's messages go to it, from any member's Core, until an admin approves it
//! again; then everyone's do, and nothing said in between. Three real Cores for the people and the bot module for the
//! bot, over the loopback network; frames travel through each Core's own outbox. The engine is the test-only fake by
//! default and stock OpenMLS with `--features groups-openmls`.
#![cfg(feature = "services")]

mod common;

use om_core::api::*;
use om_core::crypto::hex;
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::groups::GroupError;
use om_core::groups::bot::{Bot, BotEnv, Heard, Step as BotStep};
use om_core::groups::bot_card::{BotLink, SealedCard};
use om_core::groups::carriage::Sealed;
use om_core::groups::flow::*;
use om_core::groups::room::Setting;
use om_core::host::Step;
use om_core::route::{RoomRouteOffer, RouteOffer};
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};
use std::collections::BTreeMap;

const ALICE: usize = 0;
const BOB: usize = 1;
const CAROL: usize = 2;
const SERVICE: [u8; 32] = [0x3c; 32];

struct P {
    rt: Runtime,
    ctx: ProfileExecutionContext,
    /// peer index -> the relationship id with that peer
    rels: BTreeMap<usize, String>,
}

fn convs(p: &P) -> Vec<String> {
    let l: Vec<ConversationSummary> =
        p.rt.query(Query::GetConversationList { ctx: p.ctx.clone() });
    l.into_iter().map(|c| c.id).collect()
}

/// `a` invites `b` and the two become Active contacts (a fresh pair: the newest conversation of each).
fn connect(ps: &mut [P], ai: usize, bi: usize) {
    let (before_a, before_b) = (convs(&ps[ai]), convs(&ps[bi]));
    let op = format!("inv-{ai}-{bi}");
    ps[ai]
        .rt
        .dispatch(&ps[ai].ctx, &op, IntentBody::CreateInvite);
    let (c, _) = (ps[ai].ctx.clone(), 0);
    ps[ai].rt.flush_net(&c);
    let link = ps[ai]
        .rt
        .query::<Option<InviteView>>(Query::GetInvite {
            ctx: c,
            operation_id: op,
        })
        .unwrap()
        .link;
    let bctx = ps[bi].ctx.clone();
    ps[bi].rt.dispatch(
        &bctx,
        &format!("acc-{ai}-{bi}"),
        IntentBody::AcceptInvitation { link },
    );
    settle_pair(ps, ai, bi);
    let actx = ps[ai].ctx.clone();
    let intros: Vec<IntroductionRequest> = ps[ai]
        .rt
        .query(Query::GetIntroductions { ctx: actx.clone() });
    ps[ai].rt.dispatch(
        &actx,
        &format!("intro-{ai}-{bi}"),
        IntentBody::AcceptIntroduction {
            request_id: intros.last().unwrap().id.clone(),
        },
    );
    settle_pair(ps, ai, bi);
    let new = |p: &P, before: &[String]| {
        let n: Vec<String> = convs(p)
            .into_iter()
            .filter(|c| !before.contains(c))
            .collect();
        assert_eq!(n.len(), 1, "one new conversation");
        n[0].clone()
    };
    let (ra, rb) = (new(&ps[ai], &before_a), new(&ps[bi], &before_b));
    ps[ai].rels.insert(bi, ra);
    ps[bi].rels.insert(ai, rb);
}

fn settle_pair(ps: &mut [P], i: usize, j: usize) {
    let (lo, hi) = (i.min(j), i.max(j));
    let (left, right) = ps.split_at_mut(hi);
    let (a, b) = (&mut left[lo], &mut right[0]);
    settle_all(&mut [(&mut a.rt, &a.ctx), (&mut b.rt, &b.ctx)]);
}

fn settle_every(ps: &mut [P]) {
    let mut v: Vec<(&mut Runtime, &ProfileExecutionContext)> =
        ps.iter_mut().map(|p| (&mut p.rt, &p.ctx)).collect();
    // `settle_all` takes a slice of pairs
    let mut refs: Vec<(&mut Runtime, &ProfileExecutionContext)> = vec![];
    for (r, c) in v.drain(..) {
        refs.push((r, c));
    }
    settle_all(&mut refs);
}

impl P {
    fn dob(&mut self, intent: GroupIntent) -> Result<GroupReply, GroupError> {
        let (out, step): (_, Step) = self.rt.core.group_do(&self.ctx, intent).unwrap();
        assert!(self.rt.settle(&step));
        let mut rep = out?;
        for r in self.settle_commits() {
            rep.events.extend(r.events);
            rep.out.extend(r.out);
        }
        Ok(rep)
    }
    fn settle_commits(&mut self) -> Vec<GroupReply> {
        let mut all = vec![];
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
    fn view(&self, q: GroupQuery) -> GroupView {
        self.rt.core.group_query(&self.ctx, q).unwrap().unwrap()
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
        all.extend(self.settle_commits());
        all
    }
    fn device_hex(&self) -> String {
        let d: DevicesView = self.rt.query(Query::GetDevices {
            ctx: self.ctx.clone(),
        });
        d.devices.iter().find(|x| x.is_current).unwrap().id.clone()
    }
    fn account(&self) -> Vec<u8> {
        self.rt.core.debug_account_id(&self.ctx).unwrap().to_vec()
    }
    fn outbox(&self) -> Vec<om_core::groups::carriage::OutItem> {
        self.rt.core.group_outbox(&self.ctx).unwrap()
    }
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

/// Three people who know each other and a bot; everything they send goes by their own outboxes.
struct World {
    ps: Vec<P>,
    robot: Robot,
    conv: Vec<u8>,
    link: String,
    blob: Vec<u8>,
}

impl World {
    /// Alice's group with `with` in it, some of them admins, and the bot `adder` added.
    fn new(tag: &str, with: &[usize], admins: &[usize], adder: usize) -> Self {
        let net = LoopbackNetwork::default();
        let mut ps: Vec<P> = ["Alice", "Bob", "Carol"]
            .iter()
            .map(|label| {
                let name = format!("{label}-{tag}").to_lowercase();
                let mut rt = Runtime::new(&name, &net);
                let ctx = common::create_profile(&mut rt, &format!("p-{name}"), label);
                P {
                    rt,
                    ctx,
                    rels: BTreeMap::new(),
                }
            })
            .collect();
        connect(&mut ps, ALICE, BOB);
        connect(&mut ps, ALICE, CAROL);
        connect(&mut ps, BOB, CAROL);
        let mut robot = Robot::new(ps[0].rt.clock.get(), SERVICE);
        let profile = om_core::groups::migration::NEW_GROUP_PROFILE;
        let card = robot.env(|b, e| b.card(e, profile, "Weather bot")).unwrap();
        ps[ALICE]
            .dob(GroupIntent::Create {
                name: "Book club".into(),
                relationship_ids: vec![],
            })
            .unwrap();
        let GroupView::Groups(g) = ps[ALICE].view(GroupQuery::Groups) else {
            unreachable!()
        };
        let mut w = World {
            conv: om_codec::cbor::unhex(&g[0].conversation_id),
            link: link_of(&card),
            blob: card.ciphertext,
            ps,
            robot,
        };
        for who in with {
            w.invite(ALICE, *who);
        }
        for who in admins {
            let setting = Setting::Admin {
                account: hex(&w.ps[*who].account()),
                admin: true,
            };
            let intent = GroupIntent::RoomSetting {
                conversation_id: w.conv.clone(),
                setting,
                confirmed: true,
            };
            w.act(ALICE, intent).unwrap();
        }
        w.ps[adder].rt.supply_routes(4);
        let intent = GroupIntent::AddBot {
            conversation_id: w.conv.clone(),
            link: w.link.clone(),
            blob: w.blob.clone(),
        };
        let heard = w.act(adder, intent).unwrap();
        assert!(matches!(&heard[..], [Heard::Joined { .. }]), "{heard:?}");
        w
    }

    /// `who` does it and everything that follows from it is delivered. What the bot heard.
    fn act(&mut self, who: usize, intent: GroupIntent) -> Result<Vec<Heard>, GroupError> {
        self.ps[who].dob(intent)?;
        Ok(self.deliver())
    }

    /// Every outbox until all are empty, in order, each frame to the device it is for.
    fn deliver(&mut self) -> Vec<Heard> {
        let mut heard = vec![];
        for _ in 0..12 {
            let mut idle = true;
            for from in 0..self.ps.len() {
                idle &= self.ps[from].settle_commits().is_empty();
                let items = self.ps[from].outbox();
                idle &= items.is_empty();
                let mut done = vec![];
                for it in items {
                    let o = it.to_outbound().unwrap();
                    self.ps[from].rt.supply_routes(4);
                    let (r, step) = {
                        let p = &mut self.ps[from];
                        p.rt.core.group_frame_send(&p.ctx, &o).unwrap()
                    };
                    assert!(self.ps[from].rt.settle(&step));
                    let sealed = match r {
                        Ok(sealed) => sealed,
                        // written to somebody who has left since: it goes no further
                        Err(GroupError("not_a_member")) => vec![],
                        Err(e) => panic!("from {from}: {e}: {:?}", o.to),
                    };
                    for s in sealed {
                        heard.extend(self.hand(&s));
                    }
                    done.push(it.id);
                }
                let p = &mut self.ps[from];
                let step = p.rt.core.group_outbox_done(&p.ctx, &done).unwrap();
                assert!(p.rt.settle(&step));
            }
            if idle {
                return heard;
            }
        }
        panic!("the outboxes did not drain");
    }

    fn hand(&mut self, s: &Sealed) -> Vec<Heard> {
        if s.device == self.robot.bot.identity().endpoint_id {
            let step = self.robot.open(&s.wrapper);
            for f in &step.out {
                self.hand(f);
            }
            return step.heard;
        }
        let to = (self.ps.iter())
            .position(|p| p.device_hex() == hex(&s.device))
            .expect("a member's device");
        let p = &mut self.ps[to];
        let (r, step) = p.rt.core.group_frame_receive(&p.ctx, &s.wrapper).unwrap();
        assert!(p.rt.settle(&step));
        r.unwrap_or_else(|e| panic!("to {to}: {e}"));
        vec![]
    }

    fn invite(&mut self, by: usize, who: usize) {
        let intent = GroupIntent::Invite {
            conversation_id: self.conv.clone(),
            relationship_id: self.ps[by].rels[&who].clone(),
        };
        let rep = self.ps[by].dob(intent).unwrap();
        self.ps[by].send_lane(&rep);
        self.deliver();
        settle_every(&mut self.ps);
        let invite_id = (self.ps[who].pump_lane().into_iter())
            .flat_map(|r| r.events)
            .find_map(|e| match e {
                GroupEvent::InviteReceived { invite_id } => Some(invite_id),
                _ => None,
            })
            .expect("an invitation");
        let rep = self.ps[who]
            .dob(GroupIntent::Accept {
                invite_id,
                siblings: vec![],
            })
            .unwrap();
        self.ps[who].send_lane(&rep);
        settle_every(&mut self.ps);
        self.ps[by].pump_lane();
        self.deliver();
        assert!(
            matches!(self.ps[who].view(GroupQuery::Groups), GroupView::Groups(g) if g.len() == 1),
            "the invited person is in the group"
        );
    }

    /// `who`, in charge of the group, hands it to `next` and leaves.
    fn leave(&mut self, who: usize, next: usize) {
        let intent = GroupIntent::RoomSetting {
            conversation_id: self.conv.clone(),
            setting: Setting::Successor {
                account: hex(&self.ps[next].account()),
            },
            confirmed: true,
        };
        self.act(who, intent).unwrap();
        let intent = GroupIntent::Leave {
            conversation_id: self.conv.clone(),
        };
        self.act(who, intent).unwrap();
    }

    fn text(&self, text: &str) -> GroupIntent {
        GroupIntent::SendText {
            conversation_id: self.conv.clone(),
            text: text.into(),
        }
    }

    /// `who` writes `text`: whether the bot heard exactly that, or nothing.
    fn bot_hears(&mut self, who: usize, text: &str) -> bool {
        let intent = self.text(text);
        let heard = self.act(who, intent).unwrap();
        match &heard[..] {
            [] => false,
            [Heard::Message { text: t, .. }] if t == text => true,
            _ => panic!("{heard:?}"),
        }
    }

    fn approve(&mut self, who: usize) -> Result<Vec<Heard>, GroupError> {
        let intent = GroupIntent::ApproveBot {
            conversation_id: self.conv.clone(),
            id: SERVICE.to_vec(),
        };
        self.act(who, intent)
    }

    fn shown(&self, who: usize) -> GroupScopeView {
        let GroupView::Scope(mut s) = self.ps[who].view(GroupQuery::Scope {
            conversation_id: self.conv.clone(),
        }) else {
            unreachable!()
        };
        assert_eq!(s.len(), 1);
        s.remove(0)
    }

    fn texts(&self, who: usize) -> Vec<String> {
        let GroupView::Messages(m) = self.ps[who].view(GroupQuery::Messages {
            conversation_id: self.conv.clone(),
        }) else {
            unreachable!()
        };
        m.into_iter().map(|m| m.text).collect()
    }

    /// The bot writes `text`; who took it.
    fn bot_says(&mut self, text: &str, to: &[usize]) -> Vec<bool> {
        let conv = hex(&self.conv);
        for s in self.robot.say(&conv, text) {
            self.hand(&s);
        }
        to.iter()
            .map(|p| self.texts(*p).contains(&text.to_string()))
            .collect()
    }
}

#[test]
fn a_bot_whose_adder_left_hears_nobody_until_an_admin_approves_it_again() {
    let mut w = World::new("left", &[BOB, CAROL], &[BOB], ALICE);
    for who in [ALICE, BOB, CAROL] {
        assert!(w.bot_hears(who, &format!("before {who}")));
        assert!(!w.shown(who).paused);
    }
    // approving one that is not paused changes nothing
    assert_eq!(w.approve(BOB).unwrap_err().0, "already_known");

    w.leave(ALICE, BOB);
    for who in [BOB, CAROL] {
        let v = w.shown(who);
        assert!(v.paused && !v.posts, "{who}: {v:?}");
        assert_eq!(v.can_approve, who == BOB);
        assert!(!w.bot_hears(who, &format!("while paused {who}")));
    }
    // what it says while paused is taken by nobody
    assert_eq!(w.bot_says("psst", &[BOB, CAROL]), [false, false]);

    // only an admin approves it, and approving brings nothing said meanwhile
    assert_eq!(w.approve(CAROL).unwrap_err().0, "not_authorized");
    assert_eq!(w.approve(BOB).unwrap(), vec![]);
    for who in [BOB, CAROL] {
        let v = w.shown(who);
        assert!(!v.paused && v.posts && !v.can_approve, "{who}: {v:?}");
        assert!(w.bot_hears(who, &format!("after {who}")));
    }
    assert_eq!(w.bot_says("rain at three", &[BOB, CAROL]), [true, true]);
}

#[test]
fn a_removed_adder_pauses_the_bot_and_coming_back_does_not_wake_it() {
    let mut w = World::new("removed", &[BOB, CAROL], &[BOB], BOB);
    let intent = GroupIntent::Remove {
        conversation_id: w.conv.clone(),
        account: w.ps[BOB].account(),
    };
    w.act(ALICE, intent).unwrap();
    assert!(!w.bot_hears(ALICE, "he is out"));
    assert!(!w.bot_hears(CAROL, "so he is"));

    // an hour later, as a new way to him has to outlast the old one
    for p in &mut w.ps {
        p.rt.clock.set(p.rt.clock.get() + 3_600_000);
    }
    w.robot.now_ms += 3_600_000;
    w.invite(ALICE, BOB);
    for who in [ALICE, BOB, CAROL] {
        assert!(w.shown(who).paused, "{who}");
        assert!(!w.bot_hears(who, &format!("back again {who}")));
    }
    w.approve(ALICE).unwrap();
    for who in [ALICE, BOB, CAROL] {
        assert!(w.bot_hears(who, &format!("approved {who}")));
    }
}

#[test]
fn someone_who_joins_after_the_adder_left_is_heard_like_everyone_else() {
    // while it is paused
    let mut w = World::new("newer", &[BOB], &[BOB], ALICE);
    w.leave(ALICE, BOB);
    w.invite(BOB, CAROL);
    assert!(w.shown(CAROL).paused);
    assert!(!w.bot_hears(CAROL, "new here"));
    assert!(!w.bot_hears(BOB, "hello Carol"));
    w.approve(BOB).unwrap();
    assert!(!w.shown(CAROL).paused);
    assert!(w.bot_hears(CAROL, "and now"));
    assert!(w.bot_hears(BOB, "both of us"));
    assert_eq!(w.bot_says("welcome", &[BOB, CAROL]), [true, true]);

    // and once it was approved again
    let mut w = World::new("later", &[BOB], &[BOB], ALICE);
    w.leave(ALICE, BOB);
    w.approve(BOB).unwrap();
    w.invite(BOB, CAROL);
    assert!(!w.shown(CAROL).paused);
    assert!(w.bot_hears(CAROL, "new here"));
    assert!(w.bot_hears(BOB, "hello Carol"));
    assert_eq!(w.bot_says("welcome", &[BOB, CAROL]), [true, true]);
}

#[test]
fn a_message_still_waiting_when_the_bot_is_paused_never_reaches_it() {
    let mut w = World::new("queued", &[BOB, CAROL], &[BOB], BOB);
    // Carol writes, and it has not left her device when she learns that Bob is out
    let intent = w.text("written before");
    w.ps[CAROL].dob(intent).unwrap();
    let endpoint = w.robot.bot.identity().endpoint_id.to_vec();
    let waiting = |w: &World| {
        (w.ps[CAROL].outbox().iter())
            .filter(|i| matches!(&*i.wire, GroupWire::App { .. }))
            .filter(|i| {
                matches!(&i.to_outbound().unwrap().to, Target::Device { device, .. } if *device == endpoint)
            })
            .count()
    };
    assert_eq!(waiting(&w), 1);
    let kept = w.ps[CAROL].outbox();
    let intent = GroupIntent::Remove {
        conversation_id: w.conv.clone(),
        account: w.ps[BOB].account(),
    };
    w.ps[ALICE].dob(intent).unwrap();
    // only Alice's frames travel
    for it in w.ps[ALICE].outbox() {
        let o = it.to_outbound().unwrap();
        w.ps[ALICE].rt.supply_routes(4);
        let p = &mut w.ps[ALICE];
        let (r, step) = p.rt.core.group_frame_send(&p.ctx, &o).unwrap();
        assert!(p.rt.settle(&step));
        for s in r.unwrap() {
            w.hand(&s);
        }
        let p = &mut w.ps[ALICE];
        let step = p.rt.core.group_outbox_done(&p.ctx, &[it.id]).unwrap();
        assert!(p.rt.settle(&step));
    }
    w.ps[CAROL].settle_commits();
    assert_eq!(waiting(&w), 0, "taken out of the outbox");
    // a frame somebody kept is refused where it would be sealed
    let stale = (kept.iter())
        .map(|i| i.to_outbound().unwrap())
        .find(|o| matches!(&o.to, Target::Device { device, .. } if *device == endpoint))
        .unwrap();
    let p = &mut w.ps[CAROL];
    let (r, step) = p.rt.core.group_frame_send(&p.ctx, &stale).unwrap();
    assert!(p.rt.settle(&step));
    assert_eq!(r.unwrap_err().0, "bot_paused");

    assert_eq!(w.approve(ALICE).unwrap(), vec![], "nothing from before");
    assert!(w.texts(ALICE).contains(&"written before".to_string()));
    assert!(w.bot_hears(CAROL, "written after"));
}

#[test]
fn whoever_approved_it_answers_for_it_from_then_on() {
    let mut w = World::new("chain", &[BOB, CAROL], &[BOB, CAROL], ALICE);
    w.leave(ALICE, BOB);
    w.approve(BOB).unwrap();
    assert!(w.bot_hears(CAROL, "one"));
    w.leave(BOB, CAROL);
    assert!(w.shown(CAROL).paused);
    assert!(!w.bot_hears(CAROL, "two"));
    w.approve(CAROL).unwrap();
    assert!(w.bot_hears(CAROL, "three"));
}

#[test]
fn someone_new_agrees_with_the_others_about_a_bot_whose_adder_is_no_longer_an_admin() {
    let mut w = World::new("demoted", &[BOB], &[BOB], BOB);
    let setting = Setting::Admin {
        account: hex(&w.ps[BOB].account()),
        admin: false,
    };
    let intent = GroupIntent::RoomSetting {
        conversation_id: w.conv.clone(),
        setting,
        confirmed: true,
    };
    w.act(ALICE, intent).unwrap();
    for who in [ALICE, BOB] {
        assert!(!w.shown(who).paused, "{who}");
        assert!(w.bot_hears(who, &format!("still here {who}")));
    }
    w.invite(ALICE, CAROL);
    assert!(!w.shown(CAROL).paused);
    assert!(w.bot_hears(CAROL, "new here"));
    assert_eq!(
        w.bot_says("welcome", &[ALICE, BOB, CAROL]),
        [true, true, true]
    );
}

#[test]
fn an_approval_sent_before_the_approver_lost_the_role_counts_for_everyone() {
    let mut w = World::new("race", &[BOB, CAROL], &[BOB, CAROL], CAROL);
    let intent = GroupIntent::Remove {
        conversation_id: w.conv.clone(),
        account: w.ps[CAROL].account(),
    };
    w.act(ALICE, intent).unwrap();
    assert!(w.shown(ALICE).paused);
    // Bob's approval is on its way when Alice, who has not seen it, takes the role from him
    let intent = GroupIntent::ApproveBot {
        conversation_id: w.conv.clone(),
        id: SERVICE.to_vec(),
    };
    w.ps[BOB].dob(intent).unwrap();
    let mut on_its_way = vec![];
    for it in w.ps[BOB].outbox() {
        let o = it.to_outbound().unwrap();
        let p = &mut w.ps[BOB];
        p.rt.supply_routes(4);
        let (r, step) = p.rt.core.group_frame_send(&p.ctx, &o).unwrap();
        assert!(p.rt.settle(&step));
        on_its_way.extend(r.unwrap());
        let step = p.rt.core.group_outbox_done(&p.ctx, &[it.id]).unwrap();
        assert!(p.rt.settle(&step));
    }
    let intent = GroupIntent::RoomSetting {
        conversation_id: w.conv.clone(),
        setting: Setting::Admin {
            account: hex(&w.ps[BOB].account()),
            admin: false,
        },
        confirmed: true,
    };
    w.act(ALICE, intent).unwrap();
    for s in &on_its_way {
        w.hand(s);
    }
    for who in [ALICE, BOB] {
        assert!(!w.shown(who).paused, "{who}");
        assert!(w.bot_hears(who, &format!("approved {who}")));
    }
}

#[test]
fn removing_a_bot_ends_what_was_approved_before() {
    let mut w = World::new("again", &[BOB, CAROL], &[BOB, CAROL], ALICE);
    w.leave(ALICE, BOB);
    w.approve(CAROL).unwrap();
    assert!(!w.shown(BOB).paused);
    let intent = GroupIntent::RemoveScopeMember {
        conversation_id: w.conv.clone(),
        object: 1,
        id: SERVICE.to_vec(),
    };
    w.act(BOB, intent).unwrap();
    for p in &mut w.ps {
        p.rt.clock.set(p.rt.clock.get() + 3_600_000);
    }
    w.robot.now_ms += 3_600_000;
    w.invite(BOB, ALICE);
    let setting = Setting::Admin {
        account: hex(&w.ps[ALICE].account()),
        admin: true,
    };
    let intent = GroupIntent::RoomSetting {
        conversation_id: w.conv.clone(),
        setting,
        confirmed: true,
    };
    w.act(BOB, intent).unwrap();
    let profile = om_core::groups::migration::NEW_GROUP_PROFILE;
    let card = (w.robot)
        .env(|b, e| b.card(e, profile, "Weather bot"))
        .unwrap();
    w.ps[ALICE].rt.supply_routes(4);
    let intent = GroupIntent::AddBot {
        conversation_id: w.conv.clone(),
        link: link_of(&card),
        blob: card.ciphertext,
    };
    w.act(ALICE, intent).unwrap();
    assert!(w.bot_hears(BOB, "back"));
    // Alice let it in this time, so it is her leaving that counts, not Carol's approval of the time before
    w.leave(ALICE, BOB);
    for who in [BOB, CAROL] {
        assert!(w.shown(who).paused, "{who}");
        assert!(!w.bot_hears(who, &format!("paused {who}")));
    }
}
