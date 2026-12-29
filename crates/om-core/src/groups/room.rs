// SPDX-License-Identifier: MPL-2.0
//! Room protection profiles and what a change of them means (ADR-0189 section 3).
//!
//! The profile names are the existing ones (Recommended, Hardened, Maximum Privacy); `Custom` is never a stored value,
//! it is what [`custom`] reports when a Room's fields differ from the bundle of its profile. A profile sets Room fields
//! at creation only; nothing here runs on an update, a theme or a new default, so an existing Room never changes by
//! itself. A change that makes a Room less strict is classified by [`diff`], which is what the flow uses to demand an
//! explicit confirmation and to announce the change to every member. The cryptographic floor is not touched by any
//! profile (SECURITY_PRIVACY_PROFILES section 1).

use super::moderation::{Limit, Moderation};
use super::{GroupError, GroupState, Principal, R, RoleDef, err};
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
    /// The group's photo (ADR-0436): a small picture as for a profile photo (`media_type` and hex `data`), or neither
    /// to remove it. It becomes [`Setting::AvatarRef`].
    Photo {
        #[serde(default)]
        media_type: Option<String>,
        #[serde(default)]
        data: Option<String>,
    },
    /// What a chosen photo becomes while its Commit waits: the reference the group's state will name. Core's own; a
    /// client that sends it is refused.
    AvatarRef(Option<String>),
    /// Deliver the group through a Beacon's queue (ADR-0332, ADR-0420), or directly again (no `url`). `queue` is the
    /// queue's name and `cap` its registration capability (hex), made when the queue was; the capability is kept on
    /// this device and never in the group state.
    Delivery {
        url: Option<String>,
        queue: Option<String>,
        cap: Option<String>,
    },
    /// Move every field to the bundle of this profile (one Commit per field that differs).
    Protection(u64),
    JoinRule(u64),
    NewDevicePolicy(u64),
    HistoryPolicy(u64),
    MembersMayInvite(bool),
    /// Whether everyone can send messages (`false`: only admins). Not a protection field: no profile sets it.
    MembersMaySend(bool),
    /// One thing every member may or may not do, beside sending and adding people (ADR-0369).
    MembersMay {
        right: MemberRight,
        allowed: bool,
    },
    /// Make the member `account` (hex) an admin with exactly these rights and this title, or change both (ADR-0369): a
    /// role of their own holding what a member needs to speak plus the chosen rights, assigned beside `Member`. An
    /// empty title is no title.
    AdminRights {
        account: String,
        rights: Vec<AdminRight>,
        title: String,
    },
    /// Take the member `account` (hex) out of charge of the group (ADR-0369); they keep their role. The last person in
    /// charge cannot be taken out.
    RemoveOwner {
        account: String,
    },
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
    /// Block `account` (hex) from the group, or let them be invited again (ADR-0371). Blocking a member also takes them
    /// out. `until` (seconds) is when an admin's device lifts it; without it somebody does.
    Ban {
        account: String,
        banned: bool,
        #[serde(default)]
        until: Option<u64>,
    },
    /// Make the member `account` (hex) a moderator of the topic `topic` (hex), or no longer one (ADR-0434).
    TopicModerator {
        topic: String,
        account: String,
        on: bool,
    },
    /// Seconds between two messages of one member (1 to 86400); `None` turns it off (ADR-0371). Each member's own app
    /// keeps it; nobody else can.
    SlowMode(Option<u64>),
    /// What the member `account` (hex) may not do: exactly `limits`, none to lift them all (ADR-0371). `until` as for
    /// [`Setting::Ban`].
    Limits {
        account: String,
        limits: Vec<Limit>,
        #[serde(default)]
        until: Option<u64>,
    },
    /// Pause the member `account` (hex) until about `until` (seconds), or lift the pause with `None` (ADR-0371).
    Timeout {
        account: String,
        until: Option<u64>,
    },
    /// The group's name and description (`control.profile.set`); an empty description removes it.
    Profile {
        name: String,
        description: String,
    },
    /// Seconds; `None` turns it off.
    DisappearingTimer(Option<u64>),
    /// A link of the member `issuer` (hex) by which people ask to join (ADR-0373). Made by
    /// [`GroupIntent::LinkCreate`](super::flow::GroupIntent) only, which also makes its key.
    LinkIssue {
        join_ref: String,
        issuer: String,
        expires: u64,
        max_uses: Option<u64>,
    },
    /// The end of a link.
    LinkRevoke {
        join_ref: String,
    },
}

