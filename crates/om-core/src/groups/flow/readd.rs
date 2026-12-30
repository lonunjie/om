// SPDX-License-Identifier: MPL-2.0
//! ADR-0367: coming back to the branch of a group that counts.
//!
//! A device that knows a better Commit than one it merged ([`crate::groups::converge`]) asks a device of the other
//! branch to add it again. It asks one device at a time, slower each time, and stops waiting after [`FAST_TRIES`]; until
//! an answer is verified it goes on using its present branch. The answer is a recovery Commit that replaces exactly its
//! leaf, and a Welcome that names its request. Then it drops the old branch, sends again what it wrote there, and asks
//! again for the changes it made there, as long as they are still allowed.

use super::*;
use crate::groups::GroupRec;
use crate::groups::binding::{claimed_signer, verify_binding};
use crate::groups::carriage::{self as cg, ReaddRequest};
use crate::groups::converge::{Claim, FAST_TRIES, GroupPast, KEEP_ASKING_MS, Sent, Wanted};
use crate::groups::journal::{LeafExpected, reanchor};

/// Waits between requests, in seconds; the last one repeats while the device waits.
const RETRY_S: [u64; 5] = [60, 120, 300, 900, 3600];
/// After that, about once a day.
pub(super) const SLOW_MS: u64 = 24 * 60 * 60 * 1000;
/// How long after coming back this device asks again for its lost changes.
const AGAIN_MS: u64 = 60 * 1000;
/// Request ids that may still be answered.
const MAX_ASKED: usize = 3;
/// A KeyPackage is released again with the next request until it is this old.
const KEY_PACKAGE_MS: u64 = 7 * 24 * 60 * 60 * 1000;
/// One device is added again at most this often per hour, and this many answers are remembered.
const READDS_PER_HOUR: usize = 3;
const MAX_ANSWERED: usize = 64;
/// How long an admin's device waits for each device whose turn to lift something comes before its own (ADR-0371).
const END_TURN_S: u64 = 60;
/// Queued frames beyond which events wait to be sent again, so that a repair never fills the outbox.
const SEND_AGAIN_ROOM: usize = cg::MAX_OUTBOX / 2;

/// How long to wait after request number `tries` (from 0) before the next one.
pub(super) fn wait_ms(tries: u32) -> u64 {
    if tries + 1 < FAST_TRIES {
        RETRY_S[(tries as usize).min(RETRY_S.len() - 1)] * 1000
    } else {
        SLOW_MS
    }
}

impl AppState {
    /// Whether [`Self::group_converge`] has something to do.
    pub fn group_converge_due(&self, now_ms: u64) -> bool {
        self.group_past
            .iter()
            .any(|(conv, p)| self.group_past_due(conv, p, now_ms))
            || self.group_member_invites_due(now_ms)
            || self.group_links_due(now_ms)
            || self.group_own_due(now_ms)
            || self.group_scope_due(now_ms)
            || self.group_photo_asks_due(now_ms)
            || (self.groups.iter()).any(|(conv, g)| self.group_ends_due(conv, g, now_ms))
    }

    /// Whether to look for a block, pause or limit of this group to lift (ADR-0371). Every member's device knows when
    /// one is due; only an admin's finds something to do, and the others look again a minute later.
    fn group_ends_due(&self, conv: &str, g: &GroupRec, now_ms: u64) -> bool {
        g.next_end_s.is_some_and(|t| t <= now_ms / 1000)
            && self.group_ends_next.get(conv).is_none_or(|t| *t <= now_ms)
            && !self.group_busy(conv)
            && !self.group_behind_hex(conv)
            && !self.group_leaving.contains(conv)
    }

    /// Lift the first block, pause or limit whose time has come and whose turn is this device's: the devices of all
    /// admins who may lift it take turns by DeviceID, one every [`END_TURN_S`] (ADR-0122 rule 10, ADR-0371).
    fn group_end_one(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_state(conv)?;
        let hash = g.hash();
        let device = ctx.engine.device_id().to_vec();
        let me = Principal::account(ctx.my_account.clone());
        let x = g.moderation();
        for (operation, who, until) in x.ends() {
            if until > ctx.now_ms / 1000 {
                continue;
            }
            let id = super::super::moderation::end_id(&hash, operation, &who, &device);
            let body = intent_body(&g, &id, operation, 1, x.end_args(operation, &who));
            let intent = Intent::decode(&body)?;
            let may = |p: &Principal| apply(&g, &intent, p, g.mls_epoch_ref + 1).is_ok();
            if !may(&me) {
                continue;
            }
            let dir = self.group_dir(conv);
            let mut answer: BTreeMap<&String, bool> = BTreeMap::new();
            let mut turn = 0;
            for (_, r) in dir.iter().take_while(|(d, _)| **d != h(&device)) {
                let yes = match answer.get(&r.account) {
                    Some(y) => *y,
                    None => may(&Principal::account(un(&r.account)?)),
                };
                answer.insert(&r.account, yes);
                turn += u64::from(yes);
            }
            if until.saturating_add(turn * END_TURN_S) > ctx.now_ms / 1000 {
                continue;
            }
            let id = self.group_prepare_intent(ctx, &body, &CommitPlan::Update, &me.id, None)?;
            rep.out.extend(self.group_commit_wires(
                conv,
                &device,
                &id,
                &device,
                vec![],
                ctx.now_ms / 1000,
            )?);
            rep.events
                .push(GroupEvent::CommitPrepared { intent_id: id });
            return Ok(());
        }
        Ok(())
    }

