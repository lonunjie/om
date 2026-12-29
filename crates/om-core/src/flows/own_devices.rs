// SPDX-License-Identifier: MPL-2.0
//! What this account's own devices tell each other about chats (ADR-0378): the lane between them, which carries control
//! messages and no conversation, and the handover of a chat that began after the devices were linked.
//!
//! The rule is one sentence: a device owes every other eligible device of the account each chat it holds, until it knows
//! that device's routes in that chat. Who began the chat does not matter, and nothing here grants authority: a chat is
//! taken only from an eligible device of our own verified head, and the contact accepts our other device only because
//! that same head lists it.

use super::*;
use crate::groups::GroupError;
use crate::groups::carriage::{self, LaneBody};

/// The in-session payload kind of these records, accepted only from another device of our own account. A client that does
/// not know it ignores it.
pub(super) const KIND_OWN_DEVICES: u64 = 24;
/// The codec family of these records (ADR-0156, ADR-0157), chosen once and never reassigned.
const CODEC: [u8; 32] = [
    0xcd, 0x49, 0xa6, 0x52, 0x30, 0xfa, 0x21, 0xc2, 0x12, 0x72, 0x44, 0x55, 0x34, 0xde, 0x16, 0xea,
    0xba, 0x8c, 0x2a, 0x46, 0x55, 0xb6, 0x77, 0x6d, 0x7c, 0xc5, 0x8c, 0xbe, 0xaf, 0x5d, 0xdf, 0xc8,
];
const CODEC_MAJOR: u64 = 1;
/// A chat handed over: `{0: 24, 1: codec, 2: 1, 3: account, 4: 1, 5: entry}`; the entry is the ceremony's.
const OP_OFFER: u64 = 1;
/// The answer to it: `{.., 4: 2, 5: conversation, 6: introduction}`.
const OP_TAKEN: u64 = 2;
/// Our introduction into the lane, repeated until it is answered, and the answer: `{.., 4: 3 or 4, 5: lane, 6: introduction}`.
const OP_HELLO: u64 = 3;
const OP_HELLO_BACK: u64 = 4;
/// A step of bringing another device into a group (ADR-0380): `{.., 4: 5, 5: event}`. The event is a group invitation or
/// its answer as between contacts (kinds 15 to 17), with the account's own id in place of the conversation's.
const OP_GROUP: u64 = 5;
/// `offer_at_ms` of a device in the lane that answered: nothing is owed to it there.
const MET: u64 = u64::MAX;
const MAX_PER_PASS: usize = 4;
/// A chat not taken is offered again after this long, then after twice as long each time up to the maximum. A copy waits
/// at the Home for a week, so the repeats only cover a lost one or a device that had no mailbox to give.
const FIRST_RETRY_MS: u64 = 30_000;
const MAX_RETRY_MS: u64 = 6 * 60 * 60 * 1000;
/// The lane's part of an approval stays small beside the account's chain; past it the lane goes without the other
/// devices' routes, which arrive in the lane itself.
const MAX_LANE_ENTRY: usize = 32_768;

fn retry_after(offers: u32) -> u64 {
    FIRST_RETRY_MS
        .saturating_mul(1 << offers.min(16))
        .min(MAX_RETRY_MS)
}

/// A chat in a state another device can take: bound, in use, and not in the middle of a recovery or a relink.
fn can_hand_over(r: &Relationship) -> bool {
    r.state == RelState::Active
        && !r.blocked
        && r.canon_id.is_some()
        && r.relink.is_none()
        && r.peer_closed_at.is_none()
        && !r.peer_recovery.iter().any(PeerRecoveryRec::is_live)
}

