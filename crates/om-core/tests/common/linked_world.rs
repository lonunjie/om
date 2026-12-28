// SPDX-License-Identifier: MPL-2.0
//! A world for the tests of chats that start after a link (ADR-0378): one account with up to three devices, two people.
#![allow(dead_code)]

use super::confirmation as nonce;
use om_core::api::*;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};

pub struct Party {
    pub rt: Runtime,
    pub ctx: ProfileExecutionContext,
}

/// `laptop` is the first device of the account; the others join it with [`World::link`].
pub struct World {
    pub net: LoopbackNetwork,
    pub p: Vec<Party>,
    pub op: u32,
}

pub const LAPTOP: usize = 0;
pub const PHONE: usize = 1;
pub const CAROL: usize = 2;
pub const DAVE: usize = 3;
pub const TABLET: usize = 4;

impl World {
    /// The laptop's account, an empty phone and tablet, and two people with accounts of their own. Nobody knows anybody.
    pub fn new(label: &str) -> Self {
        let net = LoopbackNetwork::default();
        let p = ["laptop", "phone", "carol", "dave", "tablet"]
            .iter()
            .map(|name| {
                let mut rt = Runtime::new(&format!("{label}-{name}"), &net);
                let ctx = if ["phone", "tablet"].contains(name) {
                    rt.open("p")
                } else {
                    super::create_profile(&mut rt, "p", name)
                };
                Party { rt, ctx }
            })
            .collect();
        World { net, p, op: 0 }
    }

    pub fn op(&mut self) -> String {
        self.op += 1;
        format!("op-{}", self.op)
    }

    pub fn settle_only(&mut self, who: &[usize]) {
        let mut parties: Vec<_> = self
            .p
            .iter_mut()
            .enumerate()
            .filter(|(i, _)| who.contains(i))
            .map(|(_, p)| (&mut p.rt, &p.ctx))
            .collect();
        settle_all(&mut parties);
    }

    pub fn settle(&mut self) {
        let all: Vec<usize> = (0..self.p.len()).collect();
        self.settle_only(&all);
    }

    pub fn later(&mut self, ms: u64) {
        for p in &self.p {
            p.rt.tick(ms);
        }
        self.settle();
    }

    pub fn dispatch(&mut self, who: usize, op: &str, body: IntentBody) {
        let p = &mut self.p[who];
        p.rt.dispatch(&p.ctx, op, body);
    }

    pub fn flush(&mut self, who: usize) {
        let p = &mut self.p[who];
        p.rt.flush_net(&p.ctx);
    }

    /// The laptop links `new` (which has no account yet).
    pub fn link(&mut self, new: usize) {
        let (offer_op, ask_op, ok_op) = (self.op(), self.op(), self.op());
        self.dispatch(LAPTOP, &offer_op, IntentBody::OfferDeviceLink);
        self.flush(LAPTOP);
        let offer: Option<LinkOfferView> = self.p[LAPTOP].rt.query(Query::GetLinkOffer {
            ctx: self.p[LAPTOP].ctx.clone(),
            operation_id: offer_op.clone(),
        });
        self.dispatch(
            new,
            &ask_op,
            IntentBody::RequestDeviceLink {
                link: offer.unwrap().link,
                admission_hash: None,
            },
        );
        self.settle();
        let l = &mut self.p[LAPTOP];
        let devices: DevicesView = l.rt.query(Query::GetDevices { ctx: l.ctx.clone() });
        let request_id = devices.link_requests[0].request_id.clone();
        let confirmation = nonce(&mut l.rt, &l.ctx, "ApproveDeviceLink", &request_id);
        l.rt.dispatch(
            &l.ctx,
            &ok_op,
            IntentBody::ApproveDeviceLink {
                request_id,
                confirmation,
            },
        );
        assert_eq!(l.rt.outcome(&l.ctx, &ok_op), Some(OutcomeClass::Committed));
        self.settle();
        self.settle();
    }