    fn group_past_due(&self, conv: &str, p: &GroupPast, now_ms: u64) -> bool {
        let here = self.groups.contains_key(conv);
        next_to_ask(&p.wanted, now_ms).is_some()
            || p.wanted.iter().any(|w| ended(w, now_ms))
            || (here
                && !p.again.is_empty()
                && p.again_ms <= now_ms
                && !self.group_busy(conv)
                && !self.group_behind_hex(conv))
            || (here
                && !p.owed.is_empty()
                && unhex(conv).is_ok_and(|c| self.group_may_send(&c))
                && self.group_carriage.outbox.len() < SEND_AGAIN_ROOM)
    }

    fn group_behind_hex(&self, conv: &str) -> bool {
        unhex(conv).is_ok_and(|c| self.group_behind(&c))
    }

    pub(in crate::groups) fn group_busy(&self, conv: &str) -> bool {
        self.group_journal
            .values()
            .any(|e| e.conversation_id == conv && !e.state.is_terminal())
    }

    /// Ask to be added again where that is due, send again what is owed, and ask again for the changes lost with a
    /// branch, one group at a time. A group where that fails is left as it was and tried later; the others go on.
    pub fn group_converge(&mut self, ctx: &mut GroupCtx<'_>) -> R<Vec<GroupReply>> {
        let mut all = vec![];
        let due: Vec<String> = (self.group_past.iter())
            .filter(|(conv, p)| self.group_past_due(conv, p, ctx.now_ms))
            .map(|(conv, _)| conv.clone())
            .collect();
        for conv in due {
            let mut trial = self.clone();
            let snapshot = zeroize::Zeroizing::new(ctx.engine.snapshot());
            let done = trial.group_converge_one(ctx, &conv).and_then(|rep| {
                trial.carry_outbox_add(&rep, ctx.now_ms / 1000)?;
                Ok(rep)
            });
            match done {
                Ok(rep) => {
                    *self = trial;
                    if !rep.out.is_empty() || !rep.events.is_empty() {
                        all.push(rep);
                    }
                }
                Err(_) => {
                    mls(ctx.engine.restore_snapshot(&snapshot))?;
                    let past = self.group_past.get_mut(&conv).expect("listed");
                    let later = ctx.now_ms.saturating_add(RETRY_S[0] * 1000);
                    for w in &mut past.wanted {
                        w.next_ms = w.next_ms.max(later);
                    }
                }
            }
        }
        let ends: Vec<String> = (self.groups.iter())
            .filter(|(conv, g)| self.group_ends_due(conv, g, ctx.now_ms))
            .map(|(conv, _)| conv.clone())
            .collect();
        for conv in ends {
            let mut trial = self.clone();
            let snapshot = zeroize::Zeroizing::new(ctx.engine.snapshot());
            let mut rep = GroupReply::default();
            let done = un(&conv)
                .and_then(|c| trial.group_end_one(ctx, &c, &mut rep))
                .and_then(|()| trial.carry_outbox_add(&rep, ctx.now_ms / 1000));
            match done {
                Ok(()) => {
                    *self = trial;
                    if !rep.events.is_empty() {
                        // The next one follows as soon as this one is through.
                        all.push(rep);
                        continue;
                    }
                }
                Err(_) => mls(ctx.engine.restore_snapshot(&snapshot))?,
            }
            self.group_ends_next
                .insert(conv, ctx.now_ms.saturating_add(END_TURN_S * 1000));
        }
        if self.group_member_invites_due(ctx.now_ms) {
            let mut trial = self.clone();
            let snapshot = zeroize::Zeroizing::new(ctx.engine.snapshot());
            let mut rep = GroupReply::default();
            let done = (trial.group_member_invites_step(ctx, &mut rep))
                .and_then(|()| trial.carry_outbox_add(&rep, ctx.now_ms / 1000));
            match done {
                Ok(()) => {
                    *self = trial;
                    all.push(rep);
                }
                // The outbox is full: they stay due.
                Err(_) => mls(ctx.engine.restore_snapshot(&snapshot))?,
            }
        }
        if self.group_photo_asks_due(ctx.now_ms) {
            let mut trial = self.clone();
            let snapshot = zeroize::Zeroizing::new(ctx.engine.snapshot());
            let mut rep = GroupReply::default();
            trial.group_photo_asks_step(ctx, &mut rep);
            match trial.carry_outbox_add(&rep, ctx.now_ms / 1000) {
                Ok(()) => {
                    *self = trial;
                    if !rep.out.is_empty() {
                        all.push(rep);
                    }
                }
                // The outbox is full: they stay due.
                Err(_) => mls(ctx.engine.restore_snapshot(&snapshot))?,
            }
        }
        if self.group_links_due(ctx.now_ms) {
            all.extend(self.group_links_step(ctx)?);
        }
        if self.group_own_due(ctx.now_ms) {
            all.extend(self.group_own_step(ctx)?);
        }
        all.extend(self.group_scope_step(ctx)?);
        Ok(all)
    }