/// What a member may do, one tick each. Sending is [`Setting::MembersMaySend`], adding people
/// [`Setting::MembersMayInvite`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemberRight {
    /// Photos, voice and files.
    Upload,
    React,
    Pin,
    /// The group's name and description.
    ChangeInfo,
}

impl MemberRight {
    pub const ALL: [MemberRight; 4] = [Self::Upload, Self::React, Self::Pin, Self::ChangeInfo];

    pub fn capability(self) -> &'static str {
        match self {
            Self::Upload => "room.upload",
            Self::React => "room.react",
            Self::Pin => "room.pin",
            Self::ChangeInfo => "room.manage_profile",
        }
    }

    fn field(self) -> &'static str {
        match self {
            Self::Upload => "members_may_upload",
            Self::React => "members_may_react",
            Self::Pin => "members_may_pin",
            Self::ChangeInfo => "members_may_change_info",
        }
    }
}

/// Whether the `Member` role lets everyone do this.
pub fn members_may(g: &GroupState, right: MemberRight) -> bool {
    member_role(g).is_some_and(|r| r.grants.iter().any(|c| c == right.capability()))
}

/// The rights a person can choose when making someone an admin.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdminRight {
    ChangeInfo,
    DeleteMessages,
    /// With it come blocking, pausing, limits and slow mode ([`with_remove_people`]).
    RemovePeople,
    /// Invite, and complete the joining of an invited person.
    AddPeople,
    Pin,
    DisappearingMessages,
    Topics,
    /// Make other admins, with no more than this person holds.
    AddAdmins,
}

impl AdminRight {
    pub const ALL: [AdminRight; 8] = [
        Self::ChangeInfo,
        Self::DeleteMessages,
        Self::RemovePeople,
        Self::AddPeople,
        Self::Pin,
        Self::DisappearingMessages,
        Self::Topics,
        Self::AddAdmins,
    ];

    pub fn capabilities(self) -> &'static [&'static str] {
        match self {
            Self::ChangeInfo => &["room.manage_profile"],
            Self::DeleteMessages => &["room.redact_others"],
            Self::RemovePeople => &["room.remove_member"],
            Self::AddPeople => &["room.invite", "room.manage_admission"],
            Self::Pin => &["room.pin"],
            Self::DisappearingMessages => &["room.set_disappearing_timer"],
            Self::Topics => &["room.create_topic", "room.manage_topics"],
            Self::AddAdmins => &["room.manage_roles"],
        }
    }
}

/// What the right to remove people brings beside removing (ADR-0371): blocking, pausing, limits and slow mode, where the
/// group's `Admin` role has them. A group from before them has nobody who could give them.
pub fn with_remove_people(g: &GroupState) -> Vec<String> {
    let whole = admin_role(g).map(|r| &r.grants[..]).unwrap_or_default();
    super::moderation::ADMIN_CAPS
        .iter()
        .filter(|c| whole.iter().any(|w| w == *c))
        .map(|c| c.to_string())
        .collect()
}

/// Starting a group call (ADR-0293). Joining one needs membership only.
pub const CAP_START_CALL: &str = "room.start_call";

