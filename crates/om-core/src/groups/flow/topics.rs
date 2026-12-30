// SPDX-License-Identifier: MPL-2.0
//! Room topics carried in the Room itself (ADR-0303 slice 1), in every build since ADR-0412.
//!
//! The bodies are the frozen W1 ones (kinds 7 and 11 to 14, `message.create` key 6); the Room's MLS sender and the
//! capabilities it held at acceptance authorize them, never what the event claims. Topic state is the pure
//! [`crate::room_topics`] reducer, rebuilt from the Room's accepted operations (`group_topic_log`) so a restart, a replay or
//! a second device lands on the same topics.

use super::*;
use crate::groups::topic_moderation;
use crate::room_topics::{Mode, RoomTopics, TopicError};

const K_TOPIC_CREATE: u64 = 11;
const K_TOPIC_UPDATE: u64 = 12;
const K_TOPIC_STATUS: u64 = 13;
const K_MESSAGE_TOPIC: u64 = 14;
/// Accepted topic operations kept per Room; past it new topic operations are refused (ADR-0303 rule 7).
pub(super) const MAX_TOPIC_RECORDS: usize = 4096;
/// Who has just come in, for [`AppState::group_topics_tell_newcomers`].
#[derive(Clone, Copy)]
pub(super) struct Newcomer<'a> {
    /// The account that let them in.
    pub by: &'a [u8],
    /// Whether that Commit was made on this device.
    pub by_this_device: bool,
    /// A member's new device, not a new member.
    pub device: bool,
}

impl Newcomer<'_> {
    /// Whether this device, of the account `me`, tells the newcomer what a member needs `cap` to say. One account does,
    /// the same one on every device.
    pub(super) fn told_by(&self, g: &GroupState, cap: &str, me: &[u8]) -> bool {
        let may = |account: &[u8]| {
            g.capabilities_of(&Principal::account(account.to_vec()))
                .contains(cap)
        };
        if may(self.by) {
            return self.by_this_device;
        }
        (g.membership.iter())
            .map(|m| m.principal.id.as_slice())
            .filter(|id| may(id))
            .min()
            == Some(me)
    }
}

const TOPIC_CAPS: [&str; 3] = [
    crate::room_topics::CREATE_TOPIC,
    crate::room_topics::MANAGE_TOPICS,
    crate::room_topics::POST,
];

pub(super) fn is_scope_kind(kind: u64) -> bool {
    (K_TOPIC_CREATE..=K_MESSAGE_TOPIC).contains(&kind)
}

/// The topic capabilities a Room's Admin role holds (ADR-0412).
pub(crate) const TOPIC_CAPS_ADMIN: [&str; 2] = [
    crate::room_topics::CREATE_TOPIC,
    crate::room_topics::MANAGE_TOPICS,
];
/// What a W1 creator holds beside them: installing a service (ADR-0303 slice 3, ADR-0448), and in an engineering
/// build adding a bridge (ADR-0309).
#[cfg(all(feature = "services", not(feature = "scope-engines")))]
pub(crate) const ADMIN_EXTRA: [&str; 1] = [crate::service_room_member::INSTALL];
#[cfg(feature = "scope-engines")]
pub(crate) const ADMIN_EXTRA: [&str; 2] = [
    crate::service_room_member::INSTALL,
    crate::bridge_room::ADD_BRIDGE,
];

fn clock(ev: &events::Event) -> u64 {
    ev.clock
        .physical_ms
        .saturating_mul(65536)
        .saturating_add(u64::from(ev.clock.logical.min(0xffff)))
}

/// Whether `caps` moderate the topic `topic` (hex; ADR-0434).
pub(super) fn moderates(caps: &BTreeSet<String>, topic: &str) -> bool {
    h16(topic).is_some_and(|t| caps.contains(&topic_moderation::mark(&t)))
}

/// A topic's moderator manages that one: the record about it carries the capability, so a replay says the same.
fn manage_in(rec_caps: &mut Vec<String>, caps: &BTreeSet<String>, topic: Option<&str>) {
    let manage = crate::room_topics::MANAGE_TOPICS;
    if topic.is_some_and(|t| moderates(caps, t)) && !rec_caps.iter().any(|c| c == manage) {
        rec_caps.push(manage.to_string());
    }
}