    fn group_converge_one(&mut self, ctx: &mut GroupCtx<'_>, conv: &str) -> R<GroupReply> {
        let mut rep = GroupReply::default();
        let past = self
            .group_past
            .get_mut(conv)
            .ok_or(GroupError("unknown_group"))?;
        past.wanted.retain(|w| !ended(w, ctx.now_ms));
        past.expire_sent(ctx.now_ms / 1000);
        if let Some(i) = next_to_ask(&past.wanted, ctx.now_ms) {
            self.group_ask(ctx, conv, i, &mut rep)?;
        }
        if self.groups.contains_key(conv) {
            let id = un(conv)?;
            self.group_send_again(ctx, &id, &mut rep)?;
            if self.group_past[conv].again_ms <= ctx.now_ms
                && !self.group_busy(conv)
                && !self.group_behind_hex(conv)
            {
                self.group_again(ctx, &id, &mut rep);
            }
        }
        Ok(rep)
    }

    /// Whether an invitation that arrives again asks for a new KeyPackage only: this person accepted it, is in its group
    /// (or waits for the Welcome), and joined so recently that the branch it was accepted on can still lose.
    pub(super) fn group_invited_again(&self, id: &str, rel: &str, profile: u64) -> bool {
        let Some(i) = self.group_invites.get(id).filter(|i| {
            i.dir == InviteDir::Incoming && i.relationship_id == rel && i.profile == profile
        }) else {
            return false;
        };
        match i.state {
            InviteState::Accepted => true,
            InviteState::Done if !self.group_leaving.contains(&i.conversation_id) => {
                let since = self
                    .group_past
                    .get(&i.conversation_id)
                    .map_or(0, |p| p.trail.len() as u64);
                un(&i.conversation_id)
                    .and_then(|c| self.group_state(&c))
                    .is_ok_and(|g| since <= g.policy.past_epoch_window)
            }
            _ => false,
        }
    }

    fn group_ask(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &str,
        i: usize,
        rep: &mut GroupReply,
    ) -> R<()> {
        let w = self.group_past[conv].wanted[i].clone();
        let me = h(ctx.engine.device_id());
        let mut to = self.group_answerers(conv, &w, &me, &h(&ctx.my_account))?;
        to.retain(|(d, _)| !w.unproven.contains(d));
        let profile = match self
            .group_mls_id(&un(conv)?)
            .and_then(|g| mls(ctx.engine.group_profile(&g)))
        {
            Ok(p) => Some(p),
            Err(_) => self.group_past[conv].profile,
        };
        // Nobody could answer (the better Commit removes this person, or empties the group): it does not wait.
        let (Some(to), Some(profile)) = (to.get(w.tries as usize % to.len().max(1)), profile)
        else {
            let w = &mut self.group_past.get_mut(conv).expect("listed").wanted[i];
            w.tries = w.tries.max(FAST_TRIES);
            w.next_ms = ctx.now_ms.saturating_add(SLOW_MS);
            w.unproven.clear();
            return Ok(());
        };
        let key_package = match w
            .key_package
            .filter(|(_, at)| at.saturating_add(KEY_PACKAGE_MS) > ctx.now_ms)
        {
            Some(k) => k,
            None => {
                let kp = mls(ctx.engine.key_package_for(env!(ctx), profile))?;
                self.group_crypto_save(&*ctx.engine);
                (h(&kp.bytes), ctx.now_ms)
            }
        };
        let id = h(&rand16(ctx.rng));
        let w = &mut self.group_past.get_mut(conv).expect("listed").wanted[i];
        w.next_ms = ctx.now_ms.saturating_add(wait_ms(w.tries));
        w.tries += 1;
        w.key_package = Some(key_package.clone());
        w.asked.push(id.clone());
        let over = w.asked.len().saturating_sub(MAX_ASKED);
        w.asked.drain(..over);
        let (parent_epoch, wanted) = (w.parent_epoch, w.commit.clone());
        // an older request still waiting to leave is pointless now
        self.group_carriage.outbox.retain(|o| {
            !matches!(&*o.wire, GroupWire::ReaddRequest { conversation_id, .. } if conversation_id == conv)
        });
        rep.out.push(Outbound {
            to: Target::Device {
                account: un(&to.1)?,
                device: un(&to.0)?,
            },
            wire: std::sync::Arc::new(GroupWire::ReaddRequest {
                conversation_id: conv.to_string(),
                request_id: id,
                parent_epoch,
                wanted,
                key_package: key_package.0,
            }),
        });
        Ok(())
    }

    /// Who may be on the wanted branch, as `(device, account)`: the one that made the Commit, then the coordinator
    /// succession, then the rest. Empty if this person is not in the group there.
    fn group_answerers(
        &self,
        conv: &str,
        w: &Wanted,
        me: &str,
        my_account: &str,
    ) -> R<Vec<(String, String)>> {
        let st = w.result.open()?;
        let member = |a: &str| un(a).is_ok_and(|a| st.member(&Principal::account(a)).is_some());
        if !member(my_account) {
            return Ok(vec![]);
        }
        // The answer of someone who may change the group is believed whatever has changed since; so they come first.
        let place = |d: &str, a: &str| {
            let next = (st.coordinator_succession.iter())
                .position(|x| h(x) == d)
                .unwrap_or(usize::MAX);
            let trusted =
                un(a).is_ok_and(|a| super::super::whole_admin(&st, &Principal::account(a)));
            (d != w.rank.device, !trusted, next)
        };
        let mut v: Vec<_> = (w.devices.iter())
            .filter(|(d, r)| {
                d.as_str() != me
                    && member(&r.account)
                    && un(d).is_ok_and(|d| self.group_carriage.peer(conv, &d).is_some())
            })
            .map(|(d, r)| (place(d, &r.account), d.clone(), r.account.clone()))
            .collect();
        v.sort();
        Ok(v.into_iter().map(|(_, d, a)| (d, a)).collect())
    }

