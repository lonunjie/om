// SPDX-License-Identifier: MPL-2.0
//! Services and bridges as Room members (ADR-0309 slice 1). Feature `services` (both release modules, ADR-0448).
//!
//! A service or bridge joins a Room through the ordinary `control.member.admit` with principal kind 2 or 3: one MLS
//! leaf per endpoint, at most [`MAX_ENDPOINTS_PER_MEMBER`]. Each leaf is proven against the one accepted, unforked
//! control head this Room already holds for that object (ADR-0303 slice 3): the endpoint is listed and usable there,
//! runs profile 1 (a service endpoint also mode `remote_om`), and signed its dedicated leaf key with the key the head
//! lists (`OM-GROUP-MLS-ENDPOINT-LEAF-SIG-v1`). The admitting member must hold `room.install_service` (service) or
//! `room.add_bridge` (bridge) besides admission; the reducer checks that, the empty roles and the eight-per-Room limit
//! on every device. Endpoint leaves are kept in their own directory ([`AppState::group_scope_members`]), never in the
//! people directory, so nothing that reasons about people's devices sees them. A member that does not hold the head
//! drops the Commit (fail closed). Removal takes every endpoint leaf the Room holds for the principal.

use super::scope::{K_CONTROL_HEAD, K_INSTALLATION, OBJECT_SERVICE, principal_of};
use super::*;
use crate::groups::carriage::{self as cg, OutTarget, RouteRecord};
use crate::groups::endpoint::endpoint_leaf_attested;
use crate::groups::mls::{CommitInfo, Endpoint};
use crate::groups::{PRINCIPAL_ACCOUNT, PRINCIPAL_SERVICE};

/// The installation capability that lets a service post (SERVICE_PRINCIPALS_BOTS_AGENTS_AND_LLMS.md, "Command
/// declaration never grants `message.send`").
const CAP_SEND: &str = "message.send";
/// The longest message a bot may post, in bytes, and how many in a minute (ADR-0445).
pub(crate) const MAX_BOT_TEXT: usize = 4096;
pub(crate) const BOT_PER_MINUTE: u32 = 30;

/// Endpoint leaves one service or bridge may hold in one Room (ADR-0309 rule 5).
pub(super) const MAX_ENDPOINTS_PER_MEMBER: usize = 4;
/// The endpoint mode a service endpoint must run to be a Room leaf: a remote OM client (`remote_om`).
const MODE_REMOTE_OM: u64 = 2;
/// The endpoint protocol profile a Room leaf must run.
const ENDPOINT_PROFILE: u64 = 1;

impl AppState {
    /// Prove every endpoint leaf of an admit of service or bridge `id` (principal `kind`) against the accepted head this
    /// Room holds for it. Refuses no leaf, more than four, a repeated endpoint or leaf key, an endpoint the head does not
    /// list or no longer allows, a wrong profile or mode, and any leaf whose attestation the head's key does not verify.
    pub(super) fn group_bind_scope(
        &self,
        conv: &[u8],
        kind: u64,
        id: &[u8],
        eps: &[Endpoint],
    ) -> R<ScopeBound> {
        if eps.is_empty() {
            return err("endpoint_unbound");
        }
        if eps.len() > MAX_ENDPOINTS_PER_MEMBER {
            return err("too_many_endpoints");
        }
        let mut devs = BTreeSet::new();
        let mut keys = BTreeSet::new();
        for e in eps {
            if !devs.insert(&e.device) || !keys.insert(&e.signature_key) {
                return err("endpoint_duplicate");
            }
        }
        let head = self
            .scope_head_endpoints(conv, kind, id)
            .map_err(GroupError)?;
        let mode = if kind == PRINCIPAL_SERVICE {
            MODE_REMOTE_OM
        } else {
            0
        };
        eps.iter()
            .map(|e| {
                let he = head.get(&e.device).ok_or(GroupError("endpoint_unbound"))?;
                if !he.usable {
                    return err("service_endpoint_revoked");
                }
                if he.profile != ENDPOINT_PROFILE
                    || he.mode != mode
                    || !endpoint_leaf_attested(&he.key, &e.device, &e.signature_key, &e.attestation)
                {
                    return err("endpoint_unbound");
                }
                Ok((e.device.clone(), he.key.clone()))
            })
            .collect()
    }

