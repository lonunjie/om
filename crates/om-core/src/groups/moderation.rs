// SPDX-License-Identifier: MPL-2.0
//! Who is banned, timed out or restricted in a group, and slow mode (ADR-0371): the critical extension
//! `om.critical.group-moderation.v1` of `GroupControlState`, and the reducer of operations 17 to 23.
//!
//! Everything here ends by a Commit and never by a clock: `until` is what people are shown, and the time at which an
//! admin's device commits the lift (ADR-0122 rule 10). A timeout or restriction names the person, not one membership,
//! and stays when they leave, so that leaving and coming back does not end it.

use super::{
    GroupError, GroupState, PRINCIPAL_ACCOUNT, Principal, R, Value, authorized_by_capability,
    drop_member, err, map, op, opt, req, set_sorted, u, unique,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

pub const EXTENSION: &str = "om.critical.group-moderation.v1";

pub const BAN: &str = "room.ban_member";
pub const TIMEOUT: &str = "room.timeout_member";
pub const RESTRICT: &str = "room.restrict_member";
pub const SLOW_MODE: &str = "room.set_slow_mode";
/// What a new group's `Admin` role holds for this beside the W1 capabilities.
pub const ADMIN_CAPS: [&str; 4] = [BAN, TIMEOUT, RESTRICT, SLOW_MODE];

/// The CDDL bounds.
const MAX_ENTRIES: usize = 256;
pub const MAX_SLOW_MODE_S: u64 = 86_400;

/// One thing a restricted person may not do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Limit {
    Post = 1,
    Upload = 2,
    React = 3,
    /// Messages and polls that contain a link; there is no capability for it, receivers look at the content.
    Links = 4,
}

impl Limit {
    pub const ALL: [Limit; 4] = [Self::Post, Self::Upload, Self::React, Self::Links];