fn h16(s: &str) -> Option<[u8; 16]> {
    unhex(s).ok()?.try_into().ok()
}

fn bytes16(v: Option<&V>) -> Option<[u8; 16]> {
    v?.b().ok()?.try_into().ok()
}

fn replay(t: &mut RoomTopics, r: &GroupTopicRec) -> Result<(), TopicError> {
    let caps: BTreeSet<String> = r.caps.iter().cloned().collect();
    let actor = r.actor.as_bytes();
    let event = h16(&r.event).ok_or(TopicError::Malformed)?;
    let topic = match r.topic.as_deref() {
        None => None,
        Some(t) => Some(h16(t).ok_or(TopicError::Malformed)?),
    };
    let at = (r.clock, event);
    match r.kind {
        events::K_CREATE => t.post(Mode::Chat, r.top_level, event, actor.to_vec(), topic),
        K_TOPIC_CREATE => t.create(
            &caps,
            actor.to_vec(),
            topic.ok_or(TopicError::Malformed)?,
            r.title.as_deref().unwrap_or_default(),
            at,
        ),
        K_TOPIC_UPDATE => t.update(
            &caps,
            actor,
            topic.ok_or(TopicError::Malformed)?,
            r.title.as_deref().unwrap_or_default(),
            at,
        ),
        K_TOPIC_STATUS => t.set_status(
            &caps,
            actor,
            topic.ok_or(TopicError::Malformed)?,
            u64::from(r.status.unwrap_or(0)),
            at,
        ),
        K_MESSAGE_TOPIC => {
            let message = r
                .message
                .as_deref()
                .and_then(h16)
                .ok_or(TopicError::Malformed)?;
            t.move_message(&caps, actor, message, topic, at)
        }
        _ => Err(TopicError::Malformed),
    }
}

/// The Room's topic reducer as its accepted operations leave it.
pub(super) fn rebuild(log: &[GroupTopicRec]) -> RoomTopics {
    let mut t = RoomTopics::new();
    // Topics first, so a change that arrived before its topic applies once the topic is here (ADR-0121 rule 6).
    let made = |r: &&GroupTopicRec| r.kind == K_TOPIC_CREATE;
    for r in log
        .iter()
        .filter(made)
        .chain(log.iter().filter(|r| !made(r)))
    {
        // every record was accepted once; a replay that refuses now changes nothing
        let _ = replay(&mut t, r);
    }
    t
}

fn topic_caps(caps: &BTreeSet<String>) -> Vec<String> {
    TOPIC_CAPS
        .iter()
        .filter(|c| caps.contains(**c))
        .map(|c| c.to_string())
        .collect()
}

/// `message.create` key 6: the topic must exist in this Room. Called before the message is logged.
pub(super) fn check_topic(log: Option<&Vec<GroupTopicRec>>, topic: &str) -> bool {
    let Some(id) = h16(topic) else { return false };
    log.is_some_and(|l| rebuild(l).topic(&id).is_some())
}

/// The body against its frozen W1 struct (om-w1-event-bodies.json): no unknown key, every bound.
fn strict_body(ev: &events::Event) -> bool {
    let name = match ev.kind {
        super::K_REDACT => "ModerationRedact",
        K_TOPIC_CREATE => "TopicCreate",
        K_TOPIC_UPDATE => "TopicUpdate",
        K_TOPIC_STATUS => "TopicStatusSet",
        K_MESSAGE_TOPIC => "MessageTopicSet",
        _ => return false,
    };
    om_codec::Registry::w1()
        .check_struct(name, &cbor::encode(&ev.body), 65536)
        .is_ok()
}

