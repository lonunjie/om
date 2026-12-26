// SPDX-License-Identifier: MPL-2.0
//! Group links (ADR-0373), the introduction service side: the descriptor and rotating tickets of the links this device
//! answers, and the requests of this person to join through somebody else's link. What a request means for the group is
//! decided in `groups/flow/links.rs`.

use super::address::{ADDRESS_RENEW_BEFORE_MS, ADDRESS_TICKET_USES};
use super::*;
use crate::groups::carry::CarryEnv;
use crate::groups::flow::{GroupInviteRec, InviteState, LinkAsk, MAX_LINK_ASKS};
use crate::groups::link;

const MINUTE_MS: u64 = 60 * 1000;
/// A spent ticket is replaced at most this often: the bound on what a flood costs the Home.
const REUSE_ROTATE_MS: u64 = 10 * MINUTE_MS;
/// How long after a request the next service is asked: first soon, then once a day.
const ASK_FIRST_MS: u64 = HOUR_MS;
/// When a service had no ticket or could not be reached, and how often that short wait is used.
const ASK_SOON_MS: u64 = 15 * MINUTE_MS;
const ASK_SOON_TIMES: u32 = 8;
/// Requests of one person for one link.
const MAX_ASKS_PER_LINK: u32 = 16;
/// Attempts without an answer before a service counts as out of reach.
const GIVE_UP_AFTER: u32 = 4;

/// How one turn of asking ended.
enum Turn {
    /// The request is with a service.
    Asked,
    /// No ticket, or no usable answer: the next one soon.
    Missed,
    /// The link's first service does not know it.
    Ended,
}

