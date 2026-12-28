// SPDX-License-Identifier: MPL-2.0
//! Services and bridges as Room members (ADR-0309 slice 1). Engineering builds only (`scope-engines`, ADR-0268).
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

use super::scope::principal_of;
use super::*;
use crate::groups::endpoint::endpoint_leaf_attested;
use crate::groups::mls::{CommitInfo, Endpoint};
use crate::groups::{PRINCIPAL_ACCOUNT, PRINCIPAL_SERVICE};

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
    pub(super) fn group_admit_scope(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        object: u8,
        id: &[u8],
        key_packages: &[Vec<u8>],
        rep: &mut GroupReply,
    ) -> R<()> {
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
        // This device admits, so its own leaf cap applies too (ADR-0324 rule 3).
        let cap = product_leaf_cap(
            ctx.large_rooms,
            self.group_state(conv)?.queue_home().is_some(),
        );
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
        rep.out
            .extend(self.group_commit_wires(conv, &my_dev, &intent_id, &my_dev, vec![])?);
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
            },
        );
        rep.events.push(GroupEvent::CommitPrepared { intent_id });
        Ok(())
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
        if devs.is_empty() {
            return err("unknown_member_devices");
        }
        let body = intent_body(
            &g,
            &rand16(ctx.rng),
            op::MEMBER_REMOVE,
            1,
            target_args(&who, &inc),
        );
        let intent_id = self.group_prepare_intent(
            ctx,
            &body,
            &CommitPlan::Remove(devs),
            &ctx.my_account.clone(),
            None,
        )?;
        let my_dev = ctx.engine.device_id().to_vec();
        rep.out
            .extend(self.group_commit_wires(conv, &my_dev, &intent_id, &my_dev, vec![])?);
        rep.events.push(GroupEvent::CommitPrepared { intent_id });
        Ok(())
    }

    /// This device's own service or bridge admit was accepted: record its endpoint leaves and hand out the Welcome.
    pub(super) fn group_scope_accepted(
        &mut self,
        intent_id: &str,
        welcome: Option<&str>,
        after: &GroupState,
        rep: &mut GroupReply,
    ) -> R<()> {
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
