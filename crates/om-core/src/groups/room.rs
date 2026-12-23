// SPDX-License-Identifier: MPL-2.0
//! Room protection profiles and what a change of them means (ADR-0189 section 3).
//!
//! The profile names are the existing ones (Recommended, Hardened, Maximum Privacy); `Custom` is never a stored value,
//! it is what [`custom`] reports when a Room's fields differ from the bundle of its profile. A profile sets Room fields
//! at creation only; nothing here runs on an update, a theme or a new default, so an existing Room never changes by
//! itself. A change that makes a Room less strict is classified by [`diff`], which is what the flow uses to demand an
//! explicit confirmation and to announce the change to every member. The cryptographic floor is not touched by any
//! profile (SECURITY_PRIVACY_PROFILES section 1).

use super::{GroupError, GroupState, R, RoleDef, err};
use serde::{Deserialize, Serialize};

pub const RECOMMENDED: u64 = 1;
pub const HARDENED: u64 = 2;
pub const MAXIMUM_PRIVACY: u64 = 3;

/// The Room fields a protection profile sets (ADR-0189 section 3, "Per Room"). Disappearing messages are off in every
/// profile (opt-in), and invite links are off until an admin turns them on, so neither is a field here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bundle {
    /// 1 `invite_only` (an admission holder's device completes the add by itself), 2 `admin_approval`.
    pub join_rule: u64,
    /// 1 `automatic`, 2 `admin_approval`.
    pub new_device_policy: u64,
    /// 1 `since_join`: new people do not see earlier messages, in every profile.
    pub history_policy: u64,
    pub security_profile: u64,
    /// Whether the `Member` role holds `room.invite` ("Anyone in the group can add people").
    pub members_may_invite: bool,
}

/// The bundle of `profile`. Values 4 to 65535 are reserved: refused, never guessed.
pub fn bundle(profile: u64) -> R<Bundle> {
    Ok(match profile {
        RECOMMENDED => Bundle {
            join_rule: 1,
            new_device_policy: 1,
            history_policy: 1,
            security_profile: RECOMMENDED,
            members_may_invite: true,
        },
        HARDENED => Bundle {
            join_rule: 2,
            new_device_policy: 1,
            history_policy: 1,
            security_profile: HARDENED,
            members_may_invite: false,
        },
        MAXIMUM_PRIVACY => Bundle {
            join_rule: 2,
            new_device_policy: 2,
            history_policy: 1,
            security_profile: MAXIMUM_PRIVACY,
            members_may_invite: false,
        },
        _ => return err("security_profile_reserved"),
    })
}

/// One Room setting a person can change (the typed intent of the Room settings screen).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Setting {
    /// Move every field to the bundle of this profile (one Commit per field that differs).
    Protection(u64),
    JoinRule(u64),
    NewDevicePolicy(u64),
    HistoryPolicy(u64),
    MembersMayInvite(bool),
    /// Whether everyone can send messages (`false`: only admins). Not a protection field: no profile sets it.
    MembersMaySend(bool),
    /// Give the member `account` (hex) the `Admin` role, or return them to `Member`.
    Admin {
        account: String,
        admin: bool,
    },
    /// Put the member `account` (hex) in charge of the group beside whoever is already: the `Admin` role, then a seat
    /// in governance with their devices first in the coordinator succession (ADR-0367). The step before the last
    /// person in charge leaves.
    Successor {
        account: String,
    },
    /// The group's name and description (`control.profile.set`); an empty description removes it.
    Profile {
        name: String,
        description: String,
    },
    /// Seconds; `None` turns it off.
    DisappearingTimer(Option<u64>),
}

/// The Room's `Member` role, by its display name (as the flow creates it).
pub fn member_role(g: &GroupState) -> Option<&RoleDef> {
    g.role_definitions
        .iter()
        .find(|r| r.display_name == "Member")
}

/// The Room's `Admin` role, by its display name (as the flow creates it).
pub fn admin_role(g: &GroupState) -> Option<&RoleDef> {
    g.role_definitions
        .iter()
        .find(|r| r.display_name == "Admin")
}

