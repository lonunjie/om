// SPDX-License-Identifier: MPL-2.0
//! Who moderates one topic of a group (ADR-0434): the critical extension `om.critical.group-topic-moderators.v1` of
//! `GroupControlState`, and the reducer of operations 25 and 26.
//!
//! A topic moderator holds `room.manage_topics` and `room.redact_others` for that topic only
//! (SCOPED_PERMISSIONS_AND_CONVERSATION_ORGANIZATION "Topic permissions"): nothing about the group, its people or
//! another topic. Every receiver computes it from the same state.

use super::{
    GroupError, GroupState, PRINCIPAL_ACCOUNT, Principal, R, Value, authorized_by_capability, b,
    err, map, moderation, op, req, set_sorted, unique,
};
use std::collections::BTreeSet;

pub const EXTENSION: &str = "om.critical.group-topic-moderators.v1";

/// How `capabilities_of` names "moderates this topic". Internal: never in a role, a registry or on the wire.
pub const MARK: &str = "om.topic-moderator:";

/// What appointing gives away, so what the appointer must be able to give (ADR-0128 rule 10).
const GIVES: [&str; 2] = [crate::room_topics::MANAGE_TOPICS, "room.redact_others"];

/// The CDDL bound.
const MAX_ENTRIES: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TopicModerator {
    pub topic: [u8; 16],
    pub who: Principal,
    /// This appointment, so that taking it back never takes a later one (SCOPED_PERMISSIONS "Immutable reduction
    /// incarnation").
    pub instance: [u8; 16],
    /// Who appointed: the basis of the grant. The appointment lapses when they can no longer give it (ADR-0122
    /// rule 2).
    pub by: Principal,
}

pub fn mark(topic: &[u8]) -> String {
    format!("{MARK}{}", crate::crypto::hex(topic))
}

fn entry(v: &Value) -> R<TopicModerator> {
    Ok(TopicModerator {
        topic: b(req(v, 0)?)?.try_into().map_err(|_| super::BAD)?,
        who: Principal::parse(req(v, 1)?)?,
        instance: b(req(v, 2)?)?.try_into().map_err(|_| super::BAD)?,
        by: Principal::parse(req(v, 3)?)?,
    })
}

fn value(x: &TopicModerator) -> Value {
    map(vec![
        (0, Value::Bytes(x.topic.to_vec())),
        (1, x.who.value()),
        (2, Value::Bytes(x.instance.to_vec())),
        (3, x.by.value()),
    ])
}

impl GroupState {
    fn topic_moderators_entry(&self) -> Option<&Value> {
        let Some(Value::Map(m)) = &self.extensions else {
            return None;
        };
        m.iter()
            .find(|(k, _)| matches!(k, Value::Text(t) if t == EXTENSION))
            .map(|(_, e)| e)
    }

    /// Every topic moderator of the group; none when the extension is absent.
    pub fn topic_moderators(&self) -> Vec<TopicModerator> {
        self.topic_moderators_parsed().unwrap_or_default()
    }

    fn topic_moderators_parsed(&self) -> R<Vec<TopicModerator>> {
        match self.topic_moderators_entry() {
            None => Ok(vec![]),
            Some(e) => super::a(req(req(e, 1)?, 0)?)?.iter().map(entry).collect(),
        }
    }

    /// The marks of the topics `p` moderates.
    pub(super) fn topic_marks(&self, p: &Principal) -> BTreeSet<String> {
        self.topic_moderators()
            .iter()
            .filter(|x| x.who == *p)
            .map(|x| mark(&x.topic))
            .collect()
    }