    /// An application message from a leaf that is no person's device (ADR-0445). Only a bot's own `message.create`
    /// with plain words is taken, and only while this Room holds an installation that lets it post; everything else an
    /// endpoint sends is dropped.
    pub(super) fn group_endpoint_app_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        sender: &[u8],
        epoch: u64,
        plain: &[u8],
        rep: &mut GroupReply,
    ) {
        match self.group_bot_message(ctx.now_ms, conv, sender, epoch, plain) {
            Ok(Some((id, account))) => rep.events.push(GroupEvent::MessageReceived {
                conversation_id: conv.to_vec(),
                id,
                sender_account: account,
            }),
            Ok(None) => {}
            Err(why) => rep.events.push(GroupEvent::Dropped(why)),
        }
    }

    fn group_bot_message(
        &mut self,
        now_ms: u64,
        conv: &[u8],
        sender: &[u8],
        epoch: u64,
        plain: &[u8],
    ) -> Result<Option<(String, Vec<u8>)>, &'static str> {
        let key = h(conv);
        let device = h(sender);
        let e = self
            .group_scope_members
            .get(&key)
            .and_then(|d| d.get(&device))
            .cloned()
            .ok_or("unknown_sender")?;
        if e.kind != PRINCIPAL_SERVICE {
            return Err("sender_not_authorized");
        }
        let service: [u8; 32] = unhex(&e.principal)
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or("sender_not_authorized")?;
        let who = Principal {
            kind: e.kind,
            id: service.to_vec(),
        };
        let g = self
            .group_state(conv)
            .map_err(|_| "sender_not_authorized")?;
        if g.member(&who).is_none() {
            return Err("sender_not_authorized");
        }
        let usable = self
            .scope_head_endpoints(conv, e.kind, &service)?
            .get(sender)
            .is_some_and(|x| x.usable && h(&x.key) == e.pk);
        if !usable {
            return Err("service_endpoint_revoked");
        }
        if !self.scope_installation_allows(conv, &service, CAP_SEND) {
            return Err("service_not_installed");
        }
        let (ev, named) = events::parse_service(plain).ok_or("unsupported_event")?;
        if named != service
            || ev.conversation_id.as_slice() != conv
            || ev.author_device.as_slice() != sender
        {
            return Err("event_author_mismatch");
        }
        // Words, and at most what message it answers: no files, mentions or topic. A timer of its own is bounded like
        // anyone's (EVENT_MODEL "Expiry").
        let fields = ev.body.m().map_err(|_| "unsupported_event")?;
        let words = ev
            .body
            .opt(0)
            .and_then(events::message_text)
            .filter(|t| !t.is_empty() && t.len() <= MAX_BOT_TEXT)
            .ok_or("unsupported_event")?;
        if fields.iter().any(|(k, _)| !matches!(k, 0 | 1 | 2 | 5))
            || ev
                .body
                .opt(1)
                .is_some_and(|a| a.a().map_or(true, |a| !a.is_empty()))
            || ev.extensions.is_some()
        {
            return Err("unsupported_event");
        }
        if (g.moderation()).no_links(&who) && events::text_has_link(&words) {
            return Err("links_not_allowed");
        }
        // A bot that runs away: at most so many messages a minute of the time they say they were written.
        let minute = ev.clock.physical_ms / 60_000;
        let slot = self
            .group_scope_rate
            .entry((key.clone(), format!("post:{device}")))
            .or_insert((minute, 0));
        if slot.0 != minute {
            *slot = (minute, 0);
        }
        slot.1 += 1;
        if slot.1 > BOT_PER_MINUTE {
            return Err("bot_rate_limited");
        }
        // A moderator's timeout or restriction holds for a bot as for anyone.
        let mut caps: BTreeSet<String> = [CAP_POST.to_string(), CAP_REPLY.to_string()].into();
        g.moderation().reduce(&who, &mut caps);
        if !caps.contains(CAP_POST) {
            return Err("sender_not_authorized");
        }
        let author = Author {
            account: h(&service),
            device,
            epoch,
            at_ms: now_ms,
            mine: false,
            caps,
        };
        match self.group_apply_received_event(conv, &author, &ev, plain) {
            Applied::Created(id) => {
                self.group_hlc_seen(conv, ev.clock, now_ms);
                if let Some(m) = self
                    .group_msgs
                    .get_mut(&key)
                    .and_then(|log| log.iter_mut().find(|m| m.id == id))
                {
                    m.automated = true;
                }
                Ok(Some((id, service.to_vec())))
            }
            Applied::Refused(why) => Err(why),
            _ => Ok(None),
        }
    }

    /// The endpoint leaves (ids) this device holds for a service or bridge member of a Room.
    pub(super) fn group_scope_endpoints_of(&self, conv: &[u8], target: &Principal) -> Vec<Vec<u8>> {
        self.group_scope_members
            .get(&h(conv))
            .into_iter()
            .flatten()
            .filter(|(_, r)| r.kind == target.kind && r.principal == h(&target.id))
            .filter_map(|(d, _)| unhex(d).ok())
            .collect()
    }

    fn group_scope_record(
        &mut self,
        conv: &[u8],
        target: &Principal,
        bound: &[(Vec<u8>, Vec<u8>)],
    ) {
        let dir = self.group_scope_members.entry(h(conv)).or_default();
        for (d, pk) in bound {
            dir.insert(
                h(d),
                GroupScopeEndpointRec {
                    kind: target.kind,
                    principal: h(&target.id),
                    pk: h(pk),
                },
            );
        }
    }

    /// Admit service (`object` 1) or bridge (2) `id` with one KeyPackage per endpoint (ADR-0309 slice 1). The Commit
    /// goes to the people's devices as usual; once it is accepted the Welcome is handed out as
    /// [`GroupEvent::ScopeMemberWelcome`], because the route to an endpoint is not built yet (slice 3).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn group_admit_scope(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        object: u8,
        id: &[u8],
        key_packages: &[Vec<u8>],
        routes: &[Vec<u8>],
        rep: &mut GroupReply,
    ) -> R<String> {
        let kind =
            principal_of(u64::from(object)).ok_or(GroupError("principal_kind_unsupported"))?;
        let g = self.group_state(conv)?;
        let who = Principal {
            kind,
            id: id.to_vec(),
        };
        if g.member(&who).is_some() {
            return err("already_member");
        }
        let eps = key_packages
            .iter()
            .map(|k| mls(ctx.engine.key_package_endpoint(k)))
            .collect::<R<Vec<_>>>()?;
        let bound = self.group_bind_scope(conv, kind, id, &eps)?;
        // A queue serves one MLS group of people's devices (ADR-0420); it has no place for an endpoint yet.
        if g.queue_home().is_some() {
            return err("room_uses_queue");
        }
        // Each endpoint's route, signed with the key its head lists (ADR-0445). None at all: the Welcome is only
        // reported, and whoever added the service carries it there.
        if !routes.is_empty() {
            let mut routed = BTreeSet::new();
            for r in routes {
                let dev = cg::envelope_signer(r).ok_or(GroupError("malformed"))?;
                let pk = bound
                    .iter()
                    .find(|(d, _)| d[..] == dev[..])
                    .map(|(_, pk)| pk)
                    .ok_or(GroupError("endpoint_unbound"))?;
                RouteRecord::open(r, &dev, pk, ctx.now_ms / 1000)?;
                routed.insert(dev.to_vec());
            }
            if routed.len() != bound.len() || routes.len() != bound.len() {
                return err("route_missing");
            }
        }
        // This device admits, so its own leaf cap applies too (ADR-0324 rule 3).
        let cap = product_leaf_cap(ctx.large_rooms, g.queue_home().is_some());
        if !leaves_fit(
            &*ctx.engine,
            &self.group_mls_id(conv)?,
            key_packages.len(),
            Some(cap),
        )? {
            return err("group_full");
        }
        let args = m(vec![
            (0, p_val(&who)),
            (1, Value::Bytes(rand16(ctx.rng))),
            // no roles: key 2 is absent (an empty role list is not a valid wire value)
            (3, Value::Uint(2)),
        ]);
        let body = intent_body(&g, &rand16(ctx.rng), op::MEMBER_ADMIT, 1, args);
        let intent_id = self.group_prepare_intent(
            ctx,
            &body,
            &CommitPlan::Add(key_packages.to_vec()),
            &ctx.my_account.clone(),
            None,
        )?;
        let my_dev = ctx.engine.device_id().to_vec();
        rep.out.extend(self.group_commit_wires(
            conv,
            &my_dev,
            &intent_id,
            &my_dev,
            vec![],
            ctx.now_ms / 1000,
        )?);
        // forget admits whose Commit no longer runs (superseded or abandoned) before recording this one
        let live: BTreeSet<String> = self
            .group_journal
            .iter()
            .filter(|(_, e)| !e.state.is_terminal())
            .map(|(k, _)| k.clone())
            .collect();
        self.group_scope_pending.retain(|k, _| live.contains(k));
        self.group_scope_pending.insert(
            intent_id.clone(),
            GroupScopePending {
                conversation_id: h(conv),
                kind,
                principal: h(id),
                endpoints: bound.iter().map(|(d, pk)| (h(d), h(pk))).collect(),
                routes: routes.iter().map(|r| h(r)).collect(),
                install: None,
            },
        );
        rep.events.push(GroupEvent::CommitPrepared {
            intent_id: intent_id.clone(),
        });
        Ok(intent_id)
    }

    /// Remove service or bridge `id` and every endpoint leaf this Room holds for it (`room.remove_member`).
    pub(super) fn group_remove_scope(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        object: u8,
        id: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let kind =
            principal_of(u64::from(object)).ok_or(GroupError("principal_kind_unsupported"))?;
        let g = self.group_state(conv)?;
        let who = Principal {
            kind,
            id: id.to_vec(),
        };
        let inc = g
            .member(&who)
            .ok_or(GroupError("not_a_member"))?
            .incarnation
            .clone();
        let devs = self.group_scope_endpoints_of(conv, &who);
        // One whose every endpoint was withdrawn holds no leaf any more: only the roster changes.
        let plan = if devs.is_empty() {
            CommitPlan::Update
        } else {
            CommitPlan::Remove(devs)
        };
        let body = intent_body(
            &g,
            &rand16(ctx.rng),
            op::MEMBER_REMOVE,
            1,
            target_args(&who, &inc),
        );
        let intent_id =
            self.group_prepare_intent(ctx, &body, &plan, &ctx.my_account.clone(), None)?;
        let my_dev = ctx.engine.device_id().to_vec();
        rep.out.extend(self.group_commit_wires(
            conv,
            &my_dev,
            &intent_id,
            &my_dev,
            vec![],
            ctx.now_ms / 1000,
        )?);
        rep.events.push(GroupEvent::CommitPrepared { intent_id });
        Ok(())
    }

    /// What a newcomer to `g` needs to check its bots (ADR-0447): the heads and installations of the services that are
    /// members, in the order held, and the route of each of their endpoints. Only installations that stand: one whose maker
    /// left would stand again for a newcomer once they came back (ADR-0463). `None` for a group without a bot.
    pub(in crate::groups) fn group_bot_evidence(&self, g: &GroupState) -> Option<cg::BotEvidence> {
        let members: Vec<&[u8]> = (g.membership.iter())
            .filter(|m| m.principal.kind == PRINCIPAL_SERVICE)
            .map(|m| m.principal.id.as_slice())
            .collect();
        if members.is_empty() {
            return None;
        }
        let key = h(&g.conversation_id);
        let standing = self.scope_standing_records(g);
        let records = (self.group_scope_log.get(&key).into_iter().flatten())
            .filter(|r| r.kind != super::scope::K_INSTALLATION || standing.contains(&r.signed))
            .filter_map(|r| {
                let signed = unhex(&r.signed).ok()?;
                super::scope::record_service(r.kind, r.object, &signed)
                    .is_some_and(|id| members.contains(&id.as_slice()))
                    .then_some((r.kind, r.object, signed))
            })
            .collect();
        let routes = (self.group_scope_members.get(&key).into_iter().flatten())
            .filter_map(|(device, _)| {
                let peer = self.group_carriage.peer(&key, &unhex(device).ok()?)?;
                unhex(&peer.record).ok()
            })
            .collect();
        Some(cg::BotEvidence { records, routes })
    }

    /// The leaves of a Welcome into `g`, the bots' proven by their heads and set apart from the people's (ADR-0447).
    /// With `bots`, their heads are read first; without, those already held serve. A leaf no head proves stays with the
    /// people's and fails there.
    pub(in crate::groups) fn group_bots_check(
        &mut self,
        g: &GroupState,
        eps: &[Endpoint],
        bots: Option<&cg::BotEvidence>,
        room: &str,
        now_ms: u64,
    ) -> R<(Vec<Endpoint>, BotLeaves)> {
        let conv = g.conversation_id.clone();
        if let Some(bots) = bots {
            self.group_scope_log.remove(&h(&conv));
            self.group_scope_members.remove(&h(&conv));
            self.group_bot_records(&conv, bots, K_CONTROL_HEAD, room, now_ms);
        }
        let mut people = eps.to_vec();
        let mut leaves = vec![];
        for m in g
            .membership
            .iter()
            .filter(|m| m.principal.kind == PRINCIPAL_SERVICE)
        {
            // A bot whose endpoints were all withdrawn has no leaf; one without a head here proves none.
            let Ok(head) = self.scope_head_endpoints(&conv, m.principal.kind, &m.principal.id)
            else {
                continue;
            };
            let (its, rest): (Vec<_>, Vec<_>) = people
                .into_iter()
                .partition(|e| head.contains_key(&e.device));
            people = rest;
            if its.is_empty() {
                continue;
            }
            let bound = self.group_bind_scope(&conv, m.principal.kind, &m.principal.id, &its)?;
            leaves.push((m.principal.clone(), bound));
        }
        Ok((people, leaves))
    }

    /// Once the group is joined: record the bots' leaves, the installations that let them post and where they are.
    pub(in crate::groups) fn group_bots_record(
        &mut self,
        conv: &[u8],
        leaves: &[(Principal, ScopeBound)],
        bots: Option<&cg::BotEvidence>,
        room: &str,
        now_ms: u64,
    ) -> R<()> {
        for (who, bound) in leaves {
            self.group_scope_record(conv, who, bound);
        }
        let Some(bots) = bots else {
            return Ok(());
        };
        self.group_bot_records(conv, bots, K_INSTALLATION, room, now_ms);
        for record in &bots.routes {
            let Some(device) = cg::envelope_signer(record) else {
                continue;
            };
            let Some((_, pk)) =
                (leaves.iter().flat_map(|(_, b)| b)).find(|(d, _)| d.as_slice() == device)
            else {
                continue;
            };
            if let Ok(rec) = RouteRecord::open(record, &device, pk, now_ms / 1000) {
                self.group_carriage
                    .learn_endpoint(&h(conv), &device, &rec, record, pk)?;
            }
        }
        Ok(())
    }

    /// Take the records of one kind a Welcome brought, each through the check a record from the group passes. One that
    /// fails it is left out.
    fn group_bot_records(
        &mut self,
        conv: &[u8],
        bots: &cg::BotEvidence,
        kind: u64,
        room: &str,
        now_ms: u64,
    ) {
        let mut accounts = crate::room_control::known_accounts(self);
        accounts.extend(crate::room_control::pinned_accounts(self, room));
        for (k, object, signed) in &bots.records {
            if *k != kind || *object != OBJECT_SERVICE {
                continue;
            }
            self.group_scope_take(conv, kind, *object, signed, &accounts, now_ms);
        }
    }

    /// Whether a withdrawn bot endpoint is waiting to be seen or taken out.
    pub(in crate::groups) fn group_scope_due(&self, now_ms: u64) -> bool {
        self.group_scope_members.iter().any(|(key, dir)| {
            let Ok(conv) = un(key) else { return false };
            dir.iter().any(|(device, r)| {
                let (Ok(service), Ok(endpoint)) = (un(&r.principal), un(device)) else {
                    return false;
                };
                if r.kind != PRINCIPAL_SERVICE
                    || self.group_scope_gone(&conv, &service, &endpoint).is_none()
                {
                    return false;
                }
                let since = (self.group_scope_withdrawn.get(key)).and_then(|d| d.get(device));
                let wait = self
                    .group_state(&conv)
                    .map_or(0, |g| g.policy.sequencing_timeout.saturating_mul(1000));
                since.is_none_or(|t| t.saturating_add(wait) <= now_ms)
            })
        })
    }

    /// Take out the leaf of a bot endpoint that its head no longer allows (ADR-0447; ADR-0309 slice 2, ADR-0129). It
    /// needs no capability. The coordinator commits at once, any other member once the Room's `sequencing_timeout` has
    /// passed since this device saw it. A Room where the step fails is left as it was and tried again.
    pub(in crate::groups) fn group_scope_step(
        &mut self,
        ctx: &mut GroupCtx<'_>,
    ) -> R<Vec<GroupReply>> {
        let mut all = vec![];
        let me = ctx.engine.device_id().to_vec();
        let mut seen: BTreeMap<String, BTreeMap<String, u64>> = BTreeMap::new();
        let mut due = vec![];
        for (key, dir) in &self.group_scope_members {
            let conv = un(key)?;
            let Ok(g) = self.group_state(&conv) else {
                continue;
            };
            let first = g.coordinator_succession.first() == Some(&me);
            let busy = self.group_busy(key);
            let wait = if first {
                0
            } else {
                g.policy.sequencing_timeout.saturating_mul(1000)
            };
            for (device, r) in dir {
                if r.kind != PRINCIPAL_SERVICE {
                    continue;
                }
                let (service, endpoint) = (un(&r.principal)?, un(device)?);
                let Some(head) = self.group_scope_gone(&conv, &service, &endpoint) else {
                    continue;
                };
                let since = (self.group_scope_withdrawn.get(key))
                    .and_then(|d| d.get(device))
                    .copied()
                    .unwrap_or(ctx.now_ms);
                seen.entry(key.clone())
                    .or_default()
                    .insert(device.clone(), since);
                if since.saturating_add(wait) <= ctx.now_ms && !busy {
                    due.push((conv.clone(), service, endpoint, head));
                }
            }
        }
        self.group_scope_withdrawn = seen;
        for (conv, service, endpoint, head) in due {
            let mut trial = self.clone();
            let snapshot = zeroize::Zeroizing::new(ctx.engine.snapshot());
            let mut rep = GroupReply::default();
            let done = (trial
                .group_scope_withdraw(ctx, &conv, &service, &endpoint, head, &mut rep))
            .and_then(|()| trial.carry_outbox_add(&rep, ctx.now_ms / 1000));
            match done {
                Ok(()) => {
                    *self = trial;
                    all.push(rep);
                }
                // Another Commit is open, or the Room changed under it: the next step tries again.
                Err(_) => mls(ctx.engine.restore_snapshot(&snapshot))?,
            }
        }
        Ok(all)
    }

    fn group_scope_withdraw(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        service: &[u8],
        endpoint: &[u8],
        (version, hash): (u64, [u8; 32]),
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_state(conv)?;
        let who = Principal {
            kind: PRINCIPAL_SERVICE,
            id: service.to_vec(),
        };
        let inc = g
            .member(&who)
            .ok_or(GroupError("target_not_member"))?
            .incarnation
            .clone();
        let body = build_intent_body(
            &g,
            &rand16(ctx.rng),
            op::DEVICE_REMOVE_REVOKED,
            4,
            m(vec![
                (0, p_val(&who)),
                (1, Value::Bytes(inc)),
                (2, Value::Bytes(endpoint.to_vec())),
                (3, Value::Uint(version)),
            ]),
            Some(hash),
        );
        self.group_scope_say_head(ctx, conv, &hash, rep)?;
        // To the people only: by the time it is sent, the endpoint may hold no leaf to read it with.
        rep.out.retain(
            |o| !matches!(&o.to, Target::Device { device, .. } if device.as_slice() == endpoint),
        );
        let plan = CommitPlan::Remove(vec![endpoint.to_vec()]);
        let id = self.group_prepare_intent(ctx, &body, &plan, &ctx.my_account.clone(), None)?;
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

    /// An accepted Commit took one endpoint's leaf out: drop it from the directory. The service stays a member until
    /// somebody who may removes it.
    pub(super) fn group_scope_endpoint_gone(
        &mut self,
        conv: &[u8],
        endpoint: &[u8],
        rep: &mut GroupReply,
    ) {
        let (key, device) = (h(conv), h(endpoint));
        self.group_carriage.outbox.retain(|item| {
            !matches!((&item.to, &*item.wire),
                (OutTarget::Device { device: d, .. }, GroupWire::App { conversation_id, .. })
                    if d == &device && conversation_id == &key)
        });
        if let Some(d) = self.group_scope_members.get_mut(&key) {
            d.remove(&device);
            if d.is_empty() {
                self.group_scope_members.remove(&key);
            }
        }
        rep.events.push(GroupEvent::ScopeChanged {
            conversation_id: conv.to_vec(),
        });
    }

    /// This device's own service or bridge admit was accepted: record its endpoint leaves and hand out the Welcome.
    pub(super) fn group_scope_accepted(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        intent_id: &str,
        welcome: Option<&str>,
        after: &GroupState,
        rep: &mut GroupReply,
    ) -> R<()> {
        let now_s = ctx.now_ms / 1000;
        let Some(p) = self.group_scope_pending.remove(intent_id) else {
            return Ok(());
        };
        let conv = un(&p.conversation_id)?;
        let who = Principal {
            kind: p.kind,
            id: un(&p.principal)?,
        };
        let bound = p
            .endpoints
            .iter()
            .map(|(d, pk)| Ok((un(d)?, un(pk)?)))
            .collect::<R<Vec<_>>>()?;
        self.group_scope_record(&conv, &who, &bound);
        let welcome = un(welcome.ok_or(GroupError("record_corrupt"))?)?;
        for r in &p.routes {
            let record = un(r)?;
            let dev = cg::envelope_signer(&record).ok_or(GroupError("record_corrupt"))?;
            let Some((_, pk)) = bound.iter().find(|(d, _)| d[..] == dev[..]) else {
                return err("record_corrupt");
            };
            // A route that ended while the Commit waited is not kept; the Welcome then has no way to the endpoint.
            let Ok(rec) = RouteRecord::open(&record, &dev, pk, now_s) else {
                continue;
            };
            self.group_carriage
                .learn_endpoint(&h(&conv), &dev, &rec, &record, pk)?;
            let directory = self
                .group_dir(&conv)
                .into_iter()
                .map(|(d, r)| (d, r.account, r.pk))
                .collect();
            rep.out.push(Outbound {
                to: Target::Device {
                    account: who.id.clone(),
                    device: dev.to_vec(),
                },
                wire: std::sync::Arc::new(GroupWire::ScopeWelcome {
                    conversation_id: h(&conv),
                    welcome: h(&welcome),
                    state: h(&after.encode()),
                    directory,
                }),
            });
        }
        if let Some(bot) = &p.install {
            self.group_bot_install(ctx, &conv, &who, bot, rep);
        }
        rep.events.push(GroupEvent::ScopeMemberWelcome {
            conversation_id: conv.clone(),
            object: if p.kind == PRINCIPAL_SERVICE { 1 } else { 2 },
            id: who.id,
            welcome,
            state: after.encode(),
        });
        rep.events.push(GroupEvent::ScopeChanged {
            conversation_id: conv,
        });
        Ok(())
    }

    /// A received Commit whose intent admits a service or bridge: its added leaves proven against that object's head.
    /// `None` when the intent admits no service or bridge.
    pub(super) fn group_scope_commit_bind(
        &self,
        conv: &[u8],
        intent: &Intent,
        ci: &CommitInfo,
    ) -> Option<R<(Principal, ScopeBound)>> {
        if intent.operation != op::MEMBER_ADMIT {
            return None;
        }
        let target = match super::super::target_of(&intent.args) {
            Ok((t, _)) if t.kind == PRINCIPAL_ACCOUNT => return None,
            Ok((t, _)) => t,
            Err(e) => return Some(Err(e)),
        };
        Some(
            self.group_bind_scope(conv, target.kind, &target.id, &ci.added)
                .map(|b| (target, b)),
        )
    }

    /// Record the endpoint leaves of a service or bridge a received Commit admitted.
    pub(super) fn group_scope_admitted(
        &mut self,
        conv: &[u8],
        admitted: Option<&(Principal, ScopeBound)>,
        after: &GroupState,
        rep: &mut GroupReply,
    ) {
        if let Some((who, bound)) = admitted
            && after.member(who).is_some()
        {
            self.group_scope_record(conv, who, bound);
            rep.events.push(GroupEvent::ScopeChanged {
                conversation_id: conv.to_vec(),
            });
        }
    }

    /// A service or bridge left the roster: drop its endpoint leaves from the directory.
    pub(super) fn group_scope_forget(
        &mut self,
        conv: &[u8],
        who: &Principal,
        rep: &mut GroupReply,
    ) {
        let gone: BTreeSet<Vec<u8>> = self
            .group_scope_endpoints_of(conv, who)
            .into_iter()
            .collect();
        // As for a removed person: its route stays long enough for the removal Commit, and nothing else goes to it.
        self.group_carriage.outbox.retain(|item| {
            !matches!((&item.to, &*item.wire),
                (OutTarget::Device { device, .. }, GroupWire::App { conversation_id, .. })
                    if conversation_id == &h(conv) && unhex(device).is_ok_and(|d| gone.contains(&d)))
        });
        if let Some(d) = self.group_scope_members.get_mut(&h(conv)) {
            d.retain(|_, r| !(r.kind == who.kind && r.principal == h(&who.id)));
            if d.is_empty() {
                self.group_scope_members.remove(&h(conv));
            }
        }
        rep.events.push(GroupEvent::ScopeMemberRemoved {
            conversation_id: conv.to_vec(),
            object: if who.kind == PRINCIPAL_SERVICE { 1 } else { 2 },
            id: who.id.clone(),
        });
    }

    /// Whether every endpoint leaf of the Room is still usable under the head the Room holds (ADR-0309 rule 9). One
    /// that was revoked, quarantined or dropped from the head stops all sending until a Commit removes it.
    pub(super) fn group_scope_send_ok(&self, conv: &[u8]) -> bool {
        let Some(dir) = self.group_scope_members.get(&h(conv)) else {
            return true;
        };
        dir.iter().all(|(d, r)| {
            let (Ok(d), Ok(id)) = (unhex(d), unhex(&r.principal)) else {
                return false;
            };
            self.scope_head_endpoints(conv, r.kind, &id)
                .ok()
                .and_then(|head| head.get(&d).map(|e| e.usable && h(&e.key) == r.pk))
                .unwrap_or(false)
        })
    }

    /// The Room's services and bridges as members, for the Room page.
    pub(super) fn group_automated_view(&self, g: &GroupState) -> Vec<AutomatedMemberView> {
        g.membership
            .iter()
            .filter(|m| m.principal.kind != PRINCIPAL_ACCOUNT)
            .map(|m| AutomatedMemberView {
                kind: if m.principal.kind == PRINCIPAL_SERVICE {
                    "service"
                } else {
                    "bridge"
                },
                id: h(&m.principal.id),
                endpoints: self
                    .group_scope_endpoints_of(&g.conversation_id, &m.principal)
                    .len(),
            })
            .collect()
    }
}