    /// `a` invites, `b` accepts, `a` says yes. Only these two are online; returns `(a's chat, b's chat)`.
    pub fn meet(&mut self, a: usize, b: usize) -> (String, String) {
        let before = (self.chats(a), self.chats(b));
        let (inv, acc, yes) = (self.op(), self.op(), self.op());
        self.dispatch(a, &inv, IntentBody::CreateInvite);
        self.flush(a);
        let link = self.p[a]
            .rt
            .query::<Option<InviteView>>(Query::GetInvite {
                ctx: self.p[a].ctx.clone(),
                operation_id: inv,
            })
            .unwrap()
            .link;
        self.dispatch(b, &acc, IntentBody::AcceptInvitation { link });
        self.settle_only(&[a, b]);
        let intros: Vec<IntroductionRequest> = self.p[a].rt.query(Query::GetIntroductions {
            ctx: self.p[a].ctx.clone(),
        });
        self.dispatch(
            a,
            &yes,
            IntentBody::AcceptIntroduction {
                request_id: intros[0].id.clone(),
            },
        );
        self.settle_only(&[a, b]);
        let new = |now: Vec<String>, old: &[String]| {
            now.into_iter()
                .find(|c| !old.contains(c))
                .expect("a new chat")
        };
        (new(self.chats(a), &before.0), new(self.chats(b), &before.1))
    }

    pub fn chats(&self, who: usize) -> Vec<String> {
        let p = &self.p[who];
        p.rt.query::<Vec<ConversationSummary>>(Query::GetConversationList { ctx: p.ctx.clone() })
            .into_iter()
            .map(|c| {
                assert_eq!(c.relationship, RelationshipStateCode::Active);
                c.id
            })
            .collect()
    }

    pub fn say(&mut self, who: usize, conv: &str, text: &str) {
        let op = self.op();
        self.dispatch(
            who,
            &op,
            IntentBody::SendMessage {
                conversation_id: conv.into(),
                draft: Draft {
                    text: text.into(),
                    reply_to: None,
                    topic_id: None,
                    thread_root_id: None,
                },
            },
        );
    }

    pub fn texts(&self, who: usize, conv: &str) -> Vec<String> {
        let p = &self.p[who];
        let v: ConversationView = p.rt.query(Query::GetConversationView {
            ctx: p.ctx.clone(),
            conversation_id: conv.into(),
        });
        let mut t: Vec<String> = v
            .timeline
            .into_iter()
            .map(|t| match t {
                TimelineItem::Incoming { text, .. } => format!("in {text}"),
                TimelineItem::Outgoing { text, .. } => format!("out {text}"),
            })
            .collect();
        t.sort();
        t
    }

    pub fn current_device(&self, who: usize) -> String {
        let p = &self.p[who];
        let v: DevicesView = p.rt.query(Query::GetDevices { ctx: p.ctx.clone() });
        v.devices.into_iter().find(|d| d.is_current).unwrap().id
    }

    /// `other` started the chat `conv` with `peer` (whose chat is `peer_conv`): both devices and the peer talk in it.
    pub fn everyone_talks(&mut self, conv: &str, devices: &[usize], peer: usize, peer_conv: &str) {
        for d in devices {
            assert_eq!(
                self.chats(*d).iter().filter(|c| *c == conv).count(),
                1,
                "device {d} has the chat once"
            );
        }
        let (had, peer_had) = (self.texts(devices[0], conv), self.texts(peer, peer_conv));
        for d in devices {
            self.say(*d, conv, &format!("from device {d}"));
            self.settle();
        }
        self.say(peer, peer_conv, "to all of you");
        self.settle();
        self.settle();
        let mut want = had;
        want.push("in to all of you".into());
        want.extend(devices.iter().map(|d| format!("out from device {d}")));
        want.sort();
        for d in devices {
            assert_eq!(self.texts(*d, conv), want, "device {d}");
        }
        let mut want = peer_had;
        want.push("out to all of you".into());
        want.extend(devices.iter().map(|d| format!("in from device {d}")));
        want.sort();
        assert_eq!(self.texts(peer, peer_conv), want, "the other person");
    }
}