/// The accounts (hex) holding the `Admin` role.
pub fn admins(g: &GroupState) -> Vec<String> {
    let Some(admin) = admin_role(g) else {
        return vec![];
    };
    g.membership
        .iter()
        .filter(|m| m.role_ids.contains(&admin.id))
        .map(|m| crate::crypto::hex(&m.principal.id))
        .collect()
}

/// The accounts (hex) in charge of the group: its governance.
pub fn in_charge(g: &GroupState) -> Vec<String> {
    let mut v: Vec<String> = g
        .governance
        .principals
        .iter()
        .map(|p| crate::crypto::hex(&p.id))
        .collect();
    v.sort();
    v
}

/// Whether anyone in the group can add people (the `Member` role holds `room.invite`).
pub fn members_may_invite(g: &GroupState) -> bool {
    member_role(g).is_some_and(|r| r.grants.iter().any(|c| c == "room.invite"))
}

/// What the `Member` role gives up while only admins can send messages. Reacting and voting (`room.react`) stay.
pub const SENDING_CAPS: [&str; 4] = ["room.post", "room.reply", "room.upload", "room.start_call"];

/// Whether everyone can send messages (the `Member` role holds `room.post`).
pub fn members_may_send(g: &GroupState) -> bool {
    member_role(g).is_some_and(|r| r.grants.iter().any(|c| c == "room.post"))
}

/// Whether the Room's fields differ from the bundle of its own protection level (the client shows "Custom").
pub fn custom(g: &GroupState) -> bool {
    match bundle(g.policy.security_profile) {
        Ok(b) => {
            b.join_rule != g.policy.join_rule
                || b.new_device_policy != g.policy.new_device_policy
                || b.history_policy != g.policy.history_policy
                || b.members_may_invite != members_may_invite(g)
        }
        Err(_) => true,
    }
}

/// One visible difference between two states of a Room.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// A stable code: `join_rule`, `new_device_policy`, `history_policy`, `members_may_invite`, `disappearing_timer`,
    /// `security_profile`, and for people `admin_added`, `admin_removed`, `in_charge_added`, `in_charge_removed`.
    /// `change_not_kept`: a change of this person lost against one made at the same time (ADR-0367); told only here.
    pub field: String,
    pub from: String,
    pub to: String,
    /// The Room became less strict: subject to explicit confirmation and always announced (ADR-0189 section 3).
    pub loosened: bool,
}

/// The plain-language title of a field, as ADR-0189 section 3 words it (the client may translate).
pub fn label(field: &str) -> &'static str {
    match field {
        "members_may_invite" => "Who can add people",
        "members_may_send" => "Who can send messages",
        "name" => "Group name",
        "description" => "Description",
        "admin_added" => "New admin",
        "admin_removed" => "No longer an admin",
        "in_charge_added" => "Now in charge",
        "change_not_kept" => "A change that was not kept",
        "in_charge_removed" => "No longer in charge",
        "join_rule" => "Do new people need an admin's OK?",
        "history_policy" => "Earlier messages for new people",
        "disappearing_timer" => "Disappearing messages",
        "new_device_policy" => "A member's new device",
        "security_profile" => "Protection level",
        _ => "Room setting",
    }
}

fn join_rule(v: u64) -> (&'static str, u8) {
    match v {
        1 => ("invite_only", 1),
        2 => ("admin_approval", 2),
        _ => ("open", 0),
    }
}
fn new_device(v: u64) -> (&'static str, u8) {
    match v {
        2 => ("admin_approval", 1),
        _ => ("automatic", 0),
    }
}
fn history(v: u64) -> (&'static str, u8) {
    match v {
        1 => ("since_join", 2),
        2 => ("recent_window", 1),
        _ => ("full_shared_history", 0),
    }
}
fn profile(v: u64) -> (&'static str, u8) {
    match v {
        1 => ("recommended", 1),
        2 => ("hardened", 2),
        3 => ("maximum_privacy", 3),
        _ => ("reserved", 0),
    }
}

