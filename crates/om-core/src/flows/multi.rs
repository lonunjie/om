//! Multi-device behavior of a relationship: refreshing the pinned head of a contact's account (K7), holding what
//! arrives from a device that head does not list yet (ADR-0144, K12), and publishing our own head to contacts.
//!
//! Design: ONE_TO_ONE_SESSION_MANAGEMENT.md sections 3 and 4 (K5-K12), ACCOUNT_CONTINUITY_AND_CONTROL.md section 4
//! (successor rules), ADR-0144. The head a contact pins is only ever replaced by a verified descendant of itself: an
//! older head is ignored, a head at the same generation with another hash is a fork and is refused, and nothing is
//! trusted because a message claims it.

use super::*;
use std::collections::{BTreeMap, BTreeSet};

/// Our AccountControl chain and credentials, sent inside a relationship: `{0: 8, 1: [signed state], 2: [credential]}`.
pub(super) const KIND_ACS_UPDATE: u64 = 8;
/// A request for the peer's chain from the state we hold: `{0: 9, 1: hash of the head we hold}`.
pub(super) const KIND_ACS_REQUEST: u64 = 9;
/// Wrappers held per relationship while a peer head is stale (ADR-0144: bounded; a full list is a counted failure).
pub(super) const MAX_HELD: usize = 8;
/// A held wrapper is dropped after this long without the head arriving (the wrapper itself lives a week).
pub(super) const HELD_TTL_MS: u64 = 7 * DAY_MS;
/// A head request is sent at most once per this interval per relationship; an answer is served at most as often.
pub(super) const HEAD_ASK_INTERVAL_MS: u64 = 60 * 1000;
pub(super) const HEAD_SERVE_INTERVAL_MS: u64 = 10 * 1000;
/// Chain states accepted in one update (the protocol cap is 64 links).
const MAX_UPDATE_STATES: usize = 65;
/// Credentials accepted in one update: an account has at most this many devices.
const MAX_UPDATE_CREDS: usize = 64;

/// The verdict on one inner payload. `Held` is no verdict at all: the sender is not listed in the head we hold, which
/// may be stale, so the wrapper waits for a refresh instead of being rejected.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Inner {
    Accepted,
    Rejected,
    Held,
}

impl From<bool> for Inner {
    fn from(ok: bool) -> Self {
        if ok { Inner::Accepted } else { Inner::Rejected }
    }
}

/// A verified step of a peer's head that nothing has pinned yet (see `peer_plan`).
pub(super) struct PeerPlan {
    pub head: Acs,
    pub kept: Vec<Vec<u8>>,
    /// Some adopted state revoked or quarantined a device that was active in the head replaced (ADR-0268 item 2).
    /// Any state on the way counts, so a quarantine lifted by a later state is still seen.
    pub touched: bool,
    /// The states verified after the head replaced, and every credential seen on the way.
    pub passed: (Vec<Acs>, Vec<Vec<u8>>),
}

/// True when any of `next` revokes or quarantines a device that was active in `old` (control or messaging, not
/// quarantined). Every state counts, so a quarantine that a later state lifts is still seen.
pub(super) fn removes_active(old: &Acs, next: &[Acs]) -> bool {
    let active: BTreeSet<[u8; 16]> = old
        .control
        .union(&old.messaging)
        .filter(|d| !old.quarantined.contains(*d))
        .copied()
        .collect();
    next.iter().any(|s| {
        s.revoked
            .iter()
            .chain(&s.quarantined)
            .any(|d| active.contains(d))
    })
}