    /// A request that arrived: `device` signed it and is in this device's own roster. Answered only from the branch it
    /// names, by a device that is not itself waiting; anything else is dropped, and the other side asks someone else.
    pub(in crate::groups) fn group_readd_answer(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        device: &[u8],
        signed: &[u8],
        req: &ReaddRequest,
        rep: &mut GroupReply,
    ) -> R<()> {
        let conv = req.conversation.to_vec();
        let key = h(&conv);
        let hour = ctx.now_ms.saturating_sub(60 * 60 * 1000);
        let past = self.group_past.get(&key);
        let holds = past.is_some_and(|p| {
            p.trail
                .iter()
                .any(|t| t.commit == h(&req.wanted) && t.parent_epoch == req.parent_epoch)
        });
        let answered = past.map(|p| p.answered.as_slice()).unwrap_or_default();
        let refused = if self
            .group_state(&conv)?
            .member(&Principal::account(ctx.my_account.clone()))
            .is_none()
            || !holds
        {
            Some("readd_other_branch")
        } else if self.group_behind(&conv) {
            Some("readd_not_settled")
        } else if answered.iter().any(|(id, ..)| *id == h(&req.request_id))
            || (answered.iter())
                .filter(|(_, d, at)| *d == h(device) && *at > hour)
                .count()
                >= READDS_PER_HOUR
        {
            Some("readd_too_often")
        } else if self.group_busy(&key) {
            Some("journal_busy")
        } else {
            None
        };
        if let Some(why) = refused {
            rep.events.push(GroupEvent::Dropped(why));
            return Ok(());
        }
        self.group_readd_leaf(ctx, &conv, device, &req.key_package)?;
        let (intent_id, p) = self.group_journal_prepare_readd(
            &conv,
            &req.request_id,
            device,
            &req.key_package,
            signed,
            &mut *ctx.engine,
            env!(ctx),
            ctx.signer,
        )?;
        let me = h(ctx.engine.device_id());
        for (d, r) in self.group_leaf_targets(&h(&conv), ctx.now_ms / 1000) {
            if d == me {
                continue;
            }
            // The device itself gets it too: it is how it judges a later Commit made at the same time.
            rep.out.push(Outbound {
                to: Target::Device {
                    account: un(&r.account)?,
                    device: un(&d)?,
                },
                wire: std::sync::Arc::new(GroupWire::Recovery {
                    conversation_id: key.clone(),
                    signed_binding: h(&p.signed_binding),
                    commit: h(&p.commit),
                    request: h(signed),
                }),
            });
        }
        rep.events.push(GroupEvent::CommitPrepared { intent_id });
        Ok(())
    }

    /// The leaf in a released KeyPackage, proven to be `device` of the account this device's roster gives it.
    fn group_readd_leaf(
        &self,
        ctx: &GroupCtx<'_>,
        conv: &[u8],
        device: &[u8],
        key_package: &[u8],
    ) -> R<crate::groups::mls::Endpoint> {
        let leaf = mls(ctx.engine.key_package_endpoint(key_package))?;
        let rec = self
            .group_dir(conv)
            .get(&h(device))
            .cloned()
            .ok_or(GroupError("non_roster_sender"))?;
        let bound = self.group_commit_bind(
            &h(conv),
            std::slice::from_ref(&leaf),
            Some(&un(&rec.account)?),
        )?;
        if bound[0].device != device || h(&bound[0].pk) != rec.pk {
            return err("release_mismatch");
        }
        Ok(leaf)
    }

    /// This device's own recovery Commit is accepted: send its Welcome, and what this device sent since the branches
    /// parted.
    pub(super) fn group_readd_accepted(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        signed: &[u8],
        welcome: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let dir = self.group_dir(conv);
        let (device, req) =
            ReaddRequest::open(signed, |d| dir.get(&h(d)).and_then(|r| unhex(&r.pk).ok()))?;
        let to = Target::Device {
            account: un(&dir[&h(&device)].account)?,
            device: device.to_vec(),
        };
        rep.out.push(Outbound {
            to: to.clone(),
            wire: std::sync::Arc::new(GroupWire::ReaddWelcome {
                conversation_id: h(conv),
                request_id: h(&req.request_id),
                welcome: welcome.to_string(),
                state: h(&self.group_state(conv)?.encode()),
                directory: dir.into_iter().map(|(d, r)| (d, r.account, r.pk)).collect(),
            }),
        });
        self.group_readd_done(ctx, conv, &device, &req);
        Ok(())
    }

    /// `device` was added again in this group: remember its request, and send it what it could not read.
    fn group_readd_done(
        &mut self,
        ctx: &GroupCtx<'_>,
        conv: &[u8],
        device: &[u8],
        req: &ReaddRequest,
    ) {
        let past = self.group_past.entry(h(conv)).or_default();
        past.answered
            .push((h(&req.request_id), h(device), ctx.now_ms));
        let over = past.answered.len().saturating_sub(MAX_ANSWERED);
        past.answered.drain(..over);
        let since = past
            .sent
            .iter()
            .filter(|s| s.epoch >= req.parent_epoch)
            .cloned()
            .collect();
        past.owe(Some(&h(device)), since);
    }