impl AppState {
    fn group_topic_accept(&mut self, conv: &[u8], rec: GroupTopicRec) -> Result<(), &'static str> {
        let log = self.group_topic_log.entry(h(conv)).or_default();
        if log
            .iter()
            .any(|r| r.event == rec.event && r.kind == rec.kind)
        {
            return Err("duplicate");
        }
        if log.len() >= MAX_TOPIC_RECORDS {
            return Err("too_many_topic_events");
        }
        let mut t = rebuild(log);
        let early = matches!(rec.kind, K_TOPIC_UPDATE | K_TOPIC_STATUS);
        let applied = match replay(&mut t, &rec) {
            // kept, and it applies when its topic arrives; the sender's capabilities are kept with it
            Err(TopicError::UnknownTopic) if early => Ok(()),
            other => other,
        };
        applied.map_err(|e| match e {
            TopicError::NotAuthorized => "sender_not_authorized",
            TopicError::Duplicate => "duplicate_topic",
            TopicError::UnknownTopic => "unknown_topic",
            TopicError::UnknownMessage => "unknown_message",
            TopicError::Malformed | TopicError::TopicRequired => "unsupported_event",
        })?;
        log.push(rec);
        Ok(())
    }

    /// Apply an authenticated event of a Room scope kind (a topic kind).
    pub(super) fn group_apply_scope(
        &mut self,
        conv: &[u8],
        author: &Author,
        ev: &events::Event,
    ) -> Applied {
        // the Room path decodes with the W0 registry, which keeps these bodies opaque: hold each to its frozen W1 struct
        if !strict_body(ev) {
            return Applied::Refused("unsupported_event");
        }
        self.group_apply_topic(conv, author, ev)
    }

    fn group_apply_topic(&mut self, conv: &[u8], author: &Author, ev: &events::Event) -> Applied {
        let at = clock(ev);
        let event = hex(&ev.event_id);
        let base = GroupTopicRec {
            kind: ev.kind,
            actor: author.account.clone(),
            caps: topic_caps(&author.caps),
            clock: at,
            event: event.clone(),
            ..GroupTopicRec::default()
        };
        let rec = match ev.kind {
            K_TOPIC_CREATE | K_TOPIC_UPDATE => {
                let (Some(topic), Some(title)) = (
                    bytes16(ev.body.opt(0)),
                    ev.body.opt(1).and_then(|t| t.t().ok()),
                ) else {
                    return Applied::Refused("unsupported_event");
                };
                let topic = hex(&topic);
                let mut base = base;
                if ev.kind == K_TOPIC_UPDATE {
                    manage_in(&mut base.caps, &author.caps, Some(&topic));
                }
                GroupTopicRec {
                    topic: Some(topic),
                    title: Some(title.to_string()),
                    ..base
                }
            }
            K_TOPIC_STATUS => {
                let (Some(topic), Some(status)) = (
                    bytes16(ev.body.opt(0)),
                    ev.body
                        .opt(1)
                        .and_then(|s| s.u().ok())
                        .filter(|s| (1..=3).contains(s)),
                ) else {
                    return Applied::Refused("unsupported_event");
                };
                let unchanged = (self.group_topic_log.get(&h(conv))).is_some_and(|l| {
                    rebuild(l)
                        .topic(&topic)
                        .is_some_and(|t| t.status as u64 == status)
                });
                if unchanged {
                    return Applied::Nothing;
                }
                let topic = hex(&topic);
                let mut base = base;
                manage_in(&mut base.caps, &author.caps, Some(&topic));
                GroupTopicRec {
                    topic: Some(topic),
                    status: Some(status as u8),
                    ..base
                }
            }
            K_MESSAGE_TOPIC => {
                let Some(message) = bytes16(ev.body.opt(0)) else {
                    return Applied::Refused("unsupported_event");
                };
                let topic = match ev.body.opt(1) {
                    None => None,
                    Some(v) => match bytes16(Some(v)) {
                        Some(t) => Some(hex(&t)),
                        None => return Applied::Refused("unsupported_event"),
                    },
                };
                let message = hex(&message);
                let Some(m) = self
                    .group_msgs
                    .get(&h(conv))
                    .and_then(|log| log.iter().find(|m| m.id == message && !m.deleted))
                    .cloned()
                else {
                    return Applied::Refused("unknown_message");
                };
                // A message enters the reducer at its first move, where it was sent. Recording every message sent into a
                // topic would use up the Room's topic records on ordinary chat.
                let known = self
                    .group_topic_log
                    .get(&h(conv))
                    .and_then(|l| h16(&message).map(|id| rebuild(l).placement(&id).is_some()))
                    .unwrap_or(false);
                if !known {
                    let post = GroupTopicRec {
                        kind: events::K_CREATE,
                        actor: m.sender_account.clone(),
                        clock: m
                            .clock_ms
                            .saturating_mul(65536)
                            .saturating_add(u64::from(m.clock_logical.min(0xffff))),
                        event: message.clone(),
                        topic: m
                            .topic
                            .clone()
                            .filter(|t| check_topic(self.group_topic_log.get(&h(conv)), t)),
                        top_level: m.reply_to.is_none(),
                        ..GroupTopicRec::default()
                    };
                    if let Err(why) = self.group_topic_accept(conv, post) {
                        return Applied::Refused(why);
                    }
                }
                // A topic's moderator moves what was sent into that topic, wherever it has been moved since.
                let sent = self.group_sent_topic(conv, &message);
                let mut base = base;
                manage_in(&mut base.caps, &author.caps, sent.as_deref());
                let accepted = self.group_topic_accept(
                    conv,
                    GroupTopicRec {
                        message: Some(message.clone()),
                        topic,
                        ..base
                    },
                );
                if let Err(why) = accepted {
                    return Applied::Refused(why);
                }
                let placed = self
                    .group_topic_log
                    .get(&h(conv))
                    .and_then(|l| rebuild(l).placement(&h16(&message)?))
                    .flatten()
                    .map(|t| hex(&t));
                if let Some(m) = self
                    .group_msgs
                    .get_mut(&h(conv))
                    .and_then(|log| log.iter_mut().find(|m| m.id == message))
                {
                    if m.topic == placed {
                        return Applied::Nothing;
                    }
                    m.topic = placed;
                }
                return Applied::Changed(message);
            }
            _ => return Applied::Refused("unsupported_kind"),
        };
        match self.group_topic_accept(conv, rec) {
            Ok(()) => Applied::Topics,
            // a topic told again to a newcomer is one this device already has
            Err("duplicate" | "duplicate_topic") => Applied::Nothing,
            Err(why) => Applied::Refused(why),
        }
    }

    /// Say the Room's open topics again when someone (or a new device of a member) has just come in: they were told in
    /// messages sent before it could read them (ADR-0412). One account speaks, the same one on every device: whoever
    /// let the newcomer in if they may create topics, else the first member account that may.
    pub(super) fn group_topics_tell_newcomers(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        newcomer: Newcomer<'_>,
        rep: &mut GroupReply,
    ) {
        let Ok(g) = self.group_state(conv) else {
            return;
        };
        let create = crate::room_topics::CREATE_TOPIC;
        if !newcomer.told_by(&g, create, &ctx.my_account) {
            return;
        }
        for t in self.group_topics(conv, &h(&ctx.my_account)) {
            let Some(id) = h16(&t.id) else { continue };
            if t.status == 3 {
                continue;
            }
            let body = V::M(vec![(0, V::B(id.to_vec())), (1, V::T(t.title))]);
            let needs = Some(crate::room_topics::CREATE_TOPIC);
            if self
                .group_emit(ctx, conv, K_TOPIC_CREATE, body, needs, rep)
                .is_err()
            {
                return;
            }
            if t.status != 1 {
                let body = V::M(vec![(0, V::B(id.to_vec())), (1, V::U(u64::from(t.status)))]);
                let _ = self.group_emit(ctx, conv, K_TOPIC_STATUS, body, None, rep);
            }
        }
    }

    /// The topic a message was sent into: what a topic's moderator may act on (ADR-0434). Where it was moved later
    /// says nothing, so that no move widens what a moderator reaches and every device answers alike.
    pub(super) fn group_sent_topic(&self, conv: &[u8], message: &str) -> Option<String> {
        let sent = (self.group_topic_log.get(&h(conv))).and_then(|l| {
            l.iter()
                .find(|r| r.kind == events::K_CREATE && r.event == message)
        });
        match sent {
            Some(r) => r.topic.clone(),
            None => self
                .group_msgs
                .get(&h(conv))?
                .iter()
                .find(|m| m.id == message)?
                .topic
                .clone(),
        }
    }

    /// The Room's topics, oldest first.
    pub(super) fn group_topics(&self, conv: &[u8], me: &str) -> Vec<GroupTopicView> {
        let Some(log) = self.group_topic_log.get(&h(conv)) else {
            return Vec::new();
        };
        let me_caps = self
            .group_state(conv)
            .ok()
            .map(|g| g.capabilities_of(&Principal::account(unhex(me).unwrap_or_default())))
            .unwrap_or_default();
        let moderators = self
            .group_state(conv)
            .map(|g| g.topic_moderators())
            .unwrap_or_default();
        let t = rebuild(log);
        let mut out: Vec<(crate::room_topics::Stamp, GroupTopicView)> = t
            .topics()
            .map(|(id, topic)| {
                let created_by = String::from_utf8_lossy(&topic.created_by).into_owned();
                let moderating = me_caps.contains(&topic_moderation::mark(id));
                let can_manage = created_by == me
                    || me_caps.contains(crate::room_topics::MANAGE_TOPICS)
                    || moderating;
                (
                    topic.created,
                    GroupTopicView {
                        id: hex(id),
                        title: topic.title.clone(),
                        status: topic.status as u8,
                        created_by,
                        can_manage,
                        moderators: moderators
                            .iter()
                            .filter(|x| x.topic == *id)
                            .map(|x| hex(&x.who.id))
                            .collect(),
                        moderating,
                    },
                )
            })
            .collect();
        out.sort_by_key(|a| a.0);
        out.into_iter().map(|(_, v)| v).collect()
    }

    pub(super) fn group_create_topic(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        title: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        if title.trim().is_empty() || title.len() > 256 {
            return err("bad_text");
        }
        let id = rand16(ctx.rng);
        let body = V::M(vec![(0, V::B(id)), (1, V::T(title.to_string()))]);
        self.group_emit(
            ctx,
            conv,
            K_TOPIC_CREATE,
            body,
            Some(crate::room_topics::CREATE_TOPIC),
            rep,
        )
    }

    /// `message.create` key 6 for a message being sent: the topic chosen, or the one of the message it answers, so a
    /// reply stays where the thing it answers is.
    pub(super) fn group_place_in_topic(
        &self,
        conv: &[u8],
        body: &mut V,
        topic: Option<&str>,
        reply_to: Option<&str>,
    ) {
        let topic = topic
            .map(str::to_owned)
            .or_else(|| self.group_shown(conv, reply_to?)?.topic.clone())
            .and_then(|t| self.group_topic_known(conv, &t).ok());
        if let (Some(id), V::M(entries)) = (topic, body) {
            entries.push((6, V::B(id.to_vec())));
        }
    }

    pub(super) fn group_topic_known(&self, conv: &[u8], topic: &str) -> R<[u8; 16]> {
        if !check_topic(self.group_topic_log.get(&h(conv)), topic) {
            return err("not_found");
        }
        id16(topic)
    }

    fn group_may_manage(&self, ctx: &GroupCtx<'_>, conv: &[u8], topic: &str) -> R<()> {
        let mine = h(&ctx.my_account);
        if self
            .group_topics(conv, &mine)
            .iter()
            .any(|t| t.id == topic && t.can_manage)
        {
            Ok(())
        } else {
            err("not_authorized")
        }
    }

    pub(super) fn group_rename_topic(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        topic: &str,
        title: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        if title.trim().is_empty() || title.len() > 256 {
            return err("bad_text");
        }
        let id = self.group_topic_known(conv, topic)?;
        self.group_may_manage(ctx, conv, topic)?;
        let body = V::M(vec![(0, V::B(id.to_vec())), (1, V::T(title.to_string()))]);
        self.group_emit(ctx, conv, K_TOPIC_UPDATE, body, None, rep)
    }

    pub(super) fn group_set_topic_status(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        topic: &str,
        status: u8,
        rep: &mut GroupReply,
    ) -> R<()> {
        if !(1..=3).contains(&status) {
            return err("bad_status");
        }
        let id = self.group_topic_known(conv, topic)?;
        self.group_may_manage(ctx, conv, topic)?;
        let body = V::M(vec![(0, V::B(id.to_vec())), (1, V::U(u64::from(status)))]);
        self.group_emit(ctx, conv, K_TOPIC_STATUS, body, None, rep)
    }

    pub(super) fn group_move_to_topic(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        message: &str,
        topic: Option<&str>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let Some(m) = self.group_shown(conv, message) else {
            return err("not_found");
        };
        let mine = m.sender_account == h(&ctx.my_account);
        let target = id16(message)?;
        let topic = match topic {
            None => None,
            Some(t) => Some(self.group_topic_known(conv, t)?),
        };
        let g = self.group_state(conv)?;
        let caps = g.capabilities_of(&Principal::account(ctx.my_account.clone()));
        let sent = self.group_sent_topic(conv, message);
        if !((mine && caps.contains(CAP_POST))
            || caps.contains(crate::room_topics::MANAGE_TOPICS)
            || sent.is_some_and(|t| moderates(&caps, &t)))
        {
            return err("not_authorized");
        }
        let mut entries = vec![(0, V::B(target.to_vec()))];
        if let Some(t) = topic {
            entries.push((1, V::B(t.to_vec())));
        }
        self.group_emit(ctx, conv, K_MESSAGE_TOPIC, V::M(entries), None, rep)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(kind: u64, body: V) -> events::Event {
        let bytes = events::Header {
            event_id: [1; 16],
            conversation_id: [2; 32],
            author_account: [3; 32],
            author_device: [4; 16],
            clock: events::Hlc {
                physical_ms: 1,
                logical: 0,
            },
            kind,
            body,
        }
        .encode();
        events::parse(&bytes).expect("parses")
    }

    #[test]
    fn a_change_that_came_before_its_topic_applies_when_the_topic_arrives() {
        let rec = |kind, event: u8, title: Option<&str>, status| GroupTopicRec {
            kind,
            actor: "aa".into(),
            caps: TOPIC_CAPS.iter().map(|c| c.to_string()).collect(),
            clock: u64::from(event),
            event: hex(&[event; 16]),
            topic: Some(hex(&[9; 16])),
            title: title.map(str::to_owned),
            status,
            ..GroupTopicRec::default()
        };
        let early = [
            rec(K_TOPIC_STATUS, 2, None, Some(2)),
            rec(K_TOPIC_CREATE, 1, Some("Plans"), None),
        ];
        let t = rebuild(&early);
        assert_eq!(t.topic(&[9; 16]).map(|t| t.status as u8), Some(2));
    }

    #[test]
    fn bodies_are_held_to_their_frozen_structs() {
        let ok = V::M(vec![(0, V::B(vec![9; 16])), (1, V::T("Plans".into()))]);
        assert!(strict_body(&event(K_TOPIC_CREATE, ok)));
        // an unknown key, a short id, an empty or too long title, a status out of range, a redact reason too long
        let extra = V::M(vec![
            (0, V::B(vec![9; 16])),
            (1, V::T("Plans".into())),
            (2, V::U(1)),
        ]);
        assert!(!strict_body(&event(K_TOPIC_CREATE, extra)));
        let short = V::M(vec![(0, V::B(vec![9; 15])), (1, V::T("Plans".into()))]);
        assert!(!strict_body(&event(K_TOPIC_UPDATE, short)));
        let empty = V::M(vec![(0, V::B(vec![9; 16])), (1, V::T(String::new()))]);
        assert!(!strict_body(&event(K_TOPIC_CREATE, empty)));
        let long = V::M(vec![(0, V::B(vec![9; 16])), (1, V::T("x".repeat(257)))]);
        assert!(!strict_body(&event(K_TOPIC_CREATE, long)));
        let status = V::M(vec![(0, V::B(vec![9; 16])), (1, V::U(4))]);
        assert!(!strict_body(&event(K_TOPIC_STATUS, status)));
        let reason = V::M(vec![(0, V::B(vec![9; 16])), (1, V::T("x".repeat(257)))]);
        assert!(!strict_body(&event(super::super::K_REDACT, reason)));
        let moved = V::M(vec![(0, V::B(vec![9; 16]))]);
        assert!(strict_body(&event(K_MESSAGE_TOPIC, moved)));
    }
}