/// The state ids (hashes) of a signed chain, in order, or `None` when any state is malformed.
pub(super) fn chain_states(chain: &[Vec<u8>]) -> Option<Vec<Acs>> {
    chain
        .iter()
        .map(|s| {
            let v = cbor::decode(s).ok()?;
            Acs::from_body(v.get(1).ok()?.b().ok()?).ok()
        })
        .collect()
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// Keep a wrapper until the peer head is refreshed. `false` when the bounded list is full.
    pub(super) fn hold(&mut self, conv: &str, wrapper: &[u8]) -> bool {
        let now = self.now_ms;
        let Some(rel) = self.st.app.relationships.get_mut(conv) else {
            return false;
        };
        let bytes = hex(wrapper);
        if rel.held.iter().any(|h| h.bytes == bytes) {
            return true; // the same wrapper again: already waiting
        }
        if rel.held.len() >= MAX_HELD {
            return false;
        }
        rel.held.push(HeldWrapper {
            bytes,
            since_ms: now,
        });
        true
    }

    /// Ask the peer for its head. Rate limited per relationship; a no-op when no route to the peer exists yet.
    pub(crate) fn ask_head(&mut self, conv: &str) {
        self.ask_head_from(conv, false);
    }

    /// A contact bound by an earlier build may have no retained genesis proof. An unknown starting digest asks
    /// for the whole chain using the existing refresh response, which still has to match the contact's pin.
    pub(crate) fn ask_room_head_proof(&mut self, conv: &str) {
        let app = &self.st.app;
        if (app.relationships.get(conv)).is_some_and(|r| !app.carry_proof_current(r)) {
            self.ask_head_from(conv, true);
        }
    }

    fn ask_head_from(&mut self, conv: &str, full: bool) {
        let now = self.now_ms;
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return;
        };
        if rel.state != RelState::Active
            || rel.blocked
            || (rel.head_asked_ms != 0 && now < rel.head_asked_ms + HEAD_ASK_INTERVAL_MS)
        {
            return;
        }
        let Some(have) = hb(&rel.peer_acs_body)
            .ok()
            .and_then(|b| Acs::from_body(&b).ok())
        else {
            return;
        };
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(KIND_ACS_REQUEST)),
            (1, V::B(if full { [0; 32] } else { have.hash() }.to_vec())),
        ]));
        let sent = self.send_control(
            conv,
            &payload,
            Purpose::DepositAcs {
                conversation_id: conv.to_string(),
            },
        );
        if sent && let Some(rel) = self.st.app.relationships.get_mut(conv) {
            rel.head_asked_ms = now;
        }
    }

    /// Our chain (the whole chain, or from the state the peer says it holds) with every credential, as an update.
    pub(super) fn acs_update_payload(
        &mut self,
        from: Option<[u8; 32]>,
        intros: &[Vec<u8>],
    ) -> Option<Vec<u8>> {
        let (head, chain, creds) = self.acs_head()?;
        let states = chain_states(&chain)?;
        let start = from
            .and_then(|h| states.iter().position(|s| s.hash() == h))
            .unwrap_or(0);
        let mut fields = vec![
            (0, V::U(KIND_ACS_UPDATE)),
            (1, V::A(chain[start..].iter().cloned().map(V::B).collect())),
            (2, V::A(creds.into_iter().map(V::B).collect())),
        ];
        let dossier = self.dossier_value(&chain[start..]);
        if !dossier.is_empty() {
            // One entry per recovery link in the chain that follows (ADR-0190 3.2). No seconds, no time.
            fields.push((5, V::A(dossier)));
        }
        if !intros.is_empty() {
            // Introductions of our other devices (field 4): decoded, so the receiver reads them as maps.
            let list = intros
                .iter()
                .filter_map(|i| cbor::decode(i).ok())
                .collect::<Vec<_>>();
            fields.push((4, V::A(list)));
        }
        if let Some(signed) = self.tip_sig(&head) {
            fields.push((6, V::B(signed)));
        }
        // ADR-0294: our signed AccountRetirement of this head, so the contact can show the identity as closed.
        if let Some(r) = self.st.app.retirement.as_ref().and_then(|h| unhex(h).ok()) {
            fields.push((7, V::B(r)));
        }
        Some(cbor::encode(&V::M(fields)))
    }

    /// Tell every active contact our current head (after any change of our own AccountControlState). A relationship
    /// we cannot reach right now is marked dirty and retried by `maintain_relays`.
    pub(super) fn broadcast_account_update(&mut self) {
        self.sync_own_head();
        self.broadcast_sibling_head();
        let convs: Vec<String> = self
            .st
            .app
            .relationships
            .values()
            .filter(|r| r.state == RelState::Active && !r.blocked)
            .map(|r| r.id.clone())
            .collect();
        for conv in convs {
            self.send_account_update(&conv, None, &[]);
        }
    }

    /// Account devices use the existing sibling session. Enrollment still needs its own verified notice.
    fn broadcast_sibling_head(&mut self) {
        let Some((head, chain, _)) = self.acs_head() else {
            return;
        };
        let Some(me) = self.st.device.as_ref().map(|d| d.device_id) else {
            return;
        };
        if !head.control.contains(&me) || head.quarantined.contains(&me) {
            return;
        }
        let Some(parent) = chain
            .iter()
            .rev()
            .nth(1)
            .and_then(|s| ceremony::chain_head(s))
        else {
            return;
        };
        if head
            .control
            .iter()
            .chain(&head.messaging)
            .any(|d| !parent.control.contains(d) && !parent.messaging.contains(d))
        {
            return; // The ordered enrollment notice already carries the controller head.
        }
        let Some(payload) = self.acs_update_payload(head.previous, &[]) else {
            return;
        };
        for sibling in head.control.union(&head.messaging).filter(|d| **d != me) {
            self.deliver_enrolled(&hex(sibling), &payload);
        }
    }

    /// A sibling asking for our account's signed head uses the same request form as a contact.
    pub(super) fn on_sibling_acs_request(&mut self, conv: &str, sender: &[u8; 16], p: &V) -> bool {
        let Ok(have) = p.get(1).and_then(|v| v.b32()) else {
            return false;
        };
        let now = self.now_ms;
        let Some(rel) = self.st.app.relationships.get_mut(conv) else {
            return false;
        };
        if rel.head_sent_ms != 0 && now < rel.head_sent_ms.saturating_add(HEAD_SERVE_INTERVAL_MS) {
            return true;
        }
        rel.head_sent_ms = now;
        if let Some(payload) = self.acs_update_payload(Some(have), &[]) {
            self.deliver_enrolled(&hex(sender), &payload);
        }
        true
    }

    /// Bound retries while an Accept is waiting to present this account's controller head.
    fn ask_sibling_room_head(&mut self) {
        let last = self.st.app.group_carriage.head_sync_asked_ms;
        if last != 0 && self.now_ms < last.saturating_add(HEAD_ASK_INTERVAL_MS) {
            return;
        }
        let Some((head, _, _)) = self.acs_head() else {
            return;
        };
        let Some(me) = self.st.device.as_ref().map(|d| d.device_id) else {
            return;
        };
        if head.control.contains(&me) || self.st.app.carry_cached_own_head().is_some() {
            return;
        }
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(KIND_ACS_REQUEST)),
            (1, V::B(head.hash().to_vec())),
        ]));
        self.st.app.group_carriage.head_sync_asked_ms = self.now_ms;
        for controller in head
            .control
            .iter()
            .filter(|d| **d != me && !head.quarantined.contains(*d))
        {
            self.deliver_enrolled(&hex(controller), &payload);
        }
    }

    /// A controller head can be renewed on the same ACS or accompany an ordinary verified successor. Missing
    /// enrollments still need `KIND_ENROLLED`, and recovery still needs the receiver's own evidence.
    pub(super) fn on_sibling_acs_update(&mut self, p: &V) -> bool {
        let (Some(chain), Some(creds), Some(signed)) = (
            bytes_list(p.get(1)),
            bytes_list(p.get(2)),
            p.opt(6).and_then(|v| v.b().ok()),
        ) else {
            return false;
        };
        if !bounded_acs_update(&chain, &creds) {
            return false;
        }
        let Some((head, have, have_creds)) = self.acs_head() else {
            return false;
        };
        let Some(local) = chain_states(&have) else {
            return false;
        };
        let Some(incoming) = chain_states(&chain) else {
            return false;
        };
        // A branch may omit the common ancestor. Verify from our own retained copy of it.
        if let Some((from, ancestor)) = incoming.iter().enumerate().find_map(|(i, state)| {
            let parent = state.previous?;
            let at = local.iter().position(|s| s.hash() == parent)?;
            let next = local.get(at + 1)?;
            (next.hash() != state.hash()).then_some((i, at))
        }) {
            let Some(branch) = ceremony::stage_enrollment(
                local[ancestor].clone(),
                have[..=ancestor].to_vec(),
                have_creds,
                &chain[from..],
                &creds,
                &[],
            ) else {
                return false;
            };
            let Some(tip) = branch.chain.last().and_then(|s| ceremony::chain_head(s)) else {
                return false;
            };
            if !branch.extended || !AppState::carry_head_matches(&tip, &branch.creds, signed) {
                return false;
            }
            if self.st.app.acs_forks.len() < MAX_UPDATE_STATES {
                self.st
                    .app
                    .acs_forks
                    .entry(hex(&tip.hash()))
                    .or_insert_with(|| {
                        (
                            branch.chain[ancestor + 1..]
                                .iter()
                                .map(|s| hex(s))
                                .collect(),
                            branch.creds.iter().map(|s| hex(s)).collect(),
                        )
                    });
            }
            return true;
        }
        if !self.st.app.acs_forks.is_empty() {
            return false;
        }
        let Some(staged) = ceremony::stage_enrollment(head, have, have_creds, &chain, &creds, &[])
        else {
            return false;
        };
        let Some(tip) = staged.chain.last().and_then(|s| ceremony::chain_head(s)) else {
            return false;
        };
        if !AppState::carry_head_matches(&tip, &staged.creds, signed) {
            return false;
        }
        if staged.extended {
            self.st.app.acs_chain = staged.chain.iter().map(|s| hex(s)).collect();
            self.st.app.acs_credentials = staged.creds.iter().map(|s| hex(s)).collect();
            self.sync_own_head();
        }
        self.st.app.group_carriage.head_cache = Some(hex(signed));
        // ADR-0294: a controller closed our identity. Verified against our own head, it closes this device too.
        if let (Some(r), Some((head, _, own))) =
            (p.opt(7).and_then(|v| v.b().ok()), self.acs_head())
            && crate::retire::verify(&head, r, &own).is_ok()
        {
            self.st.app.retirement = Some(hex(r));
        }
        true
    }

    pub(super) fn send_account_update(
        &mut self,
        conv: &str,
        from: Option<[u8; 32]>,
        intros: &[Vec<u8>],
    ) {
        let sent = self
            .acs_update_payload(from, intros)
            .is_some_and(|payload| {
                self.send_control(
                    conv,
                    &payload,
                    Purpose::DepositAcs {
                        conversation_id: conv.to_string(),
                    },
                )
            });
        if let Some(rel) = self.st.app.relationships.get_mut(conv) {
            rel.head_dirty = !sent;
        }
    }

    /// Run with `maintain_relays`: resend heads that could not be sent, and drop held wrappers that waited too long.
    pub(super) fn retry_dirty_heads(&mut self) {
        let now = self.now_ms;
        let mut reconciled = vec![];
        for rel in self.st.app.relationships.values_mut() {
            let had_held = !rel.held.is_empty();
            rel.held
                .retain(|h| h.since_ms.saturating_add(HELD_TTL_MS) > now);
            rel.replay
                .retain(|_, r| r.expires_at.saturating_add(delivery::CLOCK_SKEW) >= now / 1000);
            if had_held && rel.held.is_empty() {
                reconciled.push(rel.id.clone());
            }
        }
        for conv in reconciled {
            self.ack_reconciled_mailboxes(&conv);
        }
        let dirty: Vec<String> = self
            .st
            .app
            .relationships
            .values()
            .filter(|r| r.head_dirty && r.state == RelState::Active && !r.blocked)
            .map(|r| r.id.clone())
            .collect();
        for conv in dirty {
            self.send_account_update(&conv, None, &[]);
        }
        let held: Vec<_> = self
            .st
            .app
            .relationships
            .values()
            .filter(|r| !r.held.is_empty() && !r.peer_recovery.iter().any(PeerRecoveryRec::is_live))
            .map(|r| r.id.clone())
            .collect();
        for conv in held {
            self.ask_head(&conv);
        }
        if self.st.app.group_carriage.lane_out.iter().any(|item| {
            matches!(item.wire, crate::groups::flow::GroupWire::Accept { .. })
                && item
                    .since_s
                    .saturating_add(crate::groups::carriage::LANE_OUT_TTL_S)
                    > now / 1000
        }) {
            self.ask_sibling_room_head();
        }
    }

    /// The peer asked for our head from the state it holds (authenticated by the session; rate limited).
    pub(super) fn on_acs_request(&mut self, conv: &str, p: &V) -> bool {
        let now = self.now_ms;
        let Ok(have) = p.get(1).and_then(|x| x.b32()) else {
            return false;
        };
        let Some(rel) = self.st.app.relationships.get_mut(conv) else {
            return false;
        };
        if rel.head_sent_ms != 0 && now < rel.head_sent_ms + HEAD_SERVE_INTERVAL_MS {
            return true; // answered a moment ago: not an attack, no effect
        }
        rel.head_sent_ms = now;
        self.send_account_update(conv, Some(have), &[]);
        true
    }

    /// The peer sent its chain. Replace the pinned head only by a verified descendant of it (K7).
    pub(super) fn on_acs_update(&mut self, conv: &str, p: &V) -> bool {
        let (Some(chain), Some(creds)) = (bytes_list(p.get(1)), bytes_list(p.get(2))) else {
            return false;
        };
        if !bounded_acs_update(&chain, &creds) {
            return false;
        }
        match self.peer_refresh(conv, &chain, &creds) {
            Some(changed) => {
                self.remember_room_peer_chain(conv, &chain, &creds);
                if let Some(head) = p.opt(6).and_then(|v| v.b().ok())
                    && self.st.app.carry_check_peer_head(conv, head).is_ok()
                    && let Some(rel) = self.st.app.relationships.get(conv)
                {
                    self.st
                        .app
                        .group_carriage
                        .peer_heads
                        .insert(rel.peer_account_id.clone(), hex(head));
                }
                self.observe_dossier(conv, p, &chain, &creds);
                self.adopt_intros(conv, p);
                if let Some(r) = p.opt(7).and_then(|v| v.b().ok()) {
                    self.observe_retirement(conv, r, &creds);
                }
                if changed {
                    self.retry_held(conv);
                }
                true
            }
            None => false,
        }
    }

    /// ADR-0294: the contact closed their identity. Only a retirement that verifies against the head pinned for them
    /// counts; then their routes are dropped so nothing more is sent, and the chat shows them as closed. Anything
    /// that does not verify is ignored, never shown.
    fn observe_retirement(&mut self, conv: &str, signed: &[u8], creds: &[Vec<u8>]) {
        let now_s = self.now_ms / 1000;
        let Some(rel) = self.st.app.relationships.get_mut(conv) else {
            return;
        };
        if rel.peer_closed_at.is_some() {
            return;
        }
        let Some(head) = hb(&rel.peer_acs_body)
            .ok()
            .and_then(|b| Acs::from_body(&b).ok())
        else {
            return;
        };
        let mut known: Vec<Vec<u8>> = rel
            .peer_credentials
            .iter()
            .filter_map(|c| unhex(c).ok())
            .collect();
        known.extend(creds.iter().cloned());
        if crate::retire::verify(&head, signed, &known).is_ok() {
            rel.peer_closed_at = Some(now_s);
            rel.peer_relays = RelaySet::default();
            rel.held.clear();
            rel.head_dirty = false;
        }
    }

    /// Retain a bounded ordinary ACS proof for the *already validated* contact pin. An incomplete tail cannot
    /// replace a usable proof and evidence of recovery is never inferred from another verifier's observations.
    pub(super) fn remember_room_peer_chain(
        &mut self,
        conv: &str,
        chain: &[Vec<u8>],
        creds: &[Vec<u8>],
    ) {
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return;
        };
        let Some(states) = chain_states(chain) else {
            return;
        };
        let Some(end) = states
            .iter()
            .position(|a| hex(&a.body()) == rel.peer_acs_body)
        else {
            return;
        };
        // The chain leads to the pin, which this device checked with all it holds, a completed recovery included. What
        // the pin does not name as its past, state by state, is not kept.
        let first = (1..=end)
            .rev()
            .find(|i| states[*i].previous != Some(states[*i - 1].hash()))
            .unwrap_or(0);
        (self.st.app.group_carriage.passed_states)
            .entry(rel.peer_account_id.clone())
            .or_default()
            .add(&states[first..=end], creds);
        let slot = &mut self.st.app.group_carriage.peer_chains;
        let mut proof = if states[0].generation == 1 {
            crate::groups::carriage::PeerChain {
                states: chain[..=end].iter().map(|s| hex(s)).collect(),
                credentials: vec![],
            }
        } else {
            let Some(p) = slot.get(&rel.peer_account_id) else {
                return;
            };
            let Some(last) = p.states.last().and_then(|s| unhex(s).ok()) else {
                return;
            };
            let Some(start) = chain[..=end].iter().position(|s| *s == last) else {
                return;
            };
            let mut p = p.clone();
            p.states
                .extend(chain[start + 1..=end].iter().map(|s| hex(s)));
            p
        };
        proof.credentials.extend(creds.iter().map(|c| hex(c)));
        proof.credentials.sort();
        proof.credentials.dedup();
        if proof.states.len() > MAX_UPDATE_STATES || proof.credentials.len() > MAX_UPDATE_CREDS {
            return;
        }
        let states: Option<Vec<_>> = proof.states.iter().map(|s| unhex(s).ok()).collect();
        let credentials: Option<Vec<_>> = proof.credentials.iter().map(|s| unhex(s).ok()).collect();
        if let (Some(states), Some(credentials)) = (states, credentials)
            && control::verify_chain(&states, &credentials)
                .is_ok_and(|a| hex(&a.body()) == rel.peer_acs_body)
        {
            slot.insert(rel.peer_account_id.clone(), proof);
        }
    }

    /// A removed device is absent from the session key index. Its historical ACS commitment still distinguishes
    /// its identity key from an unknown, potentially newly enrolled device (K9 versus K12).
    pub(super) fn peer_ik_revoked(&self, rel: &Relationship, ik: &[u8; 32]) -> bool {
        let Some(head) = hb(&rel.peer_acs_body)
            .ok()
            .and_then(|b| Acs::from_body(&b).ok())
        else {
            return false;
        };
        if head.revoked.is_empty() {
            return false;
        }
        let Some(proof) = self
            .st
            .app
            .group_carriage
            .peer_chains
            .get(&rel.peer_account_id)
        else {
            return false;
        };
        proof
            .credentials
            .iter()
            .filter_map(|c| binding::Credential::from_body(&unhex(c).ok()?).ok())
            .any(|c| {
                c.account_id == head.account_id
                    && &c.ik == ik
                    && head.revoked.contains(&c.device_id)
                    && proof
                        .states
                        .iter()
                        .filter_map(|s| ceremony::chain_head(&unhex(s).ok()?))
                        .any(|s| s.credentials.contains(&(c.device_id, c.hash())))
            })
    }

    /// Verify `chain` against the head pinned for the relationship and adopt it when it is a strict descendant.
    /// `Some(true)` adopted, `Some(false)` nothing to do (same head, or an older one that is ignored), `None` refused.
    fn peer_refresh(&mut self, conv: &str, chain: &[Vec<u8>], creds: &[Vec<u8>]) -> Option<bool> {
        let rel = self.st.app.relationships.get(conv)?.clone();
        let old = Acs::from_body(&hb(&rel.peer_acs_body).ok()?).ok()?;
        let account = h32(&rel.peer_account_id).ok()?;
        if old.account_id != account {
            return None;
        }
        let states = chain_states(chain)?;
        // Every state is of this account; a chain of another account is never a refresh.
        if states.iter().any(|s| s.account_id != account) {
            return None;
        }
        let head_seen = states.last()?;
        let old_hash = old.hash();
        match head_seen.generation.cmp(&old.generation) {
            std::cmp::Ordering::Less => return Some(false), // K7: never accept an older head
            std::cmp::Ordering::Equal => {
                return if head_seen.hash() == old_hash {
                    Some(false)
                } else {
                    None // two heads at one height: a fork, never a refresh
                };
            }
            std::cmp::Ordering::Greater => {}
        }
        // The new head must descend from the pinned one: the pinned state is in the chain, and every later state is a
        // verified successor of the one before it (signers checked against the PARENT's committed credentials). A
        // recovery link that this verifier has no evidence for ends the walk: the prefix is adopted, the link is
        // handled by the contact-side recovery path (ADR-0190 section 8), and never fails the refresh.
        let at = states.iter().position(|s| s.hash() == old_hash)?;
        let plan = Self::peer_plan(&rel, &chain[at + 1..], creds)?;
        if plan.head.hash() == old_hash {
            return Some(false);
        }
        self.peer_commit(conv, plan)?;
        Some(true)
    }

    /// The head and credentials a contact would pin after `rest` (the states after the pinned head, in order), with
    /// nothing changed yet. A recovery link without evidence ends the walk at the last head before it.
    pub(super) fn peer_plan(
        rel: &Relationship,
        rest: &[Vec<u8>],
        creds: &[Vec<u8>],
    ) -> Option<PeerPlan> {
        let old = Acs::from_body(&hb(&rel.peer_acs_body).ok()?).ok()?;
        let account = h32(&rel.peer_account_id).ok()?;
        let mut all: Vec<Vec<u8>> = rel
            .peer_credentials
            .iter()
            .filter_map(|c| unhex(c).ok())
            .collect();
        for c in creds {
            if !all.contains(c) {
                all.push(c.clone());
            }
        }
        let (head, _) = control::verify_extension_partial(old.clone(), rest, 0, &all, &[]).ok()?;
        let passed: Vec<Acs> = (chain_states(rest)?.into_iter())
            .filter(|a| a.generation <= head.generation)
            .collect();
        let passed = (passed, all.clone());
        // Keep exactly the credentials the new head commits; one it does not commit never authenticates anyone.
        let kept: Vec<Vec<u8>> = all
            .into_iter()
            .filter(|c| {
                binding::Credential::from_body(c).is_ok_and(|cr| {
                    cr.account_id == account
                        && head
                            .credentials
                            .iter()
                            .any(|(d, h)| *d == cr.device_id && *h == cr.hash())
                })
            })
            .collect();
        let touched = chain_states(rest).is_some_and(|states| removes_active(&old, &states));
        Some(PeerPlan {
            head,
            kept,
            touched,
            passed,
        })
    }

    /// Pin the planned head for the relationship (the one place a peer head is replaced).
    pub(super) fn peer_commit(&mut self, conv: &str, plan: PeerPlan) -> Option<()> {
        let PeerPlan {
            head,
            kept,
            touched,
            passed: (mut states, mut seen),
        } = plan;
        let dev = self.st.device.as_mut()?;
        dev.trust_peer(head.body(), kept.clone()).ok()?;
        if touched {
            // ADR-0268 item 2: a removed device may hold the pair seed, so the seeds of this contact's devices end.
            // Local signalling then reports no_seed; delivery over the Home is unaffected.
            if let Some(rel) = self.st.app.relationships.get(conv) {
                let iks =
                    std::iter::once(&rel.peer_ik).chain(rel.multi.extra.values().map(|d| &d.ik));
                for ik in iks {
                    if let Ok(ik) = h32(ik) {
                        dev.retire_lan_seed(&ik);
                    }
                }
            }
        }
        let r = self.st.app.relationships.get_mut(conv)?;
        // An earlier state still answers a Commit that names it, also one from before a recovery.
        states.extend(
            hb(&r.peer_acs_body)
                .ok()
                .and_then(|b| Acs::from_body(&b).ok()),
        );
        states.push(head.clone());
        seen.extend(r.peer_credentials.iter().filter_map(|c| unhex(c).ok()));
        (self.st.app.group_carriage.passed_states)
            .entry(r.peer_account_id.clone())
            .or_default()
            .add(&states, &seen);
        r.peer_acs_body = hex(&head.body());
        r.peer_credentials = kept.iter().map(|c| hex(c)).collect();
        self.st.app.group_own.look_again();
        // A signer the new head no longer lists stops counting at once (K9).
        Self::refresh_peer_relays(r);
        Some(())
    }

    /// Our own head now lists another device of ours: what that device already sent, in any chat, waited for this.
    pub(super) fn retry_held_after_own_head(&mut self) {
        let held: Vec<String> = self
            .st
            .app
            .relationships
            .values()
            .filter(|r| r.carries_control() && !r.held.is_empty())
            .map(|r| r.id.clone())
            .collect();
        for conv in held {
            self.retry_held(&conv);
        }
    }

    /// The head was refreshed: process what waited for it, oldest first. A wrapper that is still unknown holds again.
    pub(super) fn retry_held(&mut self, conv: &str) {
        let now = self.now_ms;
        let Some(rel) = self.st.app.relationships.get_mut(conv) else {
            return;
        };
        let held = std::mem::take(&mut rel.held);
        if held.is_empty() {
            return;
        }
        let since: BTreeMap<Hex, u64> =
            held.iter().map(|h| (h.bytes.clone(), h.since_ms)).collect();
        for h in held {
            if h.since_ms.saturating_add(HELD_TTL_MS) > now
                && let Ok(w) = unhex(&h.bytes)
            {
                self.process_session_wrapper(conv, &w, true);
            }
        }
        if let Some(rel) = self.st.app.relationships.get_mut(conv) {
            for h in &mut rel.held {
                if let Some(s) = since.get(&h.bytes) {
                    h.since_ms = *s; // a wrapper that waits again keeps its original age
                }
            }
        }
        self.ack_reconciled_mailboxes(conv);
    }
}