/// The relationship without anything private to one device: its keys, routes, session replay state and messages.
fn stripped(rel: &Relationship) -> Relationship {
    let mut r = rel.clone();
    r.messages.clear();
    r.seen_envelopes.clear();
    r.replay.clear();
    r.held.clear();
    r.my_boxes.clear();
    r.my_delivery.clear();
    r.my_relays = RelaySet::default();
    r.my_lineage = Lineage::default();
    r.my_mailbox = String::new();
    r.set_resend = None;
    r.bootstrap = None;
    r.pending_bind = None;
    r.nickname = None; // ADR-0215 preferences have their own causal records.
    r.route_health.clear();
    r.head_asked_ms = 0;
    r.head_dirty = false;
    r.head_sent_ms = 0;
    r.hlc_ms = 0;
    r.hlc_logical = 0;
    r.equivocated.clear();
    // ADR-0285: failures, kept copies and answers are this device's; only the floors carry over (never lower).
    r.reset = ResetState {
        floor: std::mem::take(&mut r.reset.floor),
        ..ResetState::default()
    };
    r.multi.waiting = false;
    r.multi.in_view = false;
    for d in r
        .multi
        .extra
        .values_mut()
        .chain(r.multi.siblings.values_mut())
    {
        d.fetching = false;
        d.route_health.clear();
        d.offer_at_ms = 0;
        d.offers = 0;
    }
    r
}