    /// Write `list`, keeping every other extension as it is.
    pub(super) fn set_topic_moderators(&mut self, list: &[TopicModerator]) {
        let mut m = match self.extensions.take() {
            Some(Value::Map(m)) => m,
            _ => vec![],
        };
        m.retain(|(k, _)| !matches!(k, Value::Text(t) if t == EXTENSION));
        if !list.is_empty() {
            let mut entries: Vec<Value> = list.iter().map(value).collect();
            entries.sort_by_cached_key(om_codec::encode);
            m.push((
                Value::Text(EXTENSION.into()),
                map(vec![
                    (0, Value::Bool(true)),
                    (1, map(vec![(0, set_sorted(entries))])),
                ]),
            ));
        }
        self.extensions = (!m.is_empty()).then_some(Value::Map(m));
    }
}

/// The state rules of ADR-0434.
pub(super) fn validate(s: &GroupState) -> R<()> {
    if s.topic_moderators_entry().is_none() {
        return Ok(());
    }
    let list = s.topic_moderators_parsed()?;
    if list.is_empty() {
        return err("topic_moderators_empty");
    }
    if list.len() > MAX_ENTRIES {
        return err("topic_moderators_full");
    }
    let keys: Vec<_> = list.iter().map(|x| (x.topic, x.who.clone())).collect();
    if !unique(&keys) {
        return err("topic_moderator_duplicate");
    }
    // The grant hangs on the membership: it goes when the person does.
    if list.iter().any(|x| s.member(&x.who).is_none()) {
        return err("topic_moderator_not_member");
    }
    if list.iter().any(|x| !may_give(s, &x.by)) {
        return err("topic_moderator_basis_gone");
    }
    Ok(())
}

fn may_give(s: &GroupState, by: &Principal) -> bool {
    let ceiling = s.ceiling_of(by);
    GIVES.iter().all(|c| ceiling.contains(*c))
}

/// Grant cascade (ADR-0122 rule 2): after any change to the group, appointments whose basis is gone go with it.
/// Appointing the person again is a new appointment, never the old one come back.
pub(super) fn lapse(next: &mut GroupState) {
    let list = next.topic_moderators();
    let kept: Vec<_> = (list.iter())
        .filter(|x| may_give(next, &x.by))
        .cloned()
        .collect();
    if kept.len() != list.len() {
        next.set_topic_moderators(&kept);
    }
}

pub(super) fn is_operation(o: u64) -> bool {
    o == op::TOPIC_MODERATOR_ADD || o == op::TOPIC_MODERATOR_REMOVE
}

/// Apply operation 25 or 26 to `next`, a copy of `parent`. Doing again what already holds changes nothing.
pub(super) fn apply(
    parent: &GroupState,
    next: &mut GroupState,
    operation: u64,
    args: &Value,
    actor: &Principal,
) -> R<()> {
    let name = op::NAMES[operation as usize - 1];
    if !authorized_by_capability(parent, actor, name) {
        return err("not_authorized");
    }
    let x = TopicModerator {
        topic: b(req(args, 0)?)?.try_into().map_err(|_| super::BAD)?,
        who: Principal::parse(req(args, 1)?)?,
        instance: b(req(args, 2)?)?.try_into().map_err(|_| super::BAD)?,
        by: actor.clone(),
    };
    if x.who.kind != PRINCIPAL_ACCOUNT {
        return err("principal_kind_unsupported");
    }
    let mut list = parent.topic_moderators();
    if operation == op::TOPIC_MODERATOR_ADD {
        if !may_give(parent, actor) {
            return err("exceeds_ceiling");
        }
        if parent.member(&x.who).is_none() {
            return err("target_not_member");
        }
        if !list.iter().any(|y| y.topic == x.topic && y.who == x.who) {
            list.push(x);
        }
        if list.len() > MAX_ENTRIES {
            return Err(GroupError("topic_moderators_full"));
        }
    } else {
        // Taking something from someone in charge needs someone in charge (ADR-0122 rule 9).
        if x.who != *actor {
            moderation::in_charge_ok(parent, actor, &x.who)?;
        }
        // an appointment that is already gone is no error, and a newer one stays
        list.retain(|y| y.topic != x.topic || y.who != x.who || y.instance != x.instance);
    }
    next.set_topic_moderators(&list);
    Ok(())
}
