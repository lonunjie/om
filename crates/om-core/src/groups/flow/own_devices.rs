// SPDX-License-Identifier: MPL-2.0
//! ADR-0380: a person's other device joins their groups by itself. A device in a group owes every other active device of
//! the same account that group. It first learns, from each member's device inside the group's own encryption, that its app
//! accepts such a change; then it invites the other device over the lane between the two, which answers by itself, and
//! adds it, or asks an admin where the group wants one to approve new devices. A device the account took out is taken out
//! of the group.

use super::*;
use crate::groups::member_invite::InviteOffer;
use crate::groups::own_device::ADMIN_APPROVAL;
use crate::groups::rejoin::device_in;

/// Stands in for the relationship on an invitation between the devices of one account: there is no contact behind it.
pub const OWN_DEVICES: &str = "own-devices";
/// The object type of [`Support`], which travels as an application message of the group.
const TYPE_SUPPORT: u64 = 74;
/// The rule of ADR-0380, as a statement names it.
const RULE_OWN_DEVICES: u64 = 1;
/// The first repeat of anything not answered, doubled each time up to [`MAX_RETRY_MS`].
const RETRY_MS: u64 = 60_000;
const MAX_RETRY_MS: u64 = 6 * 60 * 60 * 1000;
/// Several devices of one account take turns by DeviceID, so that they do not all add the same one at once.
const TURN_MS: u64 = 10 * 60 * 1000;
/// How long the coordinator leaves a revoked device to that member's own other device.
const REMOVE_AFTER_MS: u64 = 60_000;
/// Invitations put into the lane before others wait for it to empty.
const LANE_SHARE: usize = 16;
/// Groups another device of this account may have open for this one at once.
const MAX_OPEN_OWN: usize = 512;
/// Tries after which the person is told what the group waits for.
const TELL_AFTER: u32 = 2;

/// What this device keeps to bring the account's other devices into its groups.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnDevices {
    /// This device (hex).
    #[serde(default)]
    me: String,
    /// Something changed that may matter to any group.
    #[serde(default)]
    pub(super) look: bool,
    /// How many states of the account were known at the last look.
    #[serde(default)]
    chain: usize,
    #[serde(default)]
    rooms: BTreeMap<String, OwnRoom>,
}