/// Whether the group's roles say who may start a call: every group made since ADR-0382. In an older one no role names
/// it, and nobody there could give it.
pub fn names_calls(g: &GroupState) -> bool {
    (g.role_definitions.iter()).any(|r| r.grants.iter().any(|c| c == CAP_START_CALL))
}

/// Whether `p` may start a call at this state (ADR-0382). Where no role names it, whoever can send messages may: it is
/// the same rule the member settings follow (ADR-0366), so admins-only sending, a limit and a pause all stop it.
pub fn may_start_call(g: &GroupState, p: &Principal) -> bool {
    let held = g.capabilities_of(p);
    held.contains(CAP_START_CALL) || (!names_calls(g) && held.contains("room.post"))
}

/// What an admin's own role holds beside the chosen rights, so that an admin can speak when members cannot.
pub const ADMIN_BASE_CAPS: [&str; 4] = ["room.post", "room.react", "room.reply", "room.upload"];

/// The name of an admin's own role when they have no title. `Admin` and `Member` name the two roles of every group.
pub const NO_TITLE: &str = "admin";

/// The role of their own that `account` (hex) holds, if any: neither `Admin` nor `Member`.
pub fn own_role<'a>(g: &'a GroupState, account: &str) -> Option<&'a RoleDef> {
    let m = g
        .membership
        .iter()
        .find(|m| crate::crypto::hex(&m.principal.id) == account)?;
    g.role_definitions.iter().find(|r| {
        m.role_ids.contains(&r.id) && r.display_name != "Admin" && r.display_name != "Member"
    })
}

/// The title `account` was given, if any.
pub fn title(g: &GroupState, account: &str) -> Option<String> {
    own_role(g, account)
        .filter(|r| r.display_name != NO_TITLE)
        .map(|r| r.display_name.clone())
}