    fn capabilities(self) -> &'static [&'static str] {
        match self {
            Self::Post => &["room.post", "room.reply", "room.start_call"],
            Self::Upload => &["room.upload"],
            Self::React => &["room.react"],
            Self::Links => &[],
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ban {
    pub who: Principal,
    pub until: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Timeout {
    pub who: Principal,
    pub until: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Restriction {
    pub who: Principal,
    pub limits: BTreeSet<Limit>,
    pub until: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Moderation {
    pub bans: Vec<Ban>,
    pub timeouts: Vec<Timeout>,
    pub restrictions: Vec<Restriction>,
    pub slow_mode: Option<u64>,
}

fn limits(v: &Value) -> R<BTreeSet<Limit>> {
    super::a(v)?
        .iter()
        .map(|k| {
            let k = u(k)?;
            Limit::ALL
                .into_iter()
                .find(|l| *l as u64 == k)
                .ok_or(super::BAD)
        })
        .collect()
}

pub(super) fn limits_value(l: &BTreeSet<Limit>) -> Value {
    Value::Array(l.iter().map(|l| Value::Uint(*l as u64)).collect())
}

fn list<T>(v: &Value, k: u64, f: impl Fn(&Value) -> R<T>) -> R<Vec<T>> {
    Ok(opt(v, k, |x| super::a(x)?.iter().map(&f).collect::<R<_>>())?.unwrap_or_default())
}

impl Moderation {
    fn parse(v: &Value) -> R<Self> {
        let who = |e: &Value| Principal::parse(req(e, 0)?);
        Ok(Moderation {
            bans: list(v, 0, |e| {
                Ok(Ban {
                    who: who(e)?,
                    until: opt(e, 1, u)?,
                })
            })?,
            timeouts: list(v, 1, |e| {
                Ok(Timeout {
                    who: who(e)?,
                    until: u(req(e, 1)?)?,
                })
            })?,
            restrictions: list(v, 2, |e| {
                Ok(Restriction {
                    who: who(e)?,
                    limits: limits(req(e, 1)?)?,
                    until: opt(e, 2, u)?,
                })
            })?,
            slow_mode: opt(v, 3, u)?,
        })
    }

    fn value(&self) -> Value {
        let entry = |who: &Principal, l: Option<Value>, until: Option<u64>| {
            let mut m = vec![(0, who.value())];
            let k = 1 + l.is_some() as u64;
            m.extend(l.map(|l| (1, l)));
            m.extend(until.map(|t| (k, Value::Uint(t))));
            map(m)
        };
        let mut m = vec![];
        let mut set = |k: u64, mut x: Vec<Value>| {
            if !x.is_empty() {
                x.sort_by_cached_key(om_codec::encode);
                m.push((k, set_sorted(x)));
            }
        };
        set(
            0,
            (self.bans.iter())
                .map(|b| entry(&b.who, None, b.until))
                .collect(),
        );
        set(
            1,
            (self.timeouts.iter())
                .map(|t| entry(&t.who, None, Some(t.until)))
                .collect(),
        );
        set(
            2,
            (self.restrictions.iter())
                .map(|x| entry(&x.who, Some(limits_value(&x.limits)), x.until))
                .collect(),
        );
        m.extend(self.slow_mode.map(|s| (3, Value::Uint(s))));
        map(m)
    }

    fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    pub fn banned(&self, p: &Principal) -> bool {
        self.bans.iter().any(|b| b.who == *p)
    }

    pub fn timeout(&self, p: &Principal) -> Option<&Timeout> {
        self.timeouts.iter().find(|t| t.who == *p)
    }

    /// Everything that ends by itself: the operation that ends it, for whom, and about when (seconds).
    pub(super) fn ends(&self) -> Vec<(u64, Principal, u64)> {
        let bans =
            (self.bans.iter()).filter_map(|b| Some((op::MEMBER_UNBAN, b.who.clone(), b.until?)));
        let timeouts =
            (self.timeouts.iter()).map(|t| (op::RESTRICTION_UNTIMEOUT, t.who.clone(), t.until));
        let limits = (self.restrictions.iter())
            .filter_map(|x| Some((op::RESTRICTION_LIFT, x.who.clone(), x.until?)));
        bans.chain(timeouts).chain(limits).collect()
    }

    /// The arguments that end `operation` for `who` completely.
    pub(super) fn end_args(&self, operation: u64, who: &Principal) -> Value {
        let mut a = vec![(0, who.value())];
        if operation == op::RESTRICTION_LIFT
            && let Some(x) = self.restriction(who)
        {
            a.push((1, limits_value(&x.limits)));
        }
        map(a)
    }

    pub fn restriction(&self, p: &Principal) -> Option<&Restriction> {
        self.restrictions.iter().find(|x| x.who == *p)
    }

    /// Whether messages of `p` that contain a link are refused.
    pub fn no_links(&self, p: &Principal) -> bool {
        self.restriction(p)
            .is_some_and(|x| x.limits.contains(&Limit::Links))
    }

    /// Take away what `p` may not do now. A person in a timeout may do nothing that needs a capability: they read, take
    /// back their own messages, and leave.
    pub(super) fn reduce(&self, p: &Principal, held: &mut BTreeSet<String>) {
        if self.timeout(p).is_some() {
            held.clear();
        }
        for l in self.restriction(p).iter().flat_map(|x| &x.limits) {
            for c in l.capabilities() {
                held.remove(*c);
            }
        }
    }
}

impl GroupState {
    fn moderation_entry(&self) -> Option<&Value> {
        let Some(Value::Map(m)) = &self.extensions else {
            return None;
        };
        m.iter()
            .find(|(k, _)| matches!(k, Value::Text(t) if t == EXTENSION))
            .map(|(_, e)| e)
    }

    /// Who is banned, timed out or restricted here, and slow mode. Nothing is set when the extension is absent; a state
    /// whose extension does not parse never passes [`super::validate_state`].
    pub fn moderation(&self) -> Moderation {
        self.moderation_parsed().unwrap_or_default()
    }

    fn moderation_parsed(&self) -> R<Moderation> {
        match self.moderation_entry() {
            None => Ok(Moderation::default()),
            Some(e) => Moderation::parse(req(e, 1)?),
        }
    }

    /// Write `x`, keeping every other extension as it is.
    pub(super) fn set_moderation(&mut self, x: &Moderation) {
        let mut m = match self.extensions.take() {
            Some(Value::Map(m)) => m,
            _ => vec![],
        };
        m.retain(|(k, _)| !matches!(k, Value::Text(t) if t == EXTENSION));
        if !x.is_empty() {
            m.push((
                Value::Text(EXTENSION.into()),
                map(vec![(0, Value::Bool(true)), (1, x.value())]),
            ));
        }
        self.extensions = (!m.is_empty()).then_some(Value::Map(m));
    }
}

/// The state rules of ADR-0371, after the twelve of ADR-0176.
pub(super) fn validate(s: &GroupState) -> R<()> {
    if s.moderation_entry().is_none() {
        return Ok(());
    }
    let x = s.moderation_parsed()?;
    if x.is_empty() {
        return err("moderation_empty");
    }
    let bans: Vec<_> = x.bans.iter().map(|b| b.who.clone()).collect();
    let timeouts: Vec<_> = x.timeouts.iter().map(|t| t.who.clone()).collect();
    let restrictions: Vec<_> = x.restrictions.iter().map(|x| x.who.clone()).collect();
    if [&bans, &timeouts, &restrictions].iter().any(|l| !unique(l)) {
        return err("moderation_principal_duplicate");
    }
    // No Commit of any kind can bring a banned person in: a state that holds them is not a state (ADR-0371).
    if bans.iter().any(|p| s.member(p).is_some()) {
        return err("banned_member");
    }
    // Someone in charge must be able to act, or nobody could ever lift the timeouts.
    if s.governance.principals.iter().all(|p| timeouts.contains(p)) {
        return err("governance_all_timed_out");
    }
    Ok(())
}

/// The id of the intent with which `device` ends something whose time has come. It names itself, so that such an intent
/// that did not count is never made again as if a person had asked: by then somebody may have set it anew.
pub(super) fn end_id(
    parent_hash: &[u8],
    operation: u64,
    who: &Principal,
    device: &[u8],
) -> Vec<u8> {
    crate::crypto::sha256(&[
        b"om-core/moderation-end/v1",
        parent_hash,
        &operation.to_be_bytes(),
        &who.id,
        device,
    ])[..16]
        .to_vec()
}

pub(super) fn is_end(i: &super::Intent, device: &[u8]) -> bool {
    matches!(
        i.operation,
        op::MEMBER_UNBAN | op::RESTRICTION_UNTIMEOUT | op::RESTRICTION_LIFT
    ) && target(&i.args)
        .is_ok_and(|w| end_id(&i.previous_state_hash, i.operation, &w, device) == i.intent_id)
}

pub(super) fn is_operation(o: u64) -> bool {
    (op::MEMBER_BAN..=op::SLOW_MODE_SET).contains(&o)
}

/// Whether the operation takes something from a person (always a reduction) or gives it back (never one).
pub(super) fn is_reduction(o: u64) -> bool {
    matches!(
        o,
        op::MEMBER_BAN | op::RESTRICTION_TIMEOUT | op::RESTRICTION_SET
    )
}

/// The person a moderation intent names.
pub(super) fn target(args: &Value) -> R<Principal> {
    Principal::parse(req(args, 0)?)
}

/// Whether `actor` may use a moderation power on `who` at all: never on themself, and on someone in charge only if in
/// charge too (ADR-0122 rule 9). Lifting follows the same rule, so nobody lifts their own.
pub(super) fn may_act_on(parent: &GroupState, actor: &Principal, who: &Principal) -> R<()> {
    if who == actor {
        return err("target_is_self");
    }
    in_charge_ok(parent, actor, who)
}

/// ADR-0122 rule 9: taking something from a person in charge needs governance authority.
pub(super) fn in_charge_ok(parent: &GroupState, actor: &Principal, who: &Principal) -> R<()> {
    if parent.is_governance(who) {
        if !parent.is_governance(actor) {
            return err("target_in_charge");
        }
        if parent.governance.approval_threshold > 1 {
            return err("quorum_not_supported");
        }
    }
    Ok(())
}

/// Apply operation 17 to 23 to `next`, a copy of `parent`. Doing again what already holds changes nothing.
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
    let mut x = parent.moderation();
    if operation == op::SLOW_MODE_SET {
        let s = u(req(args, 0)?)?;
        if s > MAX_SLOW_MODE_S {
            return err("slow_mode_invalid");
        }
        x.slow_mode = (s > 0).then_some(s);
        next.set_moderation(&x);
        return Ok(());
    }
    let who = target(args)?;
    if who.kind != PRINCIPAL_ACCOUNT {
        return err("principal_kind_unsupported");
    }
    may_act_on(parent, actor, &who)?;
    let member = parent.member(&who).is_some();
    match operation {
        op::MEMBER_BAN => {
            if member {
                // Taking a member out is its own right: a ban alone does not give it.
                if !authorized_by_capability(
                    parent,
                    actor,
                    op::NAMES[op::MEMBER_REMOVE as usize - 1],
                ) {
                    return err("not_authorized");
                }
                drop_member(next, &who)?;
            }
            x.bans.retain(|b| b.who != who);
            x.bans.push(Ban {
                who,
                until: opt(args, 1, u)?,
            });
        }
        op::MEMBER_UNBAN => x.bans.retain(|b| b.who != who),
        op::RESTRICTION_TIMEOUT => {
            if !member {
                return err("target_not_member");
            }
            x.timeouts.retain(|t| t.who != who);
            x.timeouts.push(Timeout {
                who,
                until: u(req(args, 1)?)?,
            });
        }
        op::RESTRICTION_UNTIMEOUT => x.timeouts.retain(|t| t.who != who),
        op::RESTRICTION_SET => {
            if !member {
                return err("target_not_member");
            }
            // It adds: taking something back is `restriction.lift`, so that this is always a reduction.
            let mut l = limits(req(args, 1)?)?;
            l.extend(x.restriction(&who).iter().flat_map(|x| &x.limits).copied());
            x.restrictions.retain(|x| x.who != who);
            x.restrictions.push(Restriction {
                who,
                limits: l,
                until: opt(args, 2, u)?,
            });
        }
        op::RESTRICTION_LIFT => {
            let l = limits(req(args, 1)?)?;
            if let Some(r) = x.restrictions.iter_mut().find(|x| x.who == who) {
                r.limits.retain(|k| !l.contains(k));
            }
            x.restrictions.retain(|x| !x.limits.is_empty());
        }
        _ => return err("unsupported_operation"),
    }
    if [x.bans.len(), x.timeouts.len(), x.restrictions.len()]
        .iter()
        .any(|n| *n > MAX_ENTRIES)
    {
        return Err(GroupError("moderation_list_full"));
    }
    next.set_moderation(&x);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_end_this_device_made_by_itself_is_told_from_one_a_person_asked_for() {
        let who = Principal::account(vec![3; 32]);
        let mut i = super::super::Intent {
            conversation_id: vec![9; 32],
            previous_state_hash: vec![1; 32],
            previous_state_version: 4,
            intent_id: end_id(&[1; 32], op::RESTRICTION_UNTIMEOUT, &who, &[7; 16]),
            operation: op::RESTRICTION_UNTIMEOUT,
            reducing: false,
            args: map(vec![(0, who.value())]),
            authorization_kind: 1,
            acs_head_hash: None,
            has_space_intent: false,
            join_ref: None,
        };
        assert!(is_end(&i, &[7; 16]));
        assert!(!is_end(&i, &[8; 16]), "another device's");
        i.intent_id = vec![5; 16];
        assert!(!is_end(&i, &[7; 16]), "a person's");
    }
}