impl OwnDevices {
    pub(crate) fn look_again(&mut self) {
        self.look = true;
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OwnRoom {
    /// The members' devices (hex) that said their app accepts ADR-0380.
    #[serde(default)]
    supports: BTreeSet<String>,
    /// How often this device asked the others, and when it asks again.
    #[serde(default)]
    ask: Ask,
    /// When this device answered another one (ms).
    #[serde(default)]
    answered: BTreeMap<String, u64>,
    /// Since when (ms) a device of this account is missing here, or a revoked one is still here.
    #[serde(default)]
    since: BTreeMap<String, u64>,
    /// When this group is looked at again.
    #[serde(default)]
    next_ms: Option<u64>,
}

/// A device's word on which rules its app accepts. The group's encryption authenticates the device that says it.
struct Support {
    group: Vec<u8>,
    rules: Vec<u64>,
    /// The sender wants to hear the same from the receiver.
    asks: bool,
}

impl Support {
    fn encode(&self) -> Vec<u8> {
        encode(&m(vec![
            (0, Value::Uint(TYPE_SUPPORT)),
            (1, Value::Uint(1)),
            (2, Value::Bytes(self.group.clone())),
            (
                3,
                Value::Array(self.rules.iter().map(|r| Value::Uint(*r)).collect()),
            ),
            (4, Value::Bool(self.asks)),
        ]))
    }

    fn decode(plain: &[u8]) -> Option<Self> {
        let v = crate::flows::registry()
            .check("GroupRuleSupport", plain, false)
            .ok()?;
        let Value::Array(rules) = v.get(3)? else {
            return None;
        };
        Some(Self {
            group: super::super::b(v.get(2)?).ok()?,
            rules: (rules.iter())
                .map(|r| super::super::u(r).ok())
                .collect::<Option<_>>()?,
            asks: matches!(v.get(4)?, Value::Bool(true)),
        })
    }
}

pub(super) fn is_support(plain: &[u8]) -> bool {
    plain.first() != Some(&b'{')
        && om_codec::cbor::decode(plain, om_codec::cbor::Limits::OM, 4096)
            .ok()
            .is_some_and(|v| matches!(v.get(0), Some(Value::Uint(TYPE_SUPPORT))))
}

/// The next thing to do for one group.
enum Work {
    /// Ask these members' devices whether their app accepts the change.
    Ask(Vec<String>),
    /// Invite a device of this account, or repeat the invitation.
    Invite(String, Option<String>),
    /// It answered: add it.
    Admit(String),
    /// It answered: ask an admin to add it.
    AskAdmin(String),
    /// Take a revoked device (account, device) out.
    Remove(Vec<u8>, String),
}

/// What keeps this person's other device out of a group, for its page.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnDeviceView {
    pub state: OwnDeviceState,
    /// The people whose app has not said that it accepts the change; only with [`OwnDeviceState::Apps`].
    pub waiting_for: Vec<OwnDeviceWait>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnDeviceWait {
    pub account: String,
    pub display: Option<String>,
    pub you: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OwnDeviceState {
    /// It is being added; nothing is known to be in the way.
    Adding,
    /// Somebody's app is too old, or has not been opened since.
    Apps,
    /// An admin has to approve it.
    Admin,
    /// The group has a service or bridge in it, and new devices cannot be added.
    Service,
    /// The other device itself has not answered.
    Device,
}

fn retry_ms(tries: u32) -> u64 {
    (RETRY_MS << tries.min(16)).min(MAX_RETRY_MS)
}

impl Ask {
    fn again(self, now_ms: u64) -> Self {
        Ask {
            tries: self.tries.saturating_add(1),
            next_ms: now_ms.saturating_add(retry_ms(self.tries)),
            since_ms: if self.tries == 0 {
                now_ms
            } else {
                self.since_ms
            },
        }
    }
}

impl AppState {
    // ---- the invitation between two devices of one account -----------------------------------------------------------

    /// The account behind the relationship an invitation names: a contact's, or this person's own.
    pub(super) fn group_invite_peer(&self, me: &[u8], rel: &str) -> R<Vec<u8>> {
        if rel == OWN_DEVICES {
            return Ok(me.to_vec());
        }
        self.group_active_peer(rel)
    }

    /// The device (hex) an item of the lane goes to, if it is for another device of this account. An item whose
    /// invitation is gone names none, and is refused like any that cannot be delivered.
    pub(crate) fn group_own_lane(&self, item: &crate::groups::carriage::LaneOut) -> Option<String> {
        if item.relationship != OWN_DEVICES {
            return None;
        }
        let id = match &item.wire {
            GroupWire::Invite { invite_id, .. } | GroupWire::Accept { invite_id, .. } => invite_id,
            _ => return Some(String::new()),
        };
        let device = (self.group_invites.get(id)).and_then(|i| i.own_device.clone());
        Some(device.unwrap_or_default())
    }

    /// Another device of this account offers a group: this device says yes by itself, unless it is in it already.
    pub(super) fn group_own_invited(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        id: &str,
        name: &str,
        profile: u64,
        offer: Option<String>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let signed = offer.ok_or(GroupError("invite_refused"))?;
        let (asked, _) = InviteOffer::read(&un(&signed)?)?;
        let there = (self.groups.keys()).any(|c| un(c).is_ok_and(|c| asked.names(&c)));
        let open = (self.group_invites.values())
            .filter(|i| {
                i.dir == InviteDir::Incoming
                    && i.own_device.is_some()
                    && i.state == InviteState::Accepted
            })
            .count();
        if there
            || open >= MAX_OPEN_OWN
            || self.group_invites.contains_key(id)
            || super::super::migration::registry_pins(profile).is_none()
        {
            rep.events.push(GroupEvent::Dropped("invite_refused"));
            return Ok(());
        }
        let from = crate::groups::carriage::envelope_signer(&un(&signed)?)
            .ok_or(GroupError("malformed"))?;
        self.group_invites.insert(
            id.to_string(),
            GroupInviteRec {
                offer: Some(signed),
                own_device: Some(h(&from)),
                ..own_record(ctx, id, name, InviteDir::Incoming, profile)
            },
        );
        self.group_accept(ctx, id, vec![], rep)
    }

    /// The invitation needs a new answer: its KeyPackage is used up or too old, or an attempt with it failed.
    pub(super) fn group_own_again(&mut self, id: &str, next_ms: u64) {
        if let Some(i) = self.group_invites.get_mut(id) {
            i.state = InviteState::Offered;
            i.releases.clear();
            i.consent = None;
            i.intent_id = None;
            i.ask = Some(Ask {
                next_ms,
                ..i.ask.unwrap_or_default()
            });
            self.group_own.look = true;
        }
    }

    // ---- what the members' apps accept -------------------------------------------------------------------------------

    /// Everyone but this device whose app has not said that it accepts ADR-0380. A device the account took out does not
    /// count: it is on its way out, and nobody waits for it.
    fn group_own_unheard(&self, conv: &[u8], me: &str) -> Vec<String> {
        let key = h(conv);
        let supports = self.group_own.rooms.get(&key).map(|r| &r.supports);
        let gone = self.group_revoked_leaves(conv);
        (self.group_dir(conv).into_keys())
            .filter(|d| {
                d != me && !gone.contains_key(d) && !supports.is_some_and(|s| s.contains(d))
            })
            .collect()
    }

    /// The revoked or quarantined devices still in the group, with their account (hex).
    fn group_revoked_leaves(&self, conv: &[u8]) -> BTreeMap<String, String> {
        let heads = self.group_heads(&h(conv));
        (self.group_dir(conv).into_iter())
            .filter(|(d, r)| {
                let Ok(d) = un(d) else { return false };
                (heads.iter())
                    .find(|(a, _)| h(&a.account_id) == r.account)
                    .is_some_and(|(a, _)| {
                        device_in(&a.revoked, &d) || device_in(&a.quarantined, &d)
                    })
            })
            .map(|(d, r)| (d, r.account))
            .collect()
    }

    /// Say which rules this app accepts to `to`, and with `asks` ask them for the same.
    fn group_support_out(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        to: &[String],
        asks: bool,
        rep: &mut GroupReply,
    ) -> R<()> {
        let dir = self.group_dir(conv);
        let plain = Support {
            group: conv.to_vec(),
            rules: vec![RULE_OWN_DEVICES],
            asks,
        }
        .encode();
        let gid = self.group_mls_id(conv)?;
        let ct = mls(ctx.engine.encrypt_application(env!(ctx), &gid, &plain))?;
        self.group_crypto_save(&*ctx.engine);
        let wire = std::sync::Arc::new(GroupWire::App {
            conversation_id: h(conv),
            ciphertext: h(&ct),
        });
        for d in to {
            let r = dir.get(d).ok_or(GroupError("not_a_member"))?;
            rep.out.push(Outbound {
                to: Target::Device {
                    account: un(&r.account)?,
                    device: un(d)?,
                },
                wire: wire.clone(),
            });
        }
        Ok(())
    }

    /// A member's device says which rules its app accepts, and may want to hear it from this one. Only a device the
    /// account's state proves is believed or answered: silence keeps the group as it is.
    pub(super) fn group_support_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        sender: &[u8],
        plain: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let key = h(conv);
        let from = h(sender);
        let Some(s) = Support::decode(plain).filter(|s| s.group == conv && !old_app(ctx)) else {
            rep.events.push(GroupEvent::Dropped("unsupported_event"));
            return Ok(());
        };
        let rec = (self.group_dir(conv).remove(&from)).ok_or(GroupError("not_a_member"))?;
        if !self.group_device_authorized(&key, &un(&rec.account)?, sender, &un(&rec.pk)?) {
            rep.events
                .push(GroupEvent::Dropped("sender_not_authorized"));
            return Ok(());
        }
        let room = self.group_own.rooms.entry(key).or_default();
        if s.rules.contains(&RULE_OWN_DEVICES) && room.supports.insert(from.clone()) {
            self.group_own.look = true;
        }
        let now = ctx.now_ms;
        let recent = (room.answered.get(&from)).is_some_and(|t| t.saturating_add(RETRY_MS) > now);
        if s.asks && !recent {
            room.answered.insert(from.clone(), now);
            self.group_support_out(ctx, conv, &[from], false, rep)?;
        }
        Ok(())
    }

    /// The group changed: look again at what it needs, and ask new members' devices at once.
    pub(super) fn group_own_changed(&mut self, conv: &[u8], joined: bool) {
        self.group_own.look = true;
        if joined && let Some(r) = self.group_own.rooms.get_mut(&h(conv)) {
            r.ask = Ask::default();
        }
    }

    // ---- when ---------------------------------------------------------------------------------------------------------

    pub(in crate::groups) fn group_own_due(&self, now_ms: u64) -> bool {
        !self.groups.is_empty()
            && (self.group_own.look
                || self.group_own.chain != self.acs_chain.len()
                || (self.group_own.rooms.values()).any(|r| r.next_ms.is_some_and(|t| t <= now_ms)))
    }

    /// Bring the account's other devices into the groups of this one, one step per group. A group where a step fails is
    /// left as it was and tried later.
    pub(in crate::groups) fn group_own_step(
        &mut self,
        ctx: &mut GroupCtx<'_>,
    ) -> R<Vec<GroupReply>> {
        let mut all = vec![];
        if old_app(ctx) {
            return Ok(all);
        }
        let every = self.group_own.look || self.group_own.chain != self.acs_chain.len();
        self.group_own.look = false;
        self.group_own.chain = self.acs_chain.len();
        self.group_own.me = h(ctx.engine.device_id());
        let groups = &self.groups;
        self.group_own.rooms.retain(|c, _| groups.contains_key(c));
        let due: Vec<String> = (self.groups.keys())
            .filter(|c| {
                every
                    || (self.group_own.rooms.get(*c))
                        .and_then(|r| r.next_ms)
                        .is_some_and(|t| t <= ctx.now_ms)
            })
            .cloned()
            .collect();
        for key in due {
            let conv = un(&key)?;
            self.group_own_tidy(&conv, ctx.now_ms);
            let (work, next) = self.group_own_plan(&conv, &ctx.my_account, ctx.now_ms)?;
            let room = self.group_own.rooms.entry(key.clone()).or_default();
            room.next_ms = next;
            let Some(work) = work else { continue };
            let mut trial = self.clone();
            let snapshot = zeroize::Zeroizing::new(ctx.engine.snapshot());
            let mut rep = GroupReply::default();
            let invite = match &work {
                Work::Admit(id) => Some(id.clone()),
                _ => None,
            };
            let done = (trial.group_own_do(ctx, &conv, work, &mut rep))
                .and_then(|()| trial.carry_outbox_add(&rep, ctx.now_ms / 1000));
            match done {
                Ok(()) => {
                    *self = trial;
                    all.push(rep);
                }
                Err(e) => {
                    mls(ctx.engine.restore_snapshot(&snapshot))?;
                    let later = ctx.now_ms.saturating_add(RETRY_MS);
                    self.group_own.rooms.entry(key).or_default().next_ms = Some(later);
                    if let Some(id) = invite.filter(|_| !member_invite::passes(e.0)) {
                        let relayed = self.group_invites[&id].invited_by.is_some();
                        if relayed {
                            self.group_member_invite_forget(&id, true);
                        } else {
                            self.group_own_again(&id, later);
                        }
                    }
                }
            }
        }
        Ok(all)
    }

    /// Forget what the group's present devices made pointless.
    fn group_own_tidy(&mut self, conv: &[u8], now_ms: u64) {
        let key = h(conv);
        let dir = self.group_dir(conv);
        let gone = self.group_revoked_leaves(conv);
        let mine = self.group_own_active();
        let missing: BTreeSet<String> = (mine.iter())
            .filter(|d| !dir.contains_key(*d))
            .cloned()
            .collect();
        let room = self.group_own.rooms.entry(key.clone()).or_default();
        room.supports.retain(|d| dir.contains_key(d));
        room.answered.retain(|d, _| dir.contains_key(d));
        room.since
            .retain(|d, _| gone.contains_key(d) || missing.contains(d));
        for d in gone.keys().chain(&missing) {
            room.since.entry(d.clone()).or_insert(now_ms);
        }
        let ended: Vec<(String, bool)> = (self.group_invites.values())
            .filter(|i| i.dir == InviteDir::Outgoing && i.conversation_id == key)
            .filter(|i| i.state != InviteState::Admitting)
            .filter_map(|i| {
                let d = i.own_device.as_ref()?;
                let relayed = i.invited_by.is_some();
                let there = dir.contains_key(d) && i.state != InviteState::Done;
                let ended = if relayed {
                    there
                } else {
                    there || !(mine.contains(d))
                };
                ended.then(|| (i.id.clone(), dir.contains_key(d)))
            })
            .collect();
        for (id, _) in ended {
            self.group_member_invite_forget(&id, true);
        }
    }

    /// The other devices this account's newest state lists as active (hex).
    fn group_own_active(&self) -> BTreeSet<String> {
        let Ok(tip) = self.carry_own_tip() else {
            return BTreeSet::new();
        };
        (tip.control.union(&tip.messaging))
            .filter(|d| tip.device_active(d))
            .map(|d| h(d))
            .filter(|d| *d != self.group_own.me)
            .collect()
    }

    /// Whether an admin has to approve this account's new devices and this person cannot do it alone.
    fn group_own_asks(&self, g: &GroupState, me: &Principal) -> bool {
        g.policy.new_device_policy == ADMIN_APPROVAL
            && crate::groups::rejoin::check_inviter(g, me).is_err()
    }

    /// What to do for one group now, and when to look at it again if nothing happens before.
    fn group_own_plan(
        &self,
        conv: &[u8],
        account: &[u8],
        now: u64,
    ) -> R<(Option<Work>, Option<u64>)> {
        let nothing = Ok((None, None));
        let key = h(conv);
        let me = &self.group_own.me;
        let who = Principal::account(account.to_vec());
        let g = self.group_state(conv)?;
        let dir = self.group_dir(conv);
        let mine = |d: &String| dir.get(d).is_some_and(|r| r.account == h(account));
        let tip = self.carry_own_tip()?;
        let active = un(me)
            .ok()
            .and_then(|d| <[u8; 16]>::try_from(d).ok())
            .is_some_and(|d| tip.device_active(&d));
        if !active
            || !mine(me)
            || g.member(&who).is_none()
            || self.group_leaving.contains(&key)
            || self.retirement.is_some()
            || !self.acs_forks.is_empty()
        {
            return nothing;
        }
        let later = Ok((None, Some(now.saturating_add(RETRY_MS))));
        let busy = (self.group_journal.values())
            .any(|e| e.conversation_id == key && !e.state.is_terminal());
        if busy || self.group_behind(conv) {
            return later;
        }
        let room = self.group_own.rooms.get(&key).cloned().unwrap_or_default();
        let unheard = self.group_own_unheard(conv, me);
        let gone = self.group_revoked_leaves(conv);
        if !gone.is_empty() {
            let first = (g.coordinator_succession.first()).is_some_and(|d| h(d) == *me);
            let mut next: Option<u64> = None;
            for (d, a) in &gone {
                let own = *a == h(account);
                if !(first || own && unheard.is_empty()) || !own && self.group_returns(&key, a) {
                    continue;
                }
                let at = (room.since.get(d).copied().unwrap_or(now)).saturating_add(if own {
                    0
                } else {
                    REMOVE_AFTER_MS
                });
                if at <= now {
                    return Ok((Some(Work::Remove(un(a)?, d.clone())), None));
                }
                next = Some(next.map_or(at, |n| n.min(at)));
            }
            // Nothing else is said in a group with a revoked device in it.
            return Ok((None, next));
        }
        let others = self.group_own_active();
        let relayed: Vec<&GroupInviteRec> = (self.group_invites.values())
            .filter(|i| {
                i.own_device.is_some()
                    && i.invited_by.is_some()
                    && i.dir == InviteDir::Outgoing
                    && i.conversation_id == key
                    && i.state == InviteState::Accepted
            })
            .collect();
        if has_automated(&g)
            || crate::control::safety_frozen(&tip)
            || (others.is_empty() && relayed.is_empty())
        {
            return nothing;
        }
        if !unheard.is_empty() {
            return Ok(if room.ask.next_ms <= now {
                let next = now.saturating_add(retry_ms(room.ask.tries));
                (Some(Work::Ask(unheard)), Some(next))
            } else {
                (None, Some(room.ask.next_ms))
            });
        }
        if let Some(i) = relayed.iter().find(|i| !self.group_needs_yes(i, &g)) {
            return Ok((Some(Work::Admit(i.id.clone())), None));
        }
        let turn = (dir.iter())
            .filter(|(d, r)| r.account == h(account) && *d < me)
            .count() as u64;
        let mut next: Option<u64> = None;
        for d in others.iter().filter(|d| !dir.contains_key(*d)) {
            let at = (room.since.get(d).copied().unwrap_or(now)).saturating_add(turn * TURN_MS);
            let inv = (self.group_invites.values())
                .filter(|i| {
                    i.dir == InviteDir::Outgoing
                        && i.conversation_id == key
                        && i.own_device.as_ref() == Some(d)
                        && i.invited_by.is_none()
                })
                .max_by_key(|i| i.created_ms);
            let again = |i: &GroupInviteRec| Work::Invite(d.clone(), Some(i.id.clone()));
            let ask_at = |i: &GroupInviteRec| i.ask.map_or(0, |a| a.next_ms);
            let (work, at) = match inv {
                None => (Work::Invite(d.clone(), None), at),
                Some(i) => match i.state {
                    InviteState::Admitting => continue,
                    InviteState::Accepted if self.group_own_asks(&g, &who) => {
                        if i.ask.is_some() && i.consent.is_some() {
                            continue; // the member-invitation steps ask the admins
                        }
                        if i.consent.is_none() {
                            (again(i), ask_at(i))
                        } else {
                            (Work::AskAdmin(i.id.clone()), now)
                        }
                    }
                    InviteState::Accepted => (Work::Admit(i.id.clone()), now),
                    // Done, and not in the group: the branch it was added on did not count.
                    InviteState::Done => (again(i), now),
                    _ => (again(i), ask_at(i)),
                },
            };
            if at > now {
                next = Some(next.map_or(at, |n| n.min(at)));
                continue;
            }
            if matches!(work, Work::Invite(..)) && self.group_carriage.lane_out.len() >= LANE_SHARE
            {
                return later;
            }
            return Ok((Some(work), Some(now)));
        }
        Ok((None, next))
    }

    /// Whether an account may be on its way back after a recovery (ADR-0207): then its old devices go with that review.
    fn group_returns(&self, room: &str, account: &str) -> bool {
        (self.group_carriage.rejoin.reviews.iter()).any(|r| r.is_of(room, account))
            || (self.relationships.values())
                .filter(|r| r.peer_account_id == account)
                .any(|r| {
                    let state = unhex(&r.peer_acs_body)
                        .ok()
                        .and_then(|b| crate::crypto::binding::Acs::from_body(&b).ok());
                    (r.peer_links.last())
                        .is_some_and(|l| state.is_some_and(|a| l.child_hash == h(&a.hash())))
                })
    }

    fn group_own_do(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        work: Work,
        rep: &mut GroupReply,
    ) -> R<()> {
        let key = h(conv);
        match work {
            Work::Ask(to) => {
                let room = self.group_own.rooms.entry(key).or_default();
                room.ask = room.ask.again(ctx.now_ms);
                self.group_support_out(ctx, conv, &to, true, rep)
            }
            Work::Invite(device, id) => self.group_own_invite(ctx, conv, &device, id, rep),
            Work::Admit(id) => self.group_admit(ctx, &id, rep),
            Work::AskAdmin(id) => {
                if !self.group_ask_first(ctx, &id, rep)? {
                    self.group_own_again(&id, ctx.now_ms.saturating_add(RETRY_MS));
                }
                Ok(())
            }
            Work::Remove(account, device) => {
                let g = self.group_state(conv)?;
                let who = Principal::account(account.clone());
                let member = g.member(&who).ok_or(GroupError("target_not_member"))?;
                let (acs, _) = (self.group_heads(&key).into_iter())
                    .find(|(a, _)| a.account_id[..] == account[..])
                    .ok_or(GroupError("stale_account_head"))?;
                let device = un(&device)?;
                let body = device_intent_body(
                    &g,
                    ctx.rng,
                    op::DEVICE_REMOVE_REVOKED,
                    4,
                    &who,
                    &member.incarnation,
                    &device,
                    &acs,
                );
                let me = ctx.my_account.clone();
                let plan = CommitPlan::Remove(vec![device]);
                let id = self.group_prepare_intent(ctx, &body, &plan, &me, None)?;
                let my_dev = ctx.engine.device_id().to_vec();
                rep.out.extend(self.group_commit_wires(
                    conv,
                    &my_dev,
                    &id,
                    &my_dev,
                    vec![],
                    ctx.now_ms / 1000,
                )?);
                rep.events
                    .push(GroupEvent::CommitPrepared { intent_id: id });
                Ok(())
            }
        }
    }

    fn group_own_invite(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        device: &str,
        id: Option<String>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let id = match id {
            Some(id) => id,
            None => {
                let g = self.group_state(conv)?;
                let raw: [u8; 16] = (rand16(ctx.rng).try_into()).expect("16 bytes");
                let account = ctx.my_account.clone();
                let offer = self.group_offer(ctx, conv, &raw, &account)?;
                let profile = mls(ctx.engine.group_profile(&self.group_mls_id(conv)?))?;
                let id = h(&raw);
                self.group_invites.insert(
                    id.clone(),
                    GroupInviteRec {
                        conversation_id: h(conv),
                        offer: Some(offer),
                        own_device: Some(device.to_string()),
                        ..own_record(ctx, &id, &g.profile.name, InviteDir::Outgoing, profile)
                    },
                );
                id
            }
        };
        let i = (self.group_invites.get_mut(&id)).ok_or(GroupError("unknown_invite"))?;
        i.state = InviteState::Offered;
        i.releases.clear();
        i.consent = None;
        i.intent_id = None;
        i.ask = Some(i.ask.unwrap_or_default().again(ctx.now_ms));
        let i = i.clone();
        // One that has not left yet says the same.
        self.group_carriage.lane_out.retain(
            |l| !matches!(&l.wire, GroupWire::Invite { invite_id, .. } if *invite_id == i.id),
        );
        rep.out.push(Outbound {
            to: Target::Relationship(OWN_DEVICES.into()),
            wire: std::sync::Arc::new(GroupWire::Invite {
                invite_id: i.id,
                conversation_id: i.conversation_id,
                name: i.group_name,
                profile: i.profile,
                offer: i.offer,
            }),
        });
        Ok(())
    }

    // ---- the change itself --------------------------------------------------------------------------------------------

    /// The `device.add` for an invitation between two devices of one account, on that account's device or on an admin's.
    pub(super) fn group_own_add(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        g: &GroupState,
        inv: &GroupInviteRec,
    ) -> R<Vec<u8>> {
        let conv = &g.conversation_id;
        let account = un(&inv.peer_account)?;
        let who = Principal::account(account.clone());
        let me = Principal::account(ctx.my_account.clone());
        let member = g.member(&who).ok_or(GroupError("target_not_member"))?;
        let approval = g.policy.new_device_policy == ADMIN_APPROVAL;
        let [release] = inv.releases.as_slice() else {
            return err("release_mismatch");
        };
        if Some(&release.device) != inv.own_device.as_ref() {
            return err("release_mismatch");
        }
        if self.group_dir(conv).contains_key(&release.device) {
            return err("already_member");
        }
        if approval && crate::groups::rejoin::check_inviter(g, &me).is_err()
            || !approval && who != me
        {
            return err("not_authorized");
        }
        // Every member must accept this change, or the group would split.
        if !self
            .group_own_unheard(conv, &h(ctx.engine.device_id()))
            .is_empty()
        {
            return err("waiting_for_apps");
        }
        if self.group_has_revoked_leaf(conv) {
            return err("revoked_leaf_pending");
        }
        let acs = (self.group_account_state(&h(conv), &account))
            .ok_or(GroupError("stale_account_head"))?;
        Ok(device_intent_body(
            g,
            ctx.rng,
            op::DEVICE_ADD,
            if approval { 1 } else { 4 },
            &who,
            &member.incarnation,
            &un(&release.device)?,
            &acs,
        ))
    }

    /// This device's own prepared change still stands: the added device is active in the newest state of its account.
    pub(super) fn group_own_change_current(
        &self,
        conv: &[u8],
        parent: &GroupState,
        intent: &Intent,
        actor: &Principal,
    ) -> R<()> {
        use crate::groups::own_device::{device_op, own_device_rule};
        let Some(o) = device_op(intent)? else {
            return Ok(());
        };
        if intent.operation != op::DEVICE_ADD || !own_device_rule(parent, intent, actor) {
            return Ok(());
        }
        let active = (self.group_account_state(&h(conv), &o.who.id)).is_some_and(|a| {
            <[u8; 16]>::try_from(o.device.as_slice()).is_ok_and(|d| a.device_active(&d))
        });
        if active {
            Ok(())
        } else {
            err("stale_account_head")
        }
    }

    // ---- for the page of a group -------------------------------------------------------------------------------------

    /// What keeps another device of this person out of the group; `None` when none is missing.
    pub(super) fn group_own_view(&self, g: &GroupState, account: &str) -> Option<OwnDeviceView> {
        let conv = &g.conversation_id;
        let me = &self.group_own.me;
        let dir = self.group_dir(conv);
        let missing: Vec<String> = (self.group_own_active().into_iter())
            .filter(|d| !dir.contains_key(d))
            .collect();
        if me.is_empty() || !dir.contains_key(me) || missing.is_empty() {
            return None;
        }
        let view = |state| {
            Some(OwnDeviceView {
                state,
                waiting_for: vec![],
            })
        };
        if has_automated(g) {
            return view(OwnDeviceState::Service);
        }
        let room = self.group_own.rooms.get(&h(conv));
        let unheard = self.group_own_unheard(conv, me);
        if !unheard.is_empty() {
            if room.is_none_or(|r| r.ask.tries < TELL_AFTER) {
                return view(OwnDeviceState::Adding);
            }
            let people: BTreeSet<String> = (unheard.iter())
                .filter_map(|d| dir.get(d).map(|r| r.account.clone()))
                .collect();
            return Some(OwnDeviceView {
                state: OwnDeviceState::Apps,
                waiting_for: (people.into_iter())
                    .map(|a| OwnDeviceWait {
                        display: self.group_contact_name(&a),
                        you: a == account,
                        account: a,
                    })
                    .collect(),
            });
        }
        let who = Principal::account(un(account).ok()?);
        let asks = self.group_own_asks(g, &who);
        let state = (self.group_invites.values())
            .filter(|i| {
                i.dir == InviteDir::Outgoing
                    && i.conversation_id == h(conv)
                    && i.invited_by.is_none()
                    && i.own_device.as_ref().is_some_and(|d| missing.contains(d))
            })
            .find_map(|i| match i.state {
                InviteState::Accepted if asks => Some(OwnDeviceState::Admin),
                InviteState::Offered if i.ask.is_some_and(|a| a.tries >= TELL_AFTER) => {
                    Some(OwnDeviceState::Device)
                }
                _ => None,
            });
        view(state.unwrap_or(OwnDeviceState::Adding))
    }
}

/// A record of an invitation between this account's devices, before what each side adds to it.
fn own_record(
    ctx: &GroupCtx<'_>,
    id: &str,
    name: &str,
    dir: InviteDir,
    profile: u64,
) -> GroupInviteRec {
    GroupInviteRec {
        id: id.to_string(),
        conversation_id: String::new(),
        group_name: name.chars().take(80).collect(),
        dir,
        state: InviteState::Offered,
        relationship_id: OWN_DEVICES.into(),
        peer_account: h(&ctx.my_account),
        releases: vec![],
        intent_id: None,
        created_ms: ctx.now_ms,
        rejoin: None,
        approved: false,
        profile,
        offer: None,
        consent: None,
        given_at: None,
        ask: None,
        invited_by: None,
        link: None,
        via_link: None,
        own_device: None,
    }
}

/// TEST ONLY: whether this device stands for one with an app from before ADR-0380.
#[cfg(feature = "test-loopback")]
fn old_app(ctx: &GroupCtx<'_>) -> bool {
    let me = h(ctx.engine.device_id());
    crate::runtime::TEST_OLD_GROUP_APPS.with(|old| old.borrow().contains(&me))
}
#[cfg(not(feature = "test-loopback"))]
fn old_app(_: &GroupCtx<'_>) -> bool {
    false
}