/// Every setting that differs between `before` and `after`, each marked loosened when `after` is less strict.
pub fn diff(before: &GroupState, after: &GroupState) -> Vec<Change> {
    let mut out = vec![];
    let mut ch = |field: &str, from: String, to: String, loosened: bool| {
        out.push(Change {
            field: field.into(),
            from,
            to,
            loosened,
        })
    };
    let (b, a) = (&before.policy, &after.policy);
    if b.join_rule != a.join_rule {
        let (f, t) = (join_rule(b.join_rule), join_rule(a.join_rule));
        ch("join_rule", f.0.into(), t.0.into(), t.1 < f.1);
    }
    if b.new_device_policy != a.new_device_policy {
        let (f, t) = (
            new_device(b.new_device_policy),
            new_device(a.new_device_policy),
        );
        ch("new_device_policy", f.0.into(), t.0.into(), t.1 < f.1);
    }
    if b.history_policy != a.history_policy {
        let (f, t) = (history(b.history_policy), history(a.history_policy));
        ch("history_policy", f.0.into(), t.0.into(), t.1 < f.1);
    }
    if b.security_profile != a.security_profile {
        let (f, t) = (profile(b.security_profile), profile(a.security_profile));
        ch("security_profile", f.0.into(), t.0.into(), t.1 < f.1);
    }
    let (mb, ma) = (members_may_invite(before), members_may_invite(after));
    if mb != ma {
        let w = |x: bool| if x { "anyone" } else { "admins_only" };
        ch("members_may_invite", w(mb).into(), w(ma).into(), ma && !mb);
    }
    // Who speaks is not a protection: it changes neither who can join nor who can read, so neither way is "loosened".
    let (sb, sa) = (members_may_send(before), members_may_send(after));
    if sb != sa {
        let w = |x: bool| if x { "everyone" } else { "admins_only" };
        ch("members_may_send", w(sb).into(), w(sa).into(), false);
    }
    let (pb, pa) = (&before.profile, &after.profile);
    if pb.name != pa.name {
        ch("name", pb.name.clone(), pa.name.clone(), false);
    }
    if pb.description != pa.description {
        let text = |x: &Option<String>| x.clone().unwrap_or_default();
        ch(
            "description",
            text(&pb.description),
            text(&pa.description),
            false,
        );
    }
    // Admins: one change per person who stayed a member; `to` is the account, which the client names.
    let (was, is) = (admins(before), admins(after));
    let stayed = |x: &String| {
        let of = |g: &GroupState| {
            g.membership
                .iter()
                .any(|m| crate::crypto::hex(&m.principal.id) == *x)
        };
        of(before) && of(after)
    };
    for x in is.iter().filter(|x| !was.contains(x) && stayed(x)) {
        ch("admin_added", String::new(), x.clone(), false);
    }
    for x in was.iter().filter(|x| !is.contains(x) && stayed(x)) {
        ch("admin_removed", x.clone(), String::new(), false);
    }
    let (was, is) = (in_charge(before), in_charge(after));
    for x in is.iter().filter(|x| !was.contains(x) && stayed(x)) {
        ch("in_charge_added", String::new(), x.clone(), false);
    }
    for x in was.iter().filter(|x| !is.contains(x) && stayed(x)) {
        ch("in_charge_removed", x.clone(), String::new(), false);
    }
    if b.disappearing_timer != a.disappearing_timer {
        let w = |x: Option<u64>| x.map_or("off".to_string(), |n| n.to_string());
        let loosened = match (b.disappearing_timer, a.disappearing_timer) {
            (Some(_), None) => true,
            (Some(x), Some(y)) => y > x,
            _ => false,
        };
        ch(
            "disappearing_timer",
            w(b.disappearing_timer),
            w(a.disappearing_timer),
            loosened,
        );
    }
    out
}

/// A change refused until the person explicitly confirms it (the typed refusal of an unconfirmed loosening).
pub fn needs_confirmation() -> GroupError {
    GroupError("loosening_needs_confirmation")
}

/// One announced change of a Room, kept so it is never silent even when nobody is looking (a Room notice).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub at_ms: u64,
    /// The account that made the change (hex).
    pub by_account: String,
    pub changes: Vec<Change>,
}