    /// Send what is owed of this device's events again, as the same events (receivers deduplicate them by EventID), as far
    /// as the outbox has room. What has ended or this person may no longer send is left out.
    fn group_send_again(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let key = h(conv);
        if !self.group_may_send(conv) {
            return Ok(());
        }
        let gid = self.group_mls_id(conv)?;
        let me = h(ctx.engine.device_id());
        let dir = self.group_dir(conv);
        while let Some((only, s)) = self.group_past[&key].owed.first().cloned() {
            let to: Vec<_> = (dir.iter())
                .filter(|(d, _)| **d != me && only.as_ref().is_none_or(|o| *d == o))
                .collect();
            let queued = self.group_carriage.outbox.len() + rep.out.len();
            if to.len() <= SEND_AGAIN_ROOM && queued + to.len() > SEND_AGAIN_ROOM {
                return Ok(());
            }
            self.group_past.get_mut(&key).expect("read").owed.remove(0);
            let plain = un(&s.plain)?;
            let allowed = events::parse(&plain)
                .is_none_or(|ev| self.group_may_still_send(conv, &ctx.my_account, &ev));
            if to.is_empty() || to.len() > SEND_AGAIN_ROOM || !allowed {
                continue;
            }
            let ct = mls(ctx.engine.encrypt_application(env!(ctx), &gid, &plain))?;
            let epoch = mls(ctx.engine.epoch(&gid))?;
            self.group_crypto_save(&*ctx.engine);
            self.group_carriage.app_resend.insert(
                cg::app_key(&h(&ct)),
                cg::AppResend {
                    conversation_id: key.clone(),
                    epoch,
                    plain: s.plain.clone(),
                    was: vec![],
                },
            );
            for (d, r) in &to {
                rep.out.push(Outbound {
                    to: Target::Device {
                        account: un(&r.account)?,
                        device: un(d)?,
                    },
                    wire: std::sync::Arc::new(GroupWire::App {
                        conversation_id: key.clone(),
                        ciphertext: h(&ct),
                    }),
                });
            }
        }
        Ok(())
    }