/// The operation id under which the record of a link is kept.
pub(crate) fn link_op(join_ref: &str) -> String {
    format!("group-link:{join_ref}")
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// Open, renew and close what this device publishes for its links, and ask on for this person's requests. Runs after
    /// every transition, like the addresses.
    pub(super) fn maintain_group_links(&mut self) {
        let now = self.now_ms;
        let app = &self.st.app;
        let answered = |join_ref: &str| {
            (app.group_links.get(join_ref)).is_some_and(|l| {
                l.live && l.expires_s > now / 1000 && matches!(l.seed(), Ok(Some(_)))
            })
        };
        let gone: Vec<OperationId> = (app.invites.values())
            .filter(|i| i.group_link.as_deref().is_some_and(|r| !answered(r)))
            .map(|i| i.operation_id.clone())
            .collect();
        let wanted: Vec<Hex> = (app.group_links.keys())
            .filter(|r| answered(r))
            .cloned()
            .collect();
        for op in gone {
            // The requests that still wait there are nobody's any more: the record and its keys go at once.
            let revoke = self.rand_id("group-link-end");
            let _ = self.revoke_invite(&revoke, &op);
            // What was not published yet never is.
            (self.st.app.outbox).retain(
                |e| !matches!(&e.purpose, Purpose::PutInvite { operation_id } if *operation_id == op),
            );
            if let Some(i) = self.st.app.invites.remove(&op) {
                self.st.app.cursors.remove(&i.mailbox);
            }
        }
        for join_ref in wanted {
            self.maintain_group_link(&join_ref);
        }
        self.ask_through_links();
    }

    fn maintain_group_link(&mut self, join_ref: &str) {
        let now = self.now_ms;
        let op = link_op(join_ref);
        let Some(l) = self.st.app.group_links.get(join_ref).cloned() else {
            return;
        };
        let end_ms = l.expires_s.saturating_mul(1000);
        let rec = self.st.app.invites.get(&op).cloned();
        let due = rec.as_ref().is_none_or(|i| {
            (i.expires_at.saturating_sub(now) < ADDRESS_RENEW_BEFORE_MS && i.expires_at < end_ms)
                || (i.ticket_uses >= ADDRESS_TICKET_USES
                    && now.saturating_sub(i.ticket_opened_ms) >= REUSE_ROTATE_MS)
        });
        // One publication at a time: a Home that cannot be reached is not given a second ticket meanwhile.
        if !due
            || self.group_link_pending(
                |p| matches!(p, Purpose::PutInvite { operation_id } if *operation_id == op),
            )
        {
            return;
        }
        let (Ok(Some(seed)), Some(me), Ok(raw_ref)) =
            (l.seed(), l.servers.get(l.place), hb(join_ref))
        else {
            return;
        };
        let Ok(signer) = link::signer(&seed, &raw_ref) else {
            return;
        };
        let intro_pk = signer.public();
        let id = link::descriptor_id(&intro::key_digest(&intro_pk), &me.service, l.place);
        let mut rec = rec.unwrap_or_else(|| {
            let ikm = zeroize::Zeroizing::new(arr32(self.rng));
            let (seed, pk) = hpke::derive_key_pair(&*ikm);
            let seed = zeroize::Zeroizing::new(seed);
            InviteRec {
                auto_accept_until_ms: 0,
                operation_id: op.clone(),
                invite_id: hex(&id),
                link: String::new(),
                expires_at: 0,
                mailbox: hex(&id),
                request_seed: hex(&*seed).into(),
                request_digest: hex(&request_key_digest(&pk)),
                intro_pk: hex(&intro_pk),
                intro_service: Some(me.service.clone()),
                revoked: false,
                used: false,
                address: None,
                group_link: Some(join_ref.to_string()),
                card: false,
                ticket_id: None,
                previous_ticket: None,
                ticket_uses: 0,
                ticket_opened_ms: 0,
                previous_request_seed: None,
                previous_request_digest: None,
                previous_expires_at: 0,
            }
        });
        // The descriptor says nothing but where to ask: no name of the person, no name of the group.
        let Some(call) = self.open_rotating_ticket(
            &mut rec,
            &signer,
            "",
            None,
            intro::LINK_PAYLOAD_LIMIT_BYTES,
            end_ms,
        ) else {
            return;
        };
        self.st.app.invites.insert(op.clone(), rec);
        self.enqueue(call, Purpose::PutInvite { operation_id: op });
    }

    fn group_link_pending(&self, is: impl Fn(&Purpose) -> bool) -> bool {
        self.st.app.outbox.iter().any(|e| is(&e.purpose))
    }

    /// The Home refused a link's ticket: another one is tried when a spent ticket would be replaced.
    pub(super) fn group_link_put_refused(&mut self, op: &str) {
        if let Some(i) = self.st.app.invites.get_mut(op)
            && i.group_link.is_some()
        {
            i.ticket_uses = ADDRESS_TICKET_USES;
        }
    }

    /// A request that came out of a link's mailbox, opened: kept until the group part looks at it.
    pub(super) fn group_link_asked(&mut self, join_ref: &str, request: &V, label: &str) {
        let request = hex(&cbor::encode(request));
        let waiting = &mut self.st.app.group_link_in;
        if waiting.len() >= MAX_LINK_ASKS || waiting.iter().any(|a| a.request == request) {
            return;
        }
        waiting.push(LinkAsk {
            join_ref: join_ref.to_string(),
            request,
            name: sanitize_label(label),
            since_ms: self.now_ms,
            next_ms: self.now_ms,
            wants: vec![],
        });
    }

    // ---- this person asks ------------------------------------------------------------------------------------------

    fn ask_through_links(&mut self) {
        let now = self.now_ms;
        // A request that was withdrawn or is over does not leave any more.
        let invites = &self.st.app.group_invites;
        let open = |id: &String| {
            (invites.get(id)).is_some_and(|i| i.link.is_some() && i.state == InviteState::Accepted)
        };
        self.st.app.outbox.retain(|e| match &e.purpose {
            Purpose::ResolveGroupLink { invite_id, .. }
            | Purpose::DepositGroupLink { invite_id } => open(invite_id),
            _ => true,
        });
        let due: Vec<GroupInviteRec> = (self.st.app.group_invites.values())
            .filter(|i| {
                i.state == InviteState::Accepted
                    && (i.link.as_ref())
                        .is_some_and(|l| l.next_ms <= now && l.asks < MAX_ASKS_PER_LINK)
            })
            .cloned()
            .collect();
        for inv in due {
            let l = inv.link.as_ref().expect("filtered");
            if l.expires_s <= now / 1000 {
                self.st.app.group_link_over(&inv.id, true);
                continue;
            }
            let busy = |p: &Purpose| {
                matches!(p, Purpose::ResolveGroupLink { invite_id, .. }
                    | Purpose::DepositGroupLink { invite_id } if *invite_id == inv.id)
            };
            if !self.group_link_pending(busy) {
                // The maker's service first, every time: it knows whether the link is over.
                self.ask_link_service(&inv, 0);
            }
        }
    }

    fn ask_link_service(&mut self, inv: &GroupInviteRec, at: usize) {
        let Some(l) = &inv.link else { return };
        let (Some(service), Ok(digest)) = (l.services.get(at), h32(&l.key_digest)) else {
            return;
        };
        self.enqueue(
            NetCall::GetInvite {
                invite_id: link::descriptor_id(&digest, service, at).to_vec(),
                service: Some(service.clone()),
            },
            Purpose::ResolveGroupLink {
                invite_id: inv.id.clone(),
                at: at as u32,
            },
        );
    }

    /// The service `at` gave no usable answer. If it is only the maker's that is out of reach, the service whose turn it
    /// is is asked all the same: the admins who help are there for that.
    fn group_link_missed(&mut self, id: &str, at: u32) {
        let next = (self.st.app.group_invites.get(id))
            .filter(|i| i.state == InviteState::Accepted)
            .and_then(|i| Some((i.clone(), i.link.as_ref()?.next_service())));
        match next {
            Some((inv, turn)) if at == 0 && turn != 0 => self.ask_link_service(&inv, turn),
            _ => self.group_link_turn(id, Turn::Missed),
        }
    }

    fn group_link_turn(&mut self, id: &str, how: Turn) {
        let now = self.now_ms;
        let Some(l) = (self.st.app.group_invites.get_mut(id)).and_then(|i| i.link.as_mut()) else {
            return;
        };
        let wait = match how {
            Turn::Ended => {
                self.st.app.group_link_over(id, true);
                return;
            }
            Turn::Asked => {
                l.asks = l.asks.saturating_add(1);
                if l.asks == 1 { ASK_FIRST_MS } else { DAY_MS }
            }
            Turn::Missed if l.turn < ASK_SOON_TIMES => ASK_SOON_MS,
            Turn::Missed => DAY_MS,
        };
        l.turn = l.turn.saturating_add(1);
        l.next_ms = now.saturating_add(wait);
    }

    /// The outbox entry `pos` made no progress: after a few attempts a link's service counts as out of reach. `true` if
    /// the entry is done with.
    pub(super) fn group_link_gave_up(&mut self, pos: usize) -> bool {
        let Some(e) = self.st.app.outbox.get(pos) else {
            return false;
        };
        let (id, resolving) = match &e.purpose {
            Purpose::ResolveGroupLink { invite_id, at } => (invite_id.clone(), Some(*at)),
            Purpose::DepositGroupLink { invite_id } => (invite_id.clone(), None),
            _ => return false,
        };
        if e.fails < GIVE_UP_AFTER {
            return false;
        }
        self.st.app.outbox.remove(pos);
        match resolving {
            Some(at) => self.group_link_missed(&id, at),
            // It may have arrived.
            None => self.group_link_turn(&id, Turn::Asked),
        }
        true
    }

    pub(super) fn group_link_refused(&mut self, purpose: &Purpose, reason: RejectReason) -> bool {
        match purpose {
            Purpose::ResolveGroupLink { invite_id, at: 0 } if reason == RejectReason::NotFound => {
                self.group_link_turn(invite_id, Turn::Ended);
            }
            Purpose::ResolveGroupLink { invite_id, at } => self.group_link_missed(invite_id, *at),
            Purpose::DepositGroupLink { invite_id } => {
                self.group_link_turn(invite_id, Turn::Missed);
            }
            _ => return false,
        }
        true
    }

    pub(super) fn group_link_deposited(&mut self, id: &str) {
        self.group_link_turn(id, Turn::Asked);
    }

    /// A service answered with the link's descriptor and ticket: ask there, or at the service whose turn it is.
    pub(super) fn on_group_link_resolved(&mut self, id: &str, at: u32, record: &[u8]) {
        let Some(inv) = (self.st.app.group_invites.get(id).cloned())
            .filter(|i| i.state == InviteState::Accepted)
        else {
            return; // withdrawn, or let in meanwhile
        };
        let Some(l) = &inv.link else { return };
        let turn = l.next_service();
        let sent = self.read_link_record(&inv, at as usize, record);
        match sent {
            Ok(_) if at == 0 && turn != 0 => self.ask_link_service(&inv, turn),
            Ok(found) => match self.send_link_request(&inv, found) {
                Some(call) => {
                    self.enqueue(
                        call,
                        Purpose::DepositGroupLink {
                            invite_id: id.to_string(),
                        },
                    );
                }
                None => self.group_link_turn(id, Turn::Missed),
            },
            Err(_) => self.group_link_missed(id, at),
        }
    }

    fn read_link_record(
        &self,
        inv: &GroupInviteRec,
        at: usize,
        record: &[u8],
    ) -> Result<IntroRecord, RejectReason> {
        let bad = RejectReason::IntegrityFailure;
        let l = inv.link.as_ref().ok_or(bad)?;
        let service = l.services.get(at).ok_or(bad)?;
        let digest = h32(&l.key_digest).map_err(|_| bad)?;
        let id = link::descriptor_id(&digest, service, at);
        let found = read_intro_record(record, &digest, &id, self.now_s())?;
        if found.ticket.ticket_id[..8] != id[..8] || found.desc.intro_service != *service {
            return Err(bad);
        }
        Ok(found)
    }

    fn send_link_request(&mut self, inv: &GroupInviteRec, to: IntroRecord) -> Option<NetCall> {
        let now_s = self.now_s();
        // One intro identity for each request to join, unlinkable to any other of this person.
        let my_signer = self.intro_signer(&h16(&inv.id).ok()?).ok()?;
        let my_intro_pk = my_signer.public();
        let label = self.st.app.label.clone();
        let mut app = self.st.app.clone();
        let device = self.st.device.as_ref()?;
        let mut env = CarryEnv {
            signer: &device.signer,
            device_id: device.device_id,
            account_id: device.account_id,
            rng: &mut *self.rng,
            offers: &mut *self.room_offers,
            now_s,
        };
        let (request, route, reply_key) = app.carry_link_request(&mut env, inv).ok()?;
        let extension = cbor::decode(&request.encode().ok()?).ok()?;
        self.st.app = app; // the route it minted
        let ticket = to.ticket.ticket_id;
        let rk = request_key_digest(&to.request_key);
        let sender_descriptor = intro::sign_intro(
            &my_signer,
            intro::LBL_DESCRIPTOR_SIG,
            intro::descriptor_body(
                &self.rand16(),
                &label,
                intro::INTRO_SERVICE_URI,
                route.expires_at,
                None,
            ),
            self.rng,
        );
        let payload = intro::sign_intro(
            &my_signer,
            intro::LBL_PAYLOAD_SIG,
            intro::extended_payload_body(
                &ticket,
                &rk,
                &my_intro_pk,
                &sender_descriptor,
                &intro::RouteEntry {
                    relay_uri: &route.relay_uri,
                    capability: &route.capability,
                    expires_at_s: route.expires_at,
                },
                reply_key.to_v(),
                Some((link::EXT_REQUEST, extension)),
            ),
            self.rng,
        );
        if payload.len() as u64 > to.ticket.payload_limit {
            return None;
        }
        Some(NetCall::SubmitIntro {
            service: to.desc.intro_service,
            bytes: self.seal_request(&ticket, &to.request_key, &payload)?,
        })
    }
}