/// What `account` can do as an admin: the rights their `Admin` role or own role grants. What every member may do is
/// not counted here.
pub fn admin_rights(g: &GroupState, account: &str) -> Vec<AdminRight> {
    let Some(m) = g
        .membership
        .iter()
        .find(|m| crate::crypto::hex(&m.principal.id) == account)
    else {
        return vec![];
    };
    let held: Vec<&String> = g
        .role_definitions
        .iter()
        .filter(|r| r.display_name != "Member" && m.role_ids.contains(&r.id))
        .flat_map(|r| &r.grants)
        .collect();
    AdminRight::ALL
        .into_iter()
        .filter(|r| {
            r.capabilities()
                .iter()
                .all(|c| held.iter().any(|h| *h == c))
        })
        .collect()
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

/// The accounts (hex) holding the `Admin` role or a role of their own.
pub fn admins(g: &GroupState) -> Vec<String> {
    let admin: Vec<_> = g
        .role_definitions
        .iter()
        .filter(|r| r.display_name != "Member")
        .map(|r| &r.id)
        .collect();
    g.membership
        .iter()
        .filter(|m| m.role_ids.iter().any(|r| admin.contains(&r)))
        .map(|m| crate::crypto::hex(&m.principal.id))
        .collect()
}

/// Whether `account` holds the `Admin` role itself, with everything it grants.
pub fn has_admin_role(g: &GroupState, account: &str) -> bool {
    admin_role(g).is_some_and(|a| {
        g.membership
            .iter()
            .any(|m| crate::crypto::hex(&m.principal.id) == account && m.role_ids.contains(&a.id))
    })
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
pub const SENDING_CAPS: [&str; 4] = ["room.post", "room.reply", "room.upload", CAP_START_CALL];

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
    /// `person_...` (ADR-0371): `to` is the account.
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
        "members_may_upload" => "Who can send photos and files",
        "members_may_react" => "Who can react",
        "members_may_pin" => "Who can pin",
        "members_may_change_info" => "Who can change the name",
        "admin_rights" => "What an admin can do",
        "member_added" => "Added to the group",
        "member_removed" => "No longer in the group",
        "name" => "Group name",
        "description" => "Description",
        "admin_added" => "New admin",
        "admin_removed" => "No longer an admin",
        "in_charge_added" => "Now in charge",
        "change_not_kept" => "A change that was not kept",
        "person_blocked" => "Blocked from the group",
        "person_unblocked" => "No longer blocked",
        "person_paused" => "Paused",
        "person_unpaused" => "No longer paused",
        "person_limits" => "What a member may not do",
        "slow_mode" => "Slow mode",
        "delivery" => "How messages are delivered",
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
    // A queue lets its Beacon see how many devices are in the group and when they read (ADR-0332 rule 9).
    let (qb, qa) = (before.queue_home(), after.queue_home());
    if qb != qa {
        let w = |x: &Option<super::queue::QueueHome>| {
            x.as_ref().map_or("direct".to_string(), |h| h.url.clone())
        };
        ch("delivery", w(&qb), w(&qa), qa.is_some());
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
    for right in MemberRight::ALL {
        let (b, a) = (members_may(before, right), members_may(after, right));
        // Uploading follows sending: the line about sending says it.
        if b != a && !(right == MemberRight::Upload && sb != sa) {
            let w = |x: bool| if x { "everyone" } else { "admins_only" };
            ch(right.field(), w(b).into(), w(a).into(), false);
        }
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
    if pb.avatar_ref != pa.avatar_ref {
        ch("photo", String::new(), String::new(), false);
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
    // An admin who stayed one but can do something else now, or has another title; `to` is the account.
    for x in was.iter().filter(|x| is.contains(x) && stayed(x)) {
        if admin_rights(before, x) != admin_rights(after, x) || title(before, x) != title(after, x)
        {
            ch("admin_rights", String::new(), x.clone(), false);
        }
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
    moderation_diff(&before.moderation(), &after.moderation(), &mut ch);
    // Links (ADR-0373): the change names the link. Only `join_rule` says whether joining became easier.
    let links = |g: &GroupState| -> std::collections::BTreeSet<String> {
        (g.invites.iter())
            .map(|i| crate::crypto::hex(&i.join_ref))
            .collect()
    };
    let (was, is) = (links(before), links(after));
    for x in is.difference(&was) {
        ch("link_added", String::new(), x.clone(), false);
    }
    for x in was.difference(&is) {
        ch("link_ended", x.clone(), String::new(), false);
    }
    out
}

/// What changed about people an admin acted on (ADR-0371): `to` is the account. None of it changes who can join or read
/// by itself, so none of it is "loosened".
fn moderation_diff(
    b: &Moderation,
    a: &Moderation,
    ch: &mut impl FnMut(&str, String, String, bool),
) {
    if b.slow_mode != a.slow_mode {
        let w = |x: Option<u64>| x.map_or("off".to_string(), |n| n.to_string());
        ch("slow_mode", w(b.slow_mode), w(a.slow_mode), false);
    }
    let mut person = |field: &str, p: &Principal| {
        ch(field, String::new(), crate::crypto::hex(&p.id), false);
    };
    for x in a.bans.iter().filter(|x| !b.banned(&x.who)) {
        person("person_blocked", &x.who);
    }
    for x in b.bans.iter().filter(|x| !a.banned(&x.who)) {
        person("person_unblocked", &x.who);
    }
    for x in a.timeouts.iter().filter(|x| b.timeout(&x.who) != Some(*x)) {
        person("person_paused", &x.who);
    }
    for x in (b.timeouts.iter()).filter(|x| a.timeout(&x.who).is_none()) {
        person("person_unpaused", &x.who);
    }
    // Set, changed or lifted: the member list says what holds now.
    for x in (a.restrictions.iter()).filter(|x| b.restriction(&x.who) != Some(*x)) {
        person("person_limits", &x.who);
    }
    for x in (b.restrictions.iter()).filter(|x| a.restriction(&x.who).is_none()) {
        person("person_limits", &x.who);
    }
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