    /// A recovery Commit that adds another device again, on this device's own branch. `device` signed `req`.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::groups) fn group_recovery_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        signed_binding: &[u8],
        commit: &[u8],
        device: &[u8],
        req: &ReaddRequest,
        rep: &mut GroupReply,
    ) -> R<()> {
        let committer = claimed_signer(signed_binding).ok_or(GroupError("malformed"))?;
        let dir = self.group_dir(conv);
        let rec = dir
            .get(&h(&committer))
            .ok_or(GroupError("non_roster_sender"))?;
        let pk = un(&rec.pk)?;
        if !self.group_commit_authorized(&h(conv), &un(&rec.account)?, &committer, &pk) {
            return err("committer_not_authorized");
        }
        if committer == device {
            return err("recovery_changes_membership");
        }
        let leaf = self.group_readd_leaf(ctx, conv, device, &req.key_package)?;
        let out = self.receive_leaf_change(
            signed_binding,
            &pk,
            commit,
            LeafExpected::Readd(&leaf),
            &mut *ctx.engine,
            env!(ctx),
        )?;
        match out {
            ReceiveOutcome::Applied { superseded, .. } => {
                if let Some(intent_id) = superseded {
                    rep.events.push(GroupEvent::CommitSuperseded { intent_id });
                }
                self.group_readd_done(ctx, conv, device, req);
                Ok(())
            }
            ReceiveOutcome::OwnCandidate(id) => self.group_commit_accepted(ctx, &id, rep),
            ReceiveOutcome::Duplicate | ReceiveOutcome::Loses => Ok(()),
        }
    }

    /// The answer to a Commit that was judged and not merged. If this device should be on it, the person is told; if it
    /// takes this person out, they are out: nobody on that branch would answer, and staying on the losing one would keep
    /// them in a group that removed them.
    pub(in crate::groups) fn group_judged(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        lost: bool,
    ) -> R<GroupReply> {
        let mut rep = GroupReply::default();
        if !lost {
            return Ok(rep);
        }
        let key = h(conv);
        let me = Principal::account(ctx.my_account.clone());
        let past = self
            .group_past
            .get_mut(&key)
            .ok_or(GroupError("unknown_group"))?;
        // What sorts after a Commit that takes this person out is no way back in.
        let out = (past.wanted.iter())
            .position(|w| w.result.open().is_ok_and(|s| s.member(&me).is_none()));
        if let Some(i) = out {
            past.wanted.truncate(i + 1);
        }
        if out != Some(0) || !self.groups.contains_key(&key) {
            rep.events.push(GroupEvent::Behind {
                conversation_id: conv.to_vec(),
            });
            return Ok(rep);
        }
        let gid = self.group_mls_id(conv)?;
        let profile = ctx.engine.group_profile(&gid).ok();
        self.group_branch_drop(ctx, conv)?;
        self.group_crypto_save(&*ctx.engine);
        let mut past = self.group_past.remove(&key);
        self.group_forget(conv);
        if let Some(p) = &mut past {
            p.profile = profile;
        }
        self.group_past.extend(past.map(|p| (key, p)));
        rep.events.push(GroupEvent::NoLongerMember {
            conversation_id: conv.to_vec(),
        });
        Ok(rep)
    }

    /// A recovery Commit that answers this device's own request. `true` once it is dealt with; `false` if its Welcome has
    /// to come first.
    pub(in crate::groups) fn group_recovery_of_me(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        claim: &Claim<'_>,
        req: &ReaddRequest,
        rep: &mut GroupReply,
    ) -> R<bool> {
        let key = h(conv);
        let id = h(&req.request_id);
        let committer = claimed_signer(claim.signed_binding).ok_or(GroupError("malformed"))?;
        let Some(past) = self.group_past.get(&key) else {
            return Ok(true);
        };
        // The one this device came back by: its parent is judged from now on like any other.
        if let Some((_, joined)) = past.back_by.clone().filter(|(x, _)| *x == id) {
            let joined = joined.open()?;
            let devices = self.group_dir(conv);
            let pk = un(&devices
                .get(&h(&committer))
                .ok_or(GroupError("non_roster_sender"))?
                .pk)?;
            let vb = verify_binding(claim.signed_binding, &pk)?;
            let parent = reanchor(&joined, joined.mls_epoch_ref.saturating_sub(1));
            if vb.binding.previous_state_hash.as_slice() != parent.hash().as_slice()
                || vb.binding.resulting_mls_epoch != joined.mls_epoch_ref
            {
                return err("commit_binding_mismatch");
            }
            // The Welcome was for the state right after it, so nothing was merged in between.
            self.group_past_back(&parent, devices, &vb.binding, &vb.body);
            return Ok(true);
        }
        // Another device answered as well, on the branch this one is on by now: that Commit takes this device's new leaf
        // out, and only its own Welcome brings the device back in. It is on its way, so nobody is asked at once.
        let lost = match self.group_judge_late(conv, claim, ctx.now_ms)? {
            Some(lost) => lost,
            None if self.groups.contains_key(&key)
                && self.group_judge_unreadable(conv, claim, ctx.now_ms)? =>
            {
                true
            }
            None => return Ok(false),
        };
        if lost {
            let commit = h(&crate::groups::binding::mls_commit_hash(claim.commit));
            let past = self.group_past.get_mut(&key).expect("judged");
            if past.asked_before.contains(&id)
                && let Some(w) = past.wanted.iter_mut().find(|w| w.commit == commit)
                && w.asked.is_empty()
            {
                w.asked.push(id);
                w.next_ms = ctx.now_ms.saturating_add(RETRY_S[0] * 1000);
            }
        }
        rep.events
            .extend(self.group_judged(ctx, conv, lost)?.events);
        Ok(true)
    }

    /// A Welcome that names a request of this device. The carriage proved who signed the state and every device in
    /// `directory`. Accepted only for the wanted Commit's state or one that follows it, signed by someone who is in the
    /// group there, and only if it holds this person as the same member. Until all of it holds, nothing changes. `false`:
    /// its state is not one its signer can vouch for, and another device is asked.
    #[allow(clippy::too_many_arguments)]
    pub(in crate::groups) fn group_readd_welcome(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        request_id: &str,
        signer: &[u8],
        welcome: &[u8],
        state: &[u8],
        directory: &[(String, String, String)],
        rep: &mut GroupReply,
    ) -> R<bool> {
        let key = h(conv);
        let w = self
            .group_past
            .get(&key)
            .and_then(|p| {
                p.wanted
                    .iter()
                    .find(|w| w.asked.iter().any(|x| x == request_id))
            })
            .cloned()
            .ok_or(GroupError("welcome_without_request"))?;
        let st = GroupState::decode(state)?;
        let base = w.result.open()?;
        let me = Principal::account(ctx.my_account.clone());
        let known = directory.iter().any(|(d, a, pk)| {
            *d == h(signer)
                && w.devices
                    .get(d)
                    .is_some_and(|r| r.account == *a && r.pk == *pk)
                && un(a).is_ok_and(|a| {
                    let p = Principal::account(a);
                    base.member(&p).is_some() && st.member(&p).is_some()
                })
        });
        if !known {
            return err("state_signer_not_on_branch");
        }
        let same_member = match (st.member(&me), base.member(&me)) {
            (Some(a), Some(b)) => a.incarnation == b.incarnation,
            _ => false,
        };
        let follows = st.conversation_id == conv
            && st.mls_epoch_ref > base.mls_epoch_ref
            && match st.state_version.cmp(&base.state_version) {
                std::cmp::Ordering::Less => false,
                std::cmp::Ordering::Equal => reanchor(&base, st.mls_epoch_ref).hash() == st.hash(),
                std::cmp::Ordering::Greater => true,
            };
        if !same_member || !follows {
            return err("welcome_state_mismatch");
        }
        let by = (w.devices.get(&h(signer))).ok_or(GroupError("state_signer_not_on_branch"))?;
        if st.state_version > base.state_version
            && !super::super::later_state_proven(&base, &st, &Principal::account(un(&by.account)?))
        {
            // That device has answered; the next one is asked at once, and the present branch stays in use.
            let past = self.group_past.get_mut(&key).expect("found");
            let open = (past.wanted.iter_mut())
                .find(|x| x.commit == w.commit)
                .expect("found");
            open.asked.retain(|x| x != request_id);
            open.unproven.push(h(signer));
            open.tries = open.tries.saturating_sub(1);
            open.next_ms = ctx.now_ms;
            rep.events
                .push(GroupEvent::Dropped("welcome_state_unproven"));
            return Ok(false);
        }
        let before = self.group(conv)?;
        self.group_branch_drop(ctx, conv)?;
        self.group_branch_join(ctx, conv, &st, welcome, directory, &key)?;
        let past = self.group_past.entry(key.clone()).or_default();
        let lost: Vec<_> = (past.trail.iter())
            .filter(|t| t.parent_epoch >= w.parent_epoch)
            .filter_map(|t| t.mine.clone())
            .collect();
        past.again.extend(lost);
        past.again_ms = ctx.now_ms.saturating_add(AGAIN_MS);
        let sent: Vec<Sent> = (past.sent.iter())
            .filter(|s| s.epoch >= w.parent_epoch)
            .cloned()
            .collect();
        past.owe(None, sent);
        past.moved(&w, request_id, &GroupRec::of(&st));
        match before {
            Some(before) => {
                // Who made the changes is known only when the state is the wanted Commit's own.
                let by = if st.state_version == base.state_version {
                    un(&w.committer_account())?
                } else {
                    vec![]
                };
                self.group_after_change(conv, &before, &st, &by, ctx.now_ms, rep);
                self.group_links_profile(ctx, conv)?;
                self.group_member_invites_lost(ctx, &before, &w.parent.open()?, &st, rep)?;
                rep.events.push(GroupEvent::CaughtUp {
                    conversation_id: conv.to_vec(),
                });
            }
            None => rep.events.push(GroupEvent::Joined {
                conversation_id: conv.to_vec(),
            }),
        }
        self.group_calls_sync(ctx, conv, rep);
        Ok(true)
    }

    /// Leave the present branch of a group for another one: its open Commit, its queued frames and its secrets go.
    pub(super) fn group_branch_drop(&mut self, ctx: &mut GroupCtx<'_>, conv: &[u8]) -> R<()> {
        let key = h(conv);
        let open = (self.group_journal.values())
            .find(|e| e.conversation_id == key && !e.state.is_terminal())
            .map(|e| (e.intent_id.clone(), e.intent_body.clone()));
        if let Some((id, body)) = open {
            self.group_journal_supersede(&id, &mut *ctx.engine, "branch_lost")?;
            self.group_past
                .entry(key.clone())
                .or_default()
                .again
                .push((id, body));
        }
        self.group_carriage.outbox.retain(|o| {
            !matches!(&*o.wire,
                GroupWire::App { conversation_id, .. }
                | GroupWire::Commit { conversation_id, .. }
                | GroupWire::KeyUpdate { conversation_id, .. }
                | GroupWire::Migration { conversation_id, .. }
                | GroupWire::Recovery { conversation_id, .. }
                | GroupWire::ReaddRequest { conversation_id, .. }
                | GroupWire::ReaddWelcome { conversation_id, .. }
                | GroupWire::ScopeWelcome { conversation_id, .. } if *conversation_id == key)
        });
        self.group_carriage.forget_sent_apps();
        let gid = self.group_mls_id(conv)?;
        mls(ctx.engine.forget_group(&gid))
    }

    /// Join `st` by `welcome`: every leaf proven by a head held for `room`, the same devices as `directory`, and nobody
    /// who is not in the state.
    fn group_branch_join(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        st: &GroupState,
        welcome: &[u8],
        directory: &[(String, String, String)],
        room: &str,
    ) -> R<()> {
        let eps = mls(ctx.engine.welcome_endpoints(welcome))?;
        // The bots' heads are those this device already holds (ADR-0447).
        let (eps, bot_leaves) = self.group_bots_check(st, &eps, None, room, ctx.now_ms)?;
        let bound = self.group_bind(room, &eps, None)?;
        let listed = |d: &str, a: &str, pk: &str| {
            directory.iter().any(|x| x.0 == d && x.1 == a && x.2 == pk)
        };
        if bound.len() != directory.len()
            || !bound.iter().all(|b| {
                listed(&h(&b.device), &h(&b.account), &h(&b.pk))
                    && st.member(&Principal::account(b.account.to_vec())).is_some()
            })
        {
            return err("directory_mismatch");
        }
        let (gid, info) = mls(ctx.engine.process_welcome(env!(ctx), welcome))?;
        if gid != self.group_mls_id(conv)? || info.epoch != st.mls_epoch_ref {
            return err("welcome_state_mismatch");
        }
        let key = h(conv);
        self.group_accepted.remove(&key);
        self.group_devices.remove(&key);
        self.groups.insert(key, GroupRec::of(st));
        for b in &bound {
            self.group_register(conv, &b.device, &b.account, &b.pk);
        }
        self.group_bots_record(conv, &bot_leaves, None, room, ctx.now_ms)?;
        self.group_crypto_save(&*ctx.engine);
        Ok(())
    }

    /// Ask again for one change this device made on a branch that did not count (ADR-0128 rules 6 and 7): a removal as
    /// long as that person is still there, anything else only if it is still allowed and still changes something.
    /// Otherwise it is dropped, and the person is told.
    fn group_again(&mut self, ctx: &mut GroupCtx<'_>, conv: &[u8], rep: &mut GroupReply) {
        let key = h(conv);
        while !self.group_busy(&key) {
            let Some(p) = self
                .group_past
                .get_mut(&key)
                .filter(|p| !p.again.is_empty())
            else {
                return;
            };
            let (id, body) = p.again.remove(0);
            let Some(intent) = un(&body).ok().and_then(|b| Intent::decode(&b).ok()) else {
                continue; // a key update or a recovery carries none
            };
            // Nobody asked for this one: if it is still due, it is found again by itself.
            if super::super::moderation::is_end(&intent, ctx.engine.device_id()) {
                continue;
            }
            match self.group_again_one(ctx, conv, &id, &intent, rep) {
                Ok(()) => {}
                // another change of this device goes first: this one keeps its place
                Err(GroupError("journal_busy")) => {
                    let p = self.group_past.get_mut(&key).expect("listed");
                    p.again.insert(0, (id, body));
                    return;
                }
                Err(_) => self.group_notice(
                    conv,
                    ctx,
                    Change {
                        field: "change_not_kept".into(),
                        from: String::new(),
                        to: String::new(),
                        loosened: false,
                    },
                    rep,
                ),
            }
        }
    }

    fn group_again_one(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        id: &str,
        intent: &Intent,
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_state(conv)?;
        let who = || Principal::parse(super::super::req(&intent.args, 0)?);
        match intent.operation {
            // A person who asked to leave is taken out as far as this device may: their own signed request named a state
            // that no longer counts.
            op::MEMBER_REMOVE | op::MEMBER_LEAVE => {
                let who = who()?;
                let there = super::super::b(super::super::req(&intent.args, 1)?)?;
                if g.member(&who).is_none_or(|m| m.incarnation != there) {
                    return Ok(());
                }
                self.group_remove(ctx, conv, &who.id, rep)
            }
            op::MEMBER_ADMIT | op::DEVICE_ADD => {
                let there = self.group_dir(conv);
                let Some(inv) = self
                    .group_invites
                    .values_mut()
                    .find(|i| i.dir == InviteDir::Outgoing && i.intent_id.as_deref() == Some(id))
                else {
                    return Ok(());
                };
                inv.intent_id = None;
                if inv.own_device.is_some() {
                    // Looked at afresh on this branch (ADR-0380).
                    let id = inv.id.clone();
                    if inv.invited_by.is_some() {
                        self.group_member_invite_forget(&id, true);
                    } else {
                        self.group_own_again(&id, ctx.now_ms);
                    }
                    return Ok(());
                }
                // The member whose invitation it was asks again, with a new KeyPackage if it is needed (ADR-0372).
                if inv.invited_by.is_some() {
                    let id = inv.id.clone();
                    self.group_member_invite_forget(&id, false);
                    return Ok(());
                }
                let person = Principal::account(un(&inv.peer_account)?);
                if inv.releases.iter().any(|r| there.contains_key(&r.device))
                    || (inv.rejoin.is_none() && g.member(&person).is_some())
                {
                    inv.state = InviteState::Done;
                    return Ok(());
                }
                // The KeyPackage was used on the other branch. The same invitation asks for a new one; the person
                // already said yes to it, so their Core answers by itself.
                inv.state = InviteState::Offered;
                inv.releases.clear();
                let inv = inv.clone();
                self.group_rejoin_reopen(&inv)?;
                rep.out.push(Outbound {
                    to: Target::Relationship(inv.relationship_id.clone()),
                    wire: std::sync::Arc::new(GroupWire::Invite {
                        invite_id: inv.id.clone(),
                        conversation_id: inv.conversation_id.clone(),
                        name: inv.group_name.clone(),
                        profile: inv.profile,
                        offer: inv.offer.clone(),
                    }),
                });
                Ok(())
            }
            op::DEVICE_REMOVE_REVOKED => self.group_remove_revoked_again(ctx, conv, intent, rep),
            operation => {
                let me = Principal::account(ctx.my_account.clone());
                let body = intent_body(
                    &g,
                    &rand16(ctx.rng),
                    operation,
                    intent.authorization_kind,
                    intent.args.clone(),
                );
                let next = apply(&g, &Intent::decode(&body)?, &me, g.mls_epoch_ref + 1)?;
                let mut same = next;
                same.state_version = g.state_version;
                same.mls_epoch_ref = g.mls_epoch_ref;
                same.previous_state_hash = g.previous_state_hash.clone();
                if same.hash() == g.hash() {
                    return Ok(());
                }
                let mine = ctx.my_account.clone();
                let plan = self.group_change_plan(&g, &Intent::decode(&body)?)?;
                let id = self.group_prepare_intent(ctx, &body, &plan, &mine, None)?;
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

    fn group_notice(
        &mut self,
        conv: &[u8],
        ctx: &GroupCtx<'_>,
        change: Change,
        rep: &mut GroupReply,
    ) {
        let log = self.group_notices.entry(h(conv)).or_default();
        log.push(Notice {
            at_ms: ctx.now_ms,
            by_account: h(&ctx.my_account),
            changes: vec![change.clone()],
        });
        let over = log.len().saturating_sub(MAX_NOTICES);
        log.drain(..over);
        rep.events.push(GroupEvent::PolicyChanged {
            conversation_id: conv.to_vec(),
            by_account: ctx.my_account.clone(),
            changes: vec![change],
        });
    }
}

fn ended(w: &Wanted, now_ms: u64) -> bool {
    w.since_ms.saturating_add(KEEP_ASKING_MS) <= now_ms
}

/// The Commit to ask for now: the first one still waited for, and nothing else until it is given up; then any whose
/// slow turn has come.
fn next_to_ask(wanted: &[Wanted], now_ms: u64) -> Option<usize> {
    match wanted.iter().position(Wanted::waiting) {
        Some(i) => (wanted[i].next_ms <= now_ms).then_some(i),
        None => wanted.iter().position(|w| w.next_ms <= now_ms),
    }
}