/// `{1: conversation, 2: the stripped record, 3: our introduction}`, or `None` when it does not fit one message.
pub(super) fn handover_entry(rel: &Relationship, intro: Vec<u8>) -> Option<Vec<u8>> {
    let json = serde_json::to_vec(&stripped(rel)).ok()?;
    let entry = cbor::encode(&V::M(vec![
        (1, V::T(rel.id.clone())),
        (2, V::B(json)),
        (3, V::B(intro)),
    ]));
    (entry.len() + 512 <= ceremony::MAX_MSG).then_some(entry)
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// The records whose sessions can carry a control message to another device of ours: the lane first, then the chats,
    /// blocked ones last.
    pub(super) fn sibling_paths(&self) -> Vec<String> {
        // A blocked chat still carries what is only between our own devices, and may be the one way there, not least for
        // the block itself. Nothing on these paths reaches the contact.
        let mut v: Vec<(bool, bool, String)> = self
            .st
            .app
            .relationships
            .values()
            .filter(|r| matches!(r.state, RelState::Active | RelState::OwnDevices))
            .map(|r| (r.blocked, r.state != RelState::OwnDevices, r.id.clone()))
            .collect();
        v.sort();
        v.into_iter().map(|(.., id)| id).collect()
    }

    fn lane(&self) -> Option<&Relationship> {
        let app = &self.st.app;
        (app.relationships.values()).find(|r| r.state == RelState::OwnDevices)
    }

    /// Our introduction into a conversation: our current signed routes and their keys, and where and with what
    /// capability our key bundle is fetched.
    pub(super) fn my_intro(&mut self, conv: &str) -> Option<Vec<u8>> {
        let rel = self.st.app.relationships.get(conv)?.clone();
        let me = self.st.device.as_ref()?.device_id;
        let (signed, records) = self.current_set(&rel)?;
        let fetch = self.reset_fetch(conv)?;
        let mut m = vec![
            (0, V::B(me.to_vec())),
            (1, V::B(signed)),
            (2, V::A(records.into_iter().map(V::B).collect())),
        ];
        if let Some(service) = fetch.service {
            m.push((3, V::T(service)));
        }
        m.push((4, V::B(unhex(&fetch.capability).ok()?)));
        let earlier = self.earlier_sets(&rel);
        if !earlier.is_empty() {
            m.push((5, V::A(earlier)));
        }
        Some(cbor::encode(&V::M(m)))
    }

    /// The bodies of our RelaySet records before the effective one, oldest first: a device that joins a chat now has none
    /// of them, and a record whose parent it lacks would wait for good (MULTI_RELAY 2.1).
    pub(super) fn earlier_sets(&self, rel: &Relationship) -> Vec<V> {
        let Some((head, ..)) = self.acs_head() else {
            return vec![];
        };
        let mut at = rel.my_lineage.effective(|s| Self::signer_ok(&head, s));
        let mut out = vec![];
        while let Some(node) = at
            .and_then(|n| n.previous.as_ref())
            .and_then(|p| rel.my_lineage.get(p))
        {
            let previous = node.previous.as_ref().and_then(|p| h32(p).ok());
            let Some(rec) = Record::new(node.version, previous, node.entries.clone()) else {
                break;
            };
            out.push(V::B(rec.body()));
            at = Some(node);
        }
        out.reverse();
        out
    }

    /// Give `rel` a receive side of its own on this device: one mailbox, its key and the first signed RelaySet.
    fn open_receive_side(&mut self, rel: &mut Relationship) -> Option<()> {
        let (mailbox, route) = self.take_route()?;
        let key = self.new_delivery_key(&route, DELIVERY_KEY_TTL_S);
        let (_, node) = self.genesis_set(&route)?;
        rel.my_mailbox = hex(&mailbox);
        rel.my_relays = RelaySet::single(route.clone());
        rel.my_boxes = vec![MyBox {
            mailbox: hex(&mailbox),
            route,
            retired_at_ms: None,
            drain_until_ms: 0,
            retired_version: 0,
            acked: false,
            closed: false,
        }];
        rel.my_lineage = Lineage {
            nodes: vec![node],
            pending: vec![],
        };
        rel.my_delivery = vec![key];
        rel.created_at = self.now_ms;
        Some(())
    }

    /// Take a record another device of ours (`from`) handed over and set up our side of it. `None` leaves no record.
    pub(super) fn take_handover(
        &mut self,
        entry: &[u8],
        from: &str,
        want: RelState,
    ) -> Option<String> {
        let v = cbor::decode(entry).ok()?;
        let conv = v.get(1).ok()?.t().ok()?.to_string();
        let sent: Relationship = serde_json::from_slice(v.get(2).ok()?.b().ok()?).ok()?;
        let intro = cbor::decode(v.get(3).ok()?.b().ok()?).ok()?;
        let app = &self.st.app;
        if conv.is_empty()
            || conv.len() > 64
            || sent.id != conv
            || sent.state != want
            || sent.blocked
            || sent.canon_id.is_none()
            || (app.relationships.values()).any(|r| r.id == conv || r.canon_id == sent.canon_id)
            || hex(intro.get(0).ok()?.b().ok()?) != from
        {
            return None;
        }
        let mut rel = stripped(&sent);
        let me = hex(&self.st.device.as_ref()?.device_id);
        if want == RelState::Active {
            // The peer's head is pinned exactly like a first contact's: K7, verified against its own credentials.
            let body = hb(&rel.peer_acs_body).ok()?;
            let creds = (rel.peer_credentials.iter())
                .map(|c| unhex(c).ok())
                .collect::<Option<Vec<_>>>()?;
            self.st.device.as_mut()?.trust_peer(body, creds).ok()?;
        }
        self.open_receive_side(&mut rel)?;
        // The sender's own introduction is verified against our head; our own entry in its record means nothing here.
        rel.multi.siblings.remove(from);
        rel.multi.siblings.remove(&me);
        self.st.app.relationships.insert(conv.clone(), rel);
        self.sync_own_head();
        if !self.adopt_intro(&conv, &intro, true) {
            self.st.app.relationships.remove(&conv);
            return None;
        }
        Some(conv)
    }

    /// Another device of ours introduced itself into a chat we hold: what waited for it goes out, and the contact learns
    /// its routes and where to fetch its keys, authenticated by our head.
    pub(super) fn announce_own_device(&mut self, conv: &str, intro: Vec<u8>) {
        self.flush_waiting(conv);
        self.start_missing_sessions(conv);
        self.send_account_update(conv, None, std::slice::from_ref(&intro));
        // The contact may use several devices, and each of them sends its own copies.
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return;
        };
        let others: Vec<String> = (self.conv_devices(&rel).into_iter())
            .filter(|(_, sibling)| !sibling)
            .map(|(d, _)| d)
            .collect();
        if others.is_empty() {
            return;
        }
        let Some(payload) = self.acs_update_payload(None, &[intro]) else {
            return;
        };
        for dev in others {
            if self.ensure_dev(conv, &dev, false) {
                let purpose = Purpose::DepositAcs {
                    conversation_id: conv.to_string(),
                };
                self.with_dev(conv, &dev, |tx| tx.send_control(conv, &payload, purpose));
            }
        }
    }

    // ------------------------------------------------------------------------------------------------ the lane

    /// The lane between the account's devices, opened when the first link is offered, so the capability to fetch our keys
    /// is at the Home before the new device needs it. `None` when there is no mailbox for it: a link does not depend on it.
    pub(super) fn open_lane(&mut self) -> Option<String> {
        if let Some(r) = self.lane() {
            return Some(r.id.clone());
        }
        #[cfg(feature = "test-loopback")]
        if crate::runtime::TEST_NO_LANE.load(std::sync::atomic::Ordering::SeqCst) {
            return None;
        }
        let tag = hex(&arr32(self.rng));
        let id = format!("own-{}", &tag[..16]);
        let mut rel = Relationship::own_devices(id.clone(), tag, self.now_ms);
        self.open_receive_side(&mut rel)?;
        self.st.app.relationships.insert(id.clone(), rel);
        self.reset_fetch(&id);
        Some(id)
    }

    /// The lane as an entry for the device being approved.
    pub(super) fn lane_entry(&mut self) -> Option<Vec<u8>> {
        let id = self.open_lane()?;
        let intro = self.my_intro(&id)?;
        let mut rel = self.st.app.relationships.get(&id)?.clone();
        let entry = handover_entry(&rel, intro.clone());
        if entry.as_ref().is_some_and(|e| e.len() <= MAX_LANE_ENTRY) {
            return entry;
        }
        rel.multi.siblings.clear();
        handover_entry(&rel, intro).filter(|e| e.len() <= MAX_LANE_ENTRY)
    }

    /// New device: join the lane the approving device sent, and open a session with every device in it. With chats still to
    /// come (`more`) the approving device opens the session itself, in the first of them, so we give it time first: two
    /// sessions opened at once cost whatever was sent on the one that loses (K4).
    pub(super) fn take_lane(&mut self, entry: &[u8], approver: &str, more: bool) {
        if self.lane().is_some() {
            return;
        }
        let Some(id) = self.take_handover(entry, approver, RelState::OwnDevices) else {
            return;
        };
        let later = self.now_ms.saturating_add(FIRST_RETRY_MS);
        if more && let Some(s) = self.sibling_mut(&id, approver) {
            s.offer_at_ms = later;
        }
        self.maintain_lane();
    }

    fn sibling_mut(&mut self, conv: &str, dev: &str) -> Option<&mut PeerDev> {
        let rel = self.st.app.relationships.get_mut(conv)?;
        rel.multi.siblings.get_mut(dev)
    }

    /// Introduce ourselves to every device whose lane routes we know and that has not answered: in the session with it, or
    /// after opening one with the capability its own introduction carried.
    fn maintain_lane(&mut self) {
        let now = self.now_ms;
        let Some(lane) = self.lane() else {
            return;
        };
        let id = lane.id.clone();
        let owed: Vec<(String, bool)> = (self.conv_devices(lane).into_iter())
            .filter_map(|(d, _)| {
                let s = lane.multi.siblings.get(&d)?;
                let due = !s.relays.is_empty() && s.offer_at_ms <= now && !s.fetching;
                let ik = h32(&s.ik).ok()?;
                due.then(|| {
                    (
                        d,
                        self.st.device.as_ref().is_some_and(|m| m.has_session(&ik)),
                    )
                })
            })
            .collect();
        for (dev, session) in owed {
            self.count_offer(&id, &dev);
            if session {
                self.send_intro(OP_HELLO, &id, &dev);
            } else {
                self.want_session(&id, &dev);
            }
        }
    }

    /// A session opened from the lane starts with our whole introduction, so that device can also start one with us, and
    /// tell a device linked later how to reach us. `false` when `conv` is a chat.
    pub(super) fn introduce_in_lane(&mut self, conv: &str, dev: &str) -> bool {
        let lane = self.lane().is_some_and(|r| r.id == conv);
        if lane {
            self.send_intro(OP_HELLO, conv, dev);
        }
        lane
    }

    // ------------------------------------------------------------------------------------------------ chats

    /// Offer each chat to the devices of ours that are not in it yet. Run on the host's poll cycle.
    pub(crate) fn maintain_own_devices(&mut self) {
        let Some(d) = self.st.device.as_ref() else {
            return;
        };
        let others: Vec<(String, [u8; 32])> = (d.peer_devices.iter())
            .filter(|p| p.3 && p.1 == d.account_id && p.2 != d.device_id)
            .map(|p| (hex(&p.2), p.0))
            .collect();
        if others.is_empty() || self.st.app.retirement.is_some() {
            return;
        }
        self.maintain_lane();
        let now = self.now_ms;
        for (dev, ik) in &others {
            // Without a session or a route there is no way to that device yet, and nothing to count as an attempt.
            let reached = |r: &Relationship| {
                r.carries_control()
                    && (r.multi.siblings.get(dev)).is_some_and(|s| !s.relays.is_empty())
            };
            let session = (self.st.device.as_ref()).is_some_and(|d| d.has_session(ik));
            if !session || !self.st.app.relationships.values().any(reached) {
                continue;
            }
            let pending = self.st.app.outbox.iter().any(|e| {
                matches!(&e.purpose, Purpose::DepositPreference { device_id, .. } if device_id == dev)
            });
            if pending {
                continue;
            }
            let due: Vec<String> = (self.st.app.relationships.values())
                .filter(|r| can_hand_over(r))
                .filter(|r| {
                    (r.multi.siblings.get(dev))
                        .is_none_or(|s| s.relays.is_empty() && s.offer_at_ms <= now)
                })
                .map(|r| r.id.clone())
                .take(MAX_PER_PASS)
                .collect();
            for conv in due {
                self.offer_chat(&conv, dev);
            }
        }
    }

    /// One more attempt at `dev` in `conv`; the next is due later than the last one was.
    fn count_offer(&mut self, conv: &str, dev: &str) {
        let now = self.now_ms;
        if let Some(s) = self.sibling_mut(conv, dev) {
            s.offer_at_ms = now.saturating_add(retry_after(s.offers));
            s.offers = s.offers.saturating_add(1);
        }
    }

    fn offer_chat(&mut self, conv: &str, dev: &str) {
        if !self.ensure_dev(conv, dev, true) {
            return;
        }
        // Counted before the send, so a chat that cannot be packed is not packed again on every cycle.
        self.count_offer(conv, dev);
        let Some(entry) = self.my_intro(conv).and_then(|intro| {
            let rel = self.st.app.relationships.get(conv)?;
            handover_entry(rel, intro)
        }) else {
            return;
        };
        self.send_record(dev, vec![(4, V::U(OP_OFFER)), (5, V::B(entry))]);
    }

    fn send_intro(&mut self, op: u64, conv: &str, dev: &str) {
        if let Some(intro) = self.my_intro(conv) {
            self.send_record(
                dev,
                vec![(4, V::U(op)), (5, V::T(conv.to_string())), (6, V::B(intro))],
            );
        }
    }

    /// Hand a group invitation or its answer to the device of ours it is for. `relationship_unavailable`: there is no way
    /// to it now, and nothing was sent.
    pub(crate) fn own_group_lane(&mut self, dev: &str, body: &LaneBody) -> Result<(), GroupError> {
        let no = GroupError("relationship_unavailable");
        let (account, me) =
            (self.st.device.as_ref()).map_or(Err(no), |d| Ok((d.account_id, d.device_id)))?;
        let reached = (self.acs_head())
            .is_some_and(|(head, ..)| h16(dev).is_ok_and(|d| preferences::eligible(&head, &d)));
        if !reached {
            return Err(no);
        }
        let clock = Hlc::next(
            Hlc {
                physical_ms: 0,
                logical: 0,
            },
            self.now_ms,
        );
        let event = carriage::lane_event(self.rand16(), account, account, me, clock, body)?;
        if self.send_record(dev, vec![(4, V::U(OP_GROUP)), (5, V::B(event))]) {
            Ok(())
        } else {
            Err(no)
        }
    }

    fn on_own_group(&mut self, sender: &[u8; 16], account: [u8; 32], bytes: &[u8]) -> Option<()> {
        let (ev, body) = carriage::parse_lane_event(bytes).ok()?;
        if ev.conversation_id != account
            || ev.author_account != account
            || ev.author_device != *sender
        {
            return None;
        }
        // What the group layer refuses is dropped whole; the other device repeats what still matters.
        let before = self.st.app.group_carriage.clone();
        let now_s = self.now_s();
        let done = (self.st.app).carry_own_lane_in(&ev.event_id, sender, body, now_s);
        if done.is_err() {
            self.st.app.group_carriage = before;
        }
        Some(())
    }

    fn send_record(&mut self, dev: &str, fields: Vec<(u64, V)>) -> bool {
        let Some(account) = self.st.device.as_ref().map(|d| d.account_id) else {
            return false;
        };
        let mut m = vec![
            (0, V::U(KIND_OWN_DEVICES)),
            (1, V::B(CODEC.to_vec())),
            (2, V::U(CODEC_MAJOR)),
            (3, V::B(account.to_vec())),
        ];
        m.extend(fields);
        self.deliver_sibling(dev, &cbor::encode(&V::M(m)), true)
    }

    /// A record from another device of ours. `None` refuses it: it is malformed, or the sender or this device is not an
    /// eligible device of the verified head. A chat that cannot be taken now is left alone, and offered again. Records of
    /// an unknown codec are ignored whole.
    pub(super) fn on_own_devices(&mut self, sender: &[u8; 16], p: &V) -> Option<()> {
        if p.get(1).and_then(|v| v.b32()).ok() != Some(CODEC)
            || p.get(2).and_then(|v| v.u()).ok() != Some(CODEC_MAJOR)
        {
            return Some(());
        }
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if p.get(3).ok()?.b32().ok()? != head.account_id
            || sender == &me
            || !preferences::eligible(&head, sender)
            || !preferences::eligible(&head, &me)
        {
            return None;
        }
        let dev = hex(sender);
        match p.get(4).ok()?.u().ok()? {
            OP_OFFER => {
                let entry = p.get(5).ok()?.b().ok()?;
                let v = cbor::decode(entry).ok()?;
                let conv = v.get(1).ok()?.t().ok()?.to_string();
                if let Some(rel) = self.st.app.relationships.get(&conv) {
                    // We hold it (both devices took it from a third, or our answer was lost): meet in it.
                    let intro = cbor::decode(v.get(3).ok()?.b().ok()?).ok()?;
                    if !can_hand_over(rel) || hex(intro.get(0).ok()?.b().ok()?) != dev {
                        return Some(());
                    }
                    if !self.adopt_intro(&conv, &intro, true) {
                        return None;
                    }
                    self.flush_waiting(&conv);
                } else {
                    let sent: Relationship =
                        serde_json::from_slice(v.get(2).ok()?.b().ok()?).ok()?;
                    // The person blocked this contact here: another device does not bring them back.
                    let blocked = (self.st.app.relationships.values())
                        .any(|r| r.blocked && r.peer_account_id == sent.peer_account_id)
                        || self.st.app.blocked_elsewhere(&sent.peer_account_id);
                    if blocked
                        || !can_hand_over(&sent)
                        || (self.take_handover(entry, &dev, RelState::Active)).is_none()
                    {
                        return Some(());
                    }
                }
                self.send_intro(OP_TAKEN, &conv, &dev);
            }
            OP_GROUP => {
                let event = p.get(5).ok()?.b().ok()?;
                self.on_own_group(sender, head.account_id, event)?;
            }
            op @ (OP_TAKEN | OP_HELLO | OP_HELLO_BACK) => {
                let conv = p.get(5).ok()?.t().ok()?.to_string();
                let bytes = p.get(6).ok()?.b().ok()?.to_vec();
                let intro = cbor::decode(&bytes).ok()?;
                if hex(intro.get(0).ok()?.b().ok()?) != dev {
                    return None;
                }
                let Some(rel) = self.st.app.relationships.get(&conv) else {
                    return Some(());
                };
                let chat = op == OP_TAKEN;
                let want = if chat {
                    RelState::Active
                } else {
                    RelState::OwnDevices
                };
                if rel.blocked || rel.state != want {
                    return Some(());
                }
                let known = (rel.multi.siblings.get(&dev)).is_some_and(|s| !s.relays.is_empty());
                if !self.adopt_intro(&conv, &intro, true) {
                    return None;
                }
                if chat && !known {
                    self.announce_own_device(&conv, bytes);
                } else if !chat {
                    if let Some(s) = self.sibling_mut(&conv, &dev) {
                        s.offer_at_ms = MET;
                    }
                    if op == OP_HELLO {
                        self.send_intro(OP_HELLO_BACK, &conv, &dev);
                    }
                }
            }
            _ => {}
        }
        Some(())
    }
}