fn bounded_acs_update(chain: &[Vec<u8>], credentials: &[Vec<u8>]) -> bool {
    !chain.is_empty()
        && chain.len() <= MAX_UPDATE_STATES
        && credentials.len() <= MAX_UPDATE_CREDS
        && chain
            .iter()
            .chain(credentials)
            .all(|bytes| bytes.len() <= 8192)
}

// ---------------------------------------------------------------------------------------------------- devices

/// The peer-side fields of a relationship hold ONE device of the conversation. The first-contact peer device lives in
/// them permanently; any other device (the peer's, or one of our own) is kept in [`Multi`] and swapped in for the
/// duration of a step, so every function written for "the peer device" works unchanged for each device.
fn swap_side(rel: &mut Relationship, side: &mut PeerDev) {
    std::mem::swap(&mut rel.peer_device_id, &mut side.device_id);
    std::mem::swap(&mut rel.peer_ik, &mut side.ik);
    std::mem::swap(&mut rel.peer_relays, &mut side.relays);
    std::mem::swap(&mut rel.peer_lineage, &mut side.lineage);
    std::mem::swap(&mut rel.peer_delivery, &mut side.delivery);
    std::mem::swap(&mut rel.peer_keys, &mut side.keys);
    std::mem::swap(&mut rel.route_health, &mut side.route_health);
}

/// Devices of one account tracked per conversation (a bound: an account has at most 64 devices).
const MAX_DEVICES: usize = 64;
/// A fetch capability or service name from an introduction is bounded before it is stored.
const MAX_CAP: usize = 64;
const MAX_SERVICE: usize = 256;

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// The identity key on a session envelope (`None` when malformed; the decrypt path rejects those).
    pub(super) fn envelope_sender(env: &[u8]) -> Option<[u8; 32]> {
        let v = cbor::decode(env).ok()?;
        let s = v.a().ok()?.first()?.b().ok()?;
        (s.len() == 33).then(|| <[u8; 32]>::try_from(&s[1..]).ok())?
    }

    /// Run `f` with the peer side of the relationship set to device `dev` (hex). `None` when the conversation has no
    /// such device. The first-contact peer device needs no swap.
    pub(super) fn with_dev<T>(
        &mut self,
        conv: &str,
        dev: &str,
        f: impl FnOnce(&mut Self) -> T,
    ) -> Option<T> {
        let mine = self.st.device.as_ref().map(|d| d.account_id)?;
        let own_head = self
            .st
            .device
            .as_ref()
            .and_then(|d| d.peers.get(&mine))
            .map(|(_, p)| {
                (
                    hex(&p.acs_body),
                    p.credential_bodies
                        .iter()
                        .map(|c| hex(c))
                        .collect::<Vec<_>>(),
                )
            });
        let rel = self.st.app.relationships.get_mut(conv)?;
        if rel.peer_device_id == dev {
            return Some(f(self));
        }
        let (mut side, sibling) = if let Some(s) = rel.multi.extra.remove(dev) {
            (s, false)
        } else {
            (rel.multi.siblings.remove(dev)?, true)
        };
        swap_side(rel, &mut side);
        // A device of our own account is verified against OUR head, not the peer's.
        let saved = sibling.then(|| {
            let saved = (
                rel.peer_account_id.clone(),
                rel.peer_acs_body.clone(),
                rel.peer_credentials.clone(),
            );
            rel.peer_account_id = hex(&mine);
            if let Some((body, creds)) = own_head.clone() {
                rel.peer_acs_body = body;
                rel.peer_credentials = creds;
            }
            saved
        });
        rel.multi.in_view = true;
        let out = f(self);
        if let Some(rel) = self.st.app.relationships.get_mut(conv) {
            rel.multi.in_view = false;
            if let Some((account, body, creds)) = saved {
                rel.peer_account_id = account;
                rel.peer_acs_body = body;
                rel.peer_credentials = creds;
            }
            swap_side(rel, &mut side);
            let map = if sibling {
                &mut rel.multi.siblings
            } else {
                &mut rel.multi.extra
            };
            map.insert(dev.to_string(), side);
        }
        Some(out)
    }

    /// Run `f` for the device that sent an authenticated session message (creating its record on first sight; it is
    /// listed as active in the head the envelope was verified against).
    pub(super) fn for_sender<T>(
        &mut self,
        conv: &str,
        sender: [u8; 16],
        sibling: bool,
        f: impl FnOnce(&mut Self) -> T,
    ) -> Option<T> {
        let dev = hex(&sender);
        if !self.ensure_dev(conv, &dev, sibling) {
            return None;
        }
        self.with_dev(conv, &dev, f)
    }

    /// Make sure the conversation has a record for device `dev` of the peer's account (or of ours when `sibling`).
    pub(super) fn ensure_dev(&mut self, conv: &str, dev: &str, sibling: bool) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return false;
        };
        if !sibling && rel.peer_device_id == dev {
            return true;
        }
        if rel.multi.extra.contains_key(dev) || rel.multi.siblings.contains_key(dev) {
            return true;
        }
        if rel.multi.extra.len() + rel.multi.siblings.len() >= 2 * MAX_DEVICES {
            return false;
        }
        let Some(account) = self.account_of(rel, sibling) else {
            return false;
        };
        let Some(ik) = self.st.device.as_ref().and_then(|d| {
            d.peer_devices
                .iter()
                .find(|p| p.1 == account && hex(&p.2) == dev && p.3)
                .map(|p| p.0)
        }) else {
            return false;
        };
        let side = PeerDev {
            device_id: dev.to_string(),
            ik: hex(&ik),
            ..PeerDev::default()
        };
        if let Some(rel) = self.st.app.relationships.get_mut(conv) {
            let map = if sibling {
                &mut rel.multi.siblings
            } else {
                &mut rel.multi.extra
            };
            map.insert(dev.to_string(), side);
        }
        true
    }

    fn account_of(&self, rel: &Relationship, sibling: bool) -> Option<[u8; 32]> {
        if sibling {
            self.st.device.as_ref().map(|d| d.account_id)
        } else {
            h32(&rel.peer_account_id).ok()
        }
    }

    /// Does the head we hold list the device now on the peer side of `rel` as active and not quarantined (K5)?
    pub(super) fn cur_device_eligible(&self, rel: &Relationship) -> bool {
        let (Some(d), Ok(ik), Ok(id), Ok(account)) = (
            self.st.device.as_ref(),
            h32(&rel.peer_ik),
            h16(&rel.peer_device_id),
            h32(&rel.peer_account_id),
        ) else {
            return false;
        };
        d.peer_devices
            .iter()
            .any(|p| p.0 == ik && p.1 == account && p.2 == id && p.3)
    }

    pub(super) fn primary_eligible(&self, rel: &Relationship) -> bool {
        !rel.multi.in_view && self.cur_device_eligible(rel)
    }

    /// Every other device that should get a copy of what we send in this conversation: the peer's other active devices
    /// and our own other active devices, as `(device id, is ours)`.
    pub(super) fn conv_devices(&self, rel: &Relationship) -> Vec<(String, bool)> {
        let (Some(d), Ok(peer)) = (self.st.device.as_ref(), h32(&rel.peer_account_id)) else {
            return vec![];
        };
        d.peer_devices
            .iter()
            .filter(|p| p.3)
            .filter_map(|p| {
                let id = hex(&p.2);
                if p.1 == peer && id != rel.peer_device_id {
                    Some((id, false))
                } else if p.1 == d.account_id && p.2 != d.device_id {
                    Some((id, true))
                } else {
                    None
                }
            })
            .collect()
    }

    /// Our own account's head, registered like a contact's so envelopes from our other devices verify (self-sync).
    pub(super) fn sync_own_head(&mut self) {
        let Some(last) = self.st.app.acs_chain.last().and_then(|c| unhex(c).ok()) else {
            return;
        };
        let Some(head) = cbor::decode(&last)
            .ok()
            .and_then(|v| Acs::from_body(v.get(1).ok()?.b().ok()?).ok())
        else {
            return;
        };
        let Some(dev) = self.st.device.as_ref() else {
            return;
        };
        if dev.account_id != head.account_id
            || dev
                .peers
                .get(&head.account_id)
                .is_some_and(|(h, _)| *h == head.hash())
        {
            return;
        }
        // Verified once, when it changes (the chain is ours, but a corrupted record must not be trusted blindly).
        let Some((head, _, creds)) = self.acs_head() else {
            return;
        };
        if let Some(dev) = self.st.device.as_mut() {
            let _ = dev.trust_peer(head.body(), creds);
        }
    }

    // ------------------------------------------------------------------------------------------------ fan-out

    /// One copy of `payload` for every other eligible device. A copy with no session or route yet waits.
    pub(super) fn fan_out(
        &mut self,
        conv: &str,
        m: &Msg,
        payload: &[u8],
    ) -> Result<Vec<Fan>, CoreError> {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return Ok(vec![]);
        };
        let mut out = vec![];
        for (dev, sibling) in self.conv_devices(&rel) {
            if !self.ensure_dev(conv, &dev, sibling) {
                continue;
            }
            let op = m.operation_id.clone().unwrap_or_default();
            let (state, unconfirmed) = self.fan_copy(conv, &dev, &m.id, &op, payload)?;
            if state == FanState::Waiting
                && let Some(r) = self.st.app.relationships.get_mut(conv)
            {
                r.multi.waiting = true;
            }
            out.push(Fan {
                device_id: dev,
                sibling,
                event: (state == FanState::Waiting || unconfirmed).then(|| hex(payload)),
                state,
            });
        }
        Ok(out)
    }

    /// Seal `payload` for device `dev` now if there is a session, a route and a key; otherwise ask for a session
    /// (when we hold a fetch capability) and report that the copy waits.
    pub(super) fn fan_copy(
        &mut self,
        conv: &str,
        dev: &str,
        msg_id: &str,
        op: &str,
        payload: &[u8],
    ) -> Result<(FanState, bool), CoreError> {
        let sealed = self
            .with_dev(conv, dev, |tx| tx.seal_here(conv, dev, msg_id, op, payload))
            .unwrap_or(Ok(None))?;
        match sealed {
            Some(unconfirmed) => Ok((FanState::Queued, unconfirmed)),
            None => {
                self.want_session(conv, dev);
                Ok((FanState::Waiting, false))
            }
        }
    }

    /// In the view of the device: encrypt, seal and enqueue a copy. `Ok(None)` when it cannot be sealed yet.
    fn seal_here(
        &mut self,
        conv: &str,
        dev: &str,
        msg_id: &str,
        op: &str,
        payload: &[u8],
    ) -> Result<Option<bool>, CoreError> {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return Ok(None);
        };
        let Ok(ik) = h32(&rel.peer_ik) else {
            return Ok(None);
        };
        if !self.cur_device_eligible(&rel)
            || !self.st.device.as_ref().is_some_and(|d| d.has_session(&ik))
        {
            return Ok(None);
        }
        let Ok((pd, route)) = self.peer_target(&rel) else {
            return Ok(None);
        };
        let unconfirmed = self
            .st
            .device
            .as_ref()
            .is_some_and(|d| d.session_unconfirmed(&ik));
        let (env, _) = self
            .device()?
            .encrypt(&ik, payload)
            .map_err(|_| CoreError::Invalid("encrypt"))?;
        let wrapper = self
            .seal_to(&pd, &route, &env)
            .map_err(|_| CoreError::Invalid("seal"))?;
        self.note_sent(conv, msg_id, dev, &env, &ik);
        self.enqueue_sealed_for(
            conv,
            Some(dev),
            &route,
            wrapper,
            &env,
            Purpose::DepositFan {
                operation_id: op.to_string(),
                conversation_id: conv.to_string(),
                message_id: msg_id.to_string(),
                device_id: dev.to_string(),
            },
        );
        Ok(Some(unconfirmed))
    }

    /// Send a control payload to every other device of the conversation that can take it now; returns how many did.
    pub(super) fn send_to_other_devices(
        &mut self,
        conv: &str,
        payload: &[u8],
        purpose: impl Fn() -> Purpose,
    ) -> usize {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return 0;
        };
        if rel.multi.in_view {
            return 0;
        }
        let mut sent = 0;
        for (dev, sibling) in self.conv_devices(&rel) {
            if !self.ensure_dev(conv, &dev, sibling) {
                continue;
            }
            let has_session = self
                .with_dev(conv, &dev, |tx| {
                    tx.st
                        .app
                        .relationships
                        .get(conv)
                        .and_then(|r| h32(&r.peer_ik).ok())
                        .zip(tx.st.device.as_ref())
                        .is_some_and(|(ik, d)| d.has_session(&ik))
                })
                .unwrap_or(false);
            if has_session
                && self.with_dev(conv, &dev, |tx| tx.send_control(conv, payload, purpose()))
                    == Some(true)
            {
                sent += 1;
            }
        }
        sent
    }

    // ------------------------------------------------------------------------------------------------ sessions

    fn fetch_info(&self, conv: &str, dev: &str) -> Option<(Option<String>, Vec<u8>)> {
        let rel = self.st.app.relationships.get(conv)?;
        let (service, cap) = if rel.peer_device_id == dev {
            (
                rel.multi.primary_fetch_service.clone(),
                rel.multi.primary_fetch_cap.clone(),
            )
        } else {
            let d = rel
                .multi
                .extra
                .get(dev)
                .or_else(|| rel.multi.siblings.get(dev))?;
            (d.fetch_service.clone(), d.fetch_cap.clone())
        };
        let cap = unhex(&cap).ok().filter(|c| !c.is_empty())?;
        Some((service, cap))
    }

    pub(super) fn set_fetching(&mut self, conv: &str, dev: &str, v: bool) {
        if let Some(r) = self.st.app.relationships.get_mut(conv)
            && r.peer_device_id == dev
        {
            r.reset.primary_fetching = v;
            return;
        }
        if let Some(d) = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .and_then(|r| r.multi.extra.get_mut(dev).or(r.multi.siblings.get_mut(dev)))
        {
            d.fetching = v;
        }
    }

    /// We hold the capability for this device's key bundle and have no session with it: fetch the bundle (we
    /// initiate). A device whose capability we do not hold initiates toward us.
    pub(super) fn want_session(&mut self, conv: &str, dev: &str) {
        let Some((service, capability)) = self.fetch_info(conv, dev) else {
            return;
        };
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return;
        };
        let (Ok(ik), Ok(id)) = (
            rel.multi
                .extra
                .get(dev)
                .or_else(|| rel.multi.siblings.get(dev))
                .map(|d| d.ik.as_str())
                .map_or_else(|| h32(&rel.peer_ik), h32),
            unhex(dev),
        ) else {
            return;
        };
        let fetching = if rel.peer_device_id == dev {
            rel.reset.primary_fetching
        } else {
            rel.multi
                .extra
                .get(dev)
                .or_else(|| rel.multi.siblings.get(dev))
                .is_some_and(|d| d.fetching)
        };
        if fetching || self.st.device.as_ref().is_none_or(|d| d.has_session(&ik)) {
            return;
        }
        self.set_fetching(conv, dev, true);
        self.enqueue(
            NetCall::FetchKeyMaterial {
                device_id: id,
                service,
                capability,
            },
            Purpose::FetchDeviceKeys {
                conversation_id: conv.to_string(),
                device_id: dev.to_string(),
            },
        );
    }

    /// Make sure every device we hold a capability for and have no session with is being fetched.
    pub(super) fn start_missing_sessions(&mut self, conv: &str) {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return;
        };
        if rel.multi.in_view {
            return;
        }
        for (dev, _) in self.conv_devices(&rel) {
            self.want_session(conv, &dev);
        }
    }

    /// The bundle arrived: start the session and open it with our current RelaySet (the device needs our routes to
    /// answer). Copies that waited for this session go out.
    pub(super) fn on_device_keys(&mut self, conv: &str, dev: &str, items: Vec<Vec<u8>>) {
        self.set_fetching(conv, dev, false);
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return;
        };
        let sibling = rel.multi.siblings.contains_key(dev);
        let Some(account) = self.account_of(&rel, sibling) else {
            return;
        };
        let Some((acs_body, cred)) = self.st.device.as_ref().and_then(|d| {
            let (_, p) = d.peers.get(&account)?;
            let cred = p
                .credential_bodies
                .iter()
                .find(|c| {
                    binding::Credential::from_body(c).is_ok_and(|c| hex(&c.device_id) == dev)
                })?
                .clone();
            Some((p.acs_body.clone(), cred))
        }) else {
            return;
        };
        // A session that exists already (the peer started one, or a LAN fetch did, ADR-0321 rule 5) is never replaced
        // by a bundle that arrives later; what waited for a session goes out on it.
        let ik = rel
            .multi
            .extra
            .get(dev)
            .or_else(|| rel.multi.siblings.get(dev))
            .map(|d| d.ik.as_str())
            .map_or_else(|| h32(&rel.peer_ik), h32);
        if let Ok(ik) = ik
            && self.st.device.as_ref().is_some_and(|d| d.has_session(&ik))
        {
            self.flush_waiting(conv);
            self.pay_reset_answers(conv, dev);
            return;
        }
        if registry()
            .check(
                "AsyncKeyBundle",
                items.first().map(Vec::as_slice).unwrap_or(&[]),
                false,
            )
            .is_err()
        {
            return;
        }
        let view = PeerView {
            trusted_acs_hash: ds_hash(binding::LBL_ACS_HASH, &acs_body),
            acs_body: &acs_body,
            credential_body: &cred,
            now: self.now_s(),
        };
        let Some(d) = self.st.device.as_mut() else {
            return;
        };
        if d.start_session(&items, &view, self.rng).is_err() {
            return;
        }
        if !self.introduce_in_lane(conv, dev) {
            self.introduce_to(conv, dev);
        }
        self.flush_waiting(conv);
        self.pay_reset_answers(conv, dev);
    }

    /// Open a new session with our RelaySet for this relationship (a new signed version naming the same routes), to
    /// every device, so all of them keep the same lineage.
    fn introduce_to(&mut self, conv: &str, dev: &str) {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return;
        };
        let Some((signed, node, records)) =
            self.compose_set_update(&rel, rel.my_relays.entries.clone())
        else {
            return;
        };
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(KIND_RELAYSET)),
            (1, V::B(signed)),
            (2, V::A(records.into_iter().map(V::B).collect())),
        ]));
        let purpose = || Purpose::DepositRelaySet {
            conversation_id: conv.to_string(),
        };
        let sent = self
            .with_dev(conv, dev, |tx| tx.send_control(conv, &payload, purpose()))
            .unwrap_or(false);
        if sent && let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.my_lineage.offer(node);
        }
    }

    // ------------------------------------------------------------------------------------------------ waiting copies

    /// Send the copies that waited for a session, a route or a key, and drop the ones whose device is no longer
    /// eligible (K5: a revoked device never gets a message it did not already have).
    pub(super) fn flush_waiting(&mut self, conv: &str) {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return;
        };
        if rel.multi.in_view || !rel.multi.waiting {
            return;
        }
        let mut work = vec![];
        for m in &rel.messages {
            for f in m.fan.iter().filter(|f| f.state == FanState::Waiting) {
                work.push((
                    m.id.clone(),
                    m.operation_id.clone().unwrap_or_default(),
                    f.clone(),
                ));
            }
        }
        let mut live: Vec<(String, bool)> = self.conv_devices(&rel);
        if self.primary_eligible(&rel) {
            live.push((rel.peer_device_id.clone(), false));
        }
        let mut still = false;
        for (mid, op, f) in work {
            let (Some(event), true) = (
                f.event.as_deref().and_then(|e| unhex(e).ok()),
                live.iter()
                    .any(|(d, s)| *d == f.device_id && *s == f.sibling),
            ) else {
                self.drop_fan(conv, &mid, &f.device_id);
                continue;
            };
            // The first-contact device's copy (it waited for a fresh session after a session reset, ADR-0285).
            if !f.sibling && f.device_id == rel.peer_device_id {
                let ready = h32(&rel.peer_ik)
                    .ok()
                    .zip(self.st.device.as_ref())
                    .is_some_and(|(ik, d)| d.has_session(&ik));
                if ready {
                    let _ = self.resend_primary(conv, &mid, &op, &event);
                } else {
                    self.want_session(conv, &f.device_id);
                }
                still |= self
                    .st
                    .app
                    .relationships
                    .get(conv)
                    .and_then(|r| r.messages.iter().find(|m| m.id == mid))
                    .and_then(|m| m.fan.iter().find(|x| x.device_id == f.device_id))
                    .is_some_and(|x| x.state == FanState::Waiting);
                continue;
            }
            if !self.ensure_dev(conv, &f.device_id, f.sibling) {
                still = true;
                continue;
            }
            match self.fan_copy(conv, &f.device_id, &mid, &op, &event) {
                Ok((FanState::Queued, unconfirmed)) => {
                    self.set_fan(conv, &mid, &f.device_id, FanState::Queued, unconfirmed);
                }
                _ => still = true,
            }
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.multi.waiting = still;
        }
    }

    fn drop_fan(&mut self, conv: &str, msg: &str, dev: &str) {
        if let Some(m) = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .and_then(|r| r.messages.iter_mut().find(|m| m.id == msg))
        {
            m.fan.retain(|f| f.device_id != dev);
        }
    }

    pub(super) fn set_fan(
        &mut self,
        conv: &str,
        msg: &str,
        dev: &str,
        state: FanState,
        keep_event: bool,
    ) {
        if let Some(f) = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .and_then(|r| r.messages.iter_mut().find(|m| m.id == msg))
            .and_then(|m| m.fan.iter_mut().find(|f| f.device_id == dev))
        {
            f.state = state;
            if !keep_event {
                f.event = None;
            }
        }
    }

    pub(super) fn mark_fan(&mut self, conv: &str, msg: &str, dev: &str, state: FanState) {
        if let Some(f) = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .and_then(|r| r.messages.iter_mut().find(|m| m.id == msg))
            .and_then(|m| m.fan.iter_mut().find(|f| f.device_id == dev))
        {
            f.state = state;
        }
    }

    pub(super) fn fan_is_sibling(&self, conv: &str, msg: &str, dev: &str) -> bool {
        self.st
            .app
            .relationships
            .get(conv)
            .and_then(|r| r.messages.iter().find(|m| m.id == msg))
            .and_then(|m| m.fan.iter().find(|f| f.device_id == dev))
            .is_some_and(|f| f.sibling)
    }

    /// A deposit for the recipient's side finished. The message is Sent when nothing for the recipient is still
    /// queued or in the outbox; self-sync copies and copies that wait never hold that up.
    pub(super) fn finish_copy(&mut self, conv: &str, msg: &str, op: &str) {
        let pending = self
            .st
            .app
            .relationships
            .get(conv)
            .and_then(|r| r.messages.iter().find(|m| m.id == msg))
            .is_some_and(|m| {
                m.envelope.is_some()
                    || m.fan
                        .iter()
                        .any(|f| !f.sibling && f.state == FanState::Queued)
            });
        if pending {
            return;
        }
        self.set_delivery(conv, msg, DeliveryState::Sent);
        self.set_outcome(&op.to_string(), OutcomeClass::Committed);
    }

    // ------------------------------------------------------------------------------------------------ after inbound

    /// A device of the conversation spoke on a verified session.
    pub(super) fn after_inbound(&mut self, conv: &str, sender: [u8; 16], replaced: bool) {
        let dev = hex(&sender);
        if replaced {
            self.resend_unconfirmed(conv, &dev);
        } else if let Some(r) = self.st.app.relationships.get_mut(conv) {
            // It answered on the session our copies went out on: they were received, no need to keep the event.
            for m in r.messages.iter_mut() {
                for f in m.fan.iter_mut().filter(|f| f.device_id == dev) {
                    if f.state != FanState::Waiting {
                        f.event = None;
                    }
                }
            }
        }
        self.flush_waiting(conv);
        self.start_missing_sessions(conv);
        self.owed_on_inbound(&sender);
    }

    /// Our initiation to `dev` lost a crossed race (K4): everything we sent on it, which the device will never be able
    /// to read, goes again on the session that won. Same EventIDs, so a copy that did arrive is deduplicated.
    fn resend_unconfirmed(&mut self, conv: &str, dev: &str) {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return;
        };
        let primary = rel.peer_device_id == dev;
        let mut work = vec![];
        for m in &rel.messages {
            if let Some(f) = m.fan.iter().find(|f| f.device_id == dev)
                && f.state != FanState::Waiting
                && let Some(ev) = f.event.as_deref().and_then(|e| unhex(e).ok())
            {
                work.push((m.id.clone(), m.operation_id.clone().unwrap_or_default(), ev));
            }
        }
        for (mid, op, ev) in work {
            // Drop what is still in the outbox for the dead session.
            self.st.app.outbox.retain(|e| match &e.purpose {
                Purpose::DepositFan {
                    message_id,
                    device_id,
                    ..
                } => !(message_id == &mid && device_id == dev),
                Purpose::DepositMessage { message_id, .. } => !(primary && message_id == &mid),
                _ => true,
            });
            if primary {
                let _ = self.resend_primary(conv, &mid, &op, &ev);
            } else if let Ok((state, _)) = self.fan_copy(conv, dev, &mid, &op, &ev) {
                self.set_fan(conv, &mid, dev, state, false);
                if state == FanState::Queued {
                    self.set_delivery(conv, &mid, DeliveryState::PendingNetwork);
                }
            }
        }
    }

    pub(super) fn resend_primary(
        &mut self,
        conv: &str,
        mid: &str,
        op: &str,
        event: &[u8],
    ) -> Result<(), CoreError> {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return Ok(());
        };
        let Ok((pd, route)) = self.peer_target(&rel) else {
            return Ok(());
        };
        let ik = h32(&rel.peer_ik)?;
        let (env, _) = self
            .device()?
            .encrypt(&ik, event)
            .map_err(|_| CoreError::Invalid("encrypt"))?;
        let wrapper = self
            .seal_to(&pd, &route, &env)
            .map_err(|_| CoreError::Invalid("seal"))?;
        self.note_sent(conv, mid, &rel.peer_device_id, &env, &ik);
        if let Some(m) = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .and_then(|r| r.messages.iter_mut().find(|m| m.id == mid))
        {
            m.envelope = Some(hex(&env));
            m.delivery = DeliveryState::PendingNetwork;
            if let Some(f) = m.fan.iter_mut().find(|f| f.device_id == rel.peer_device_id) {
                f.state = FanState::Queued;
                f.event = None;
            }
        }
        self.enqueue_sealed(
            conv,
            &route,
            wrapper,
            &env,
            Purpose::DepositMessage {
                operation_id: op.to_string(),
                conversation_id: conv.to_string(),
                message_id: mid.to_string(),
            },
        );
        Ok(())
    }

    // ------------------------------------------------------------------------------------------------ self-sync in

    /// A message our own other device sent, delivered to us on the conversation (self-sync). It is shown as ours.
    pub(super) fn on_synced_event(
        &mut self,
        conv: &str,
        ev: &events::Event,
        sender: [u8; 16],
        bytes: &[u8],
    ) -> bool {
        let Some(mine) = self.st.device.as_ref().map(|d| d.account_id) else {
            return false;
        };
        let now = self.now_ms;
        let Some(r) = self.st.app.relationships.get_mut(conv) else {
            return false;
        };
        let Some(canon) = r.canon_id.as_deref() else {
            return false;
        };
        if hex(&ev.conversation_id) != canon
            || ev.author_account != mine
            || ev.author_device != sender
        {
            return false;
        }
        let eid = hex(&ev.event_id);
        if r.equivocated.contains(&eid) {
            return false;
        }
        if matches!(
            ev.kind,
            events::K_EDIT | events::K_DELETE | events::K_REACTION
        ) {
            return self.st.app.direct_mutation(conv, true, ev, bytes, now);
        }
        if ev.kind != events::K_CREATE {
            return true;
        }
        let Some(mut parts) = super::blobs::read_create(ev) else {
            return false;
        };
        let id = format!("msg-{eid}");
        if let Some(old) = r.messages.iter().position(|m| m.id == id) {
            if r.messages[old].digest == hex(&ev.digest) {
                return true; // the same logical message again (a second copy, a re-send on another session)
            }
            r.messages.remove(old);
            r.equivocated.insert(eid);
            return false;
        }
        // Our other device's message (ADR-0318): the same expiry, and the timer it implies is ours too.
        let (ext, status_until) = super::live::bound_extensions(parts.ext.take(), now / 1000);
        let mut expires_at_s = ev.delete_at_s(now / 1000).unwrap_or(0);
        match status_until {
            Some(until) => {
                expires_at_s = match expires_at_s {
                    0 => until,
                    at => at.min(until),
                }
            }
            None => super::adopt_timer(&mut r.disappear, ev),
        }
        let once = ev
            .view_once()
            .then(|| super::view_once::media_of(&parts.attachments))
            .flatten();
        r.messages.push(Msg {
            id,
            outgoing: true,
            operation_id: None,
            text: parts.text,
            sent_at: ev.clock.physical_ms,
            delivery: DeliveryState::Sent,
            envelope: None,
            digest: hex(&ev.digest),
            clock_ms: ev.clock.physical_ms,
            clock_logical: ev.clock.logical,
            deleted: false,
            queued_event: None,
            fan: vec![],
            attachments: parts.attachments,
            ext,
            lane: false,
            social: Social {
                view_once: once,
                retention: Some(ev.history_retention()),
                expires_at_s,
                timer_s: match status_until {
                    Some(_) => 0,
                    None => super::implied_timer(ev),
                },
                reply_to: parts.reply_to,
                lists: parts.lists,
                inline_assets: parts.inline_assets,
                ..Social::default()
            },
        });
        if expires_at_s != 0
            && expires_at_s <= now / 1000
            && let Some(m) = r.messages.last_mut()
        {
            super::tombstone_expired(m);
        }
        self.st.app.resolve_direct_mutations(conv, ev.event_id, now);
        true
    }

    // ------------------------------------------------------------------------------------------------ introductions

    /// A device's introduction into a conversation: `{0: device id, 1: its signed RelaySet, 2: [its signed key
    /// records], 3: key service, 4: fetch capability, 5: [the RelaySet bodies before that one]}`. The RelaySet and the key records are signed by that device and
    /// verified against the head, like anything it would send itself; the service and capability are not signed (a
    /// wrong one only makes our fetch fail). Returns whether the device's routes were adopted.
    pub(super) fn adopt_intro(&mut self, conv: &str, intro: &V, sibling: bool) -> bool {
        let (Ok(id), Ok(signed)) = (
            intro.get(0).and_then(|x| x.b()).map(<[u8]>::to_vec),
            intro.get(1).and_then(|x| x.b()).map(<[u8]>::to_vec),
        ) else {
            return false;
        };
        let dev = hex(&id);
        if self
            .st
            .app
            .relationships
            .get(conv)
            .is_none_or(|r| !sibling && r.peer_device_id == dev)
            || !self.ensure_dev(conv, &dev, sibling)
        {
            return false;
        }
        let records = bytes_list(intro.get(2)).unwrap_or_default();
        let p = V::M(vec![
            (0, V::U(KIND_RELAYSET)),
            (1, V::B(signed)),
            (2, V::A(records.into_iter().map(V::B).collect())),
        ]);
        let earlier = bytes_list(intro.opt(5).ok_or(crypto::Error::Decode("introduction")));
        let adopted = self
            .with_dev(conv, &dev, |tx| {
                tx.adopt_earlier_sets(conv, &p, &earlier.unwrap_or_default());
                tx.on_relayset(conv, &p)
            })
            .unwrap_or(false);
        if !adopted {
            return false;
        }
        let service = intro
            .opt(3)
            .and_then(|x| x.t().ok())
            .filter(|t| t.len() <= MAX_SERVICE)
            .map(String::from);
        let cap = intro
            .opt(4)
            .and_then(|x| x.b().ok())
            .filter(|c| !c.is_empty() && c.len() <= MAX_CAP)
            .map(<[u8]>::to_vec);
        if let Some(d) = self.st.app.relationships.get_mut(conv).and_then(|r| {
            r.multi
                .extra
                .get_mut(&dev)
                .or(r.multi.siblings.get_mut(&dev))
        }) && d.fetch_cap.is_empty()
            && let Some(cap) = cap
        {
            d.fetch_cap = hex(&cap);
            d.fetch_service = service;
        }
        true
    }

    /// The records before the one an introduction carries (field 5, oldest first), which its receiver may never have had:
    /// without them a RelaySet past version 1 waits for its parent for good (MULTI_RELAY 2.1). They carry no signature
    /// of their own. The signed record names its parent's hash, that one the next, so each is what the device signed for.
    fn adopt_earlier_sets(&mut self, conv: &str, p: &V, earlier: &[Vec<u8>]) {
        let Some(rel) = self.st.app.relationships.get_mut(conv) else {
            return;
        };
        let Some((tip, signer)) =
            (p.get(1).and_then(|x| x.b()).ok()).and_then(|s| Self::verified_peer_set(rel, s))
        else {
            return;
        };
        let (mut child, mut line) = (tip, vec![]);
        for body in earlier.iter().rev().take(relayset::MAX_NODES) {
            let Ok(rec) = Record::from_body(body) else {
                return;
            };
            if child.previous != Some(rec.hash())
                || rec.version.checked_add(1) != Some(child.version)
            {
                return;
            }
            line.push(Node::from_record(&rec, &signer));
            child = rec;
        }
        for node in line.into_iter().rev() {
            rel.peer_lineage.offer(node);
        }
    }

    /// The introductions in an account update (field 4), after the head they depend on has been refreshed.
    pub(super) fn adopt_intros(&mut self, conv: &str, p: &V) {
        let Some(list) = p.opt(4).and_then(|x| x.a().ok()) else {
            return;
        };
        for intro in list.iter().take(MAX_DEVICES) {
            let _ = self.adopt_intro(conv, intro, false);
        }
        self.flush_waiting(conv);
        self.start_missing_sessions(conv);
    }

    /// TEST ONLY (`test-loopback`): adopt the introduction of one of our own other devices, which the device-link
    /// ceremony will supply to the approving device.
    #[cfg(feature = "test-loopback")]
    pub fn debug_adopt_sibling_intro(&mut self, conv: &str, intro: &[u8]) -> Result<(), CoreError> {
        let v = cbor::decode(intro).map_err(|_| CoreError::Invalid("intro"))?;
        self.sync_own_head();
        if !self.adopt_intro(conv, &v, true) {
            return Err(CoreError::Invalid("intro not adopted"));
        }
        self.flush_waiting(conv);
        self.start_missing_sessions(conv);
        Ok(())
    }
}
