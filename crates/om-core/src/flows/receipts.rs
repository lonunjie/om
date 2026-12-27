// SPDX-License-Identifier: MPL-2.0
//! Receipts between two people (EVENT_MODEL `receipt.update`, ADR-0387, ADR-0388). A new message is owed one receipt; the
//! owed ids of a conversation go out together, at most once in [`PACE_MS`], to the device that wrote them. They travel as
//! a quiet deposit, which a Beacon never turns into a notice. A Beacon that does not know quiet deposits answers
//! `not_found` and stores nothing: its receipts then wait and follow our next message, so they never make a notice alone.
//!
//! With read receipts on, a message that arrived meanwhile is owed a second one, `read`, once its chat was in front of the
//! person. `read` says `delivered` too, so it takes the place of one that has not left yet.

use super::*;
use std::collections::{BTreeMap, BTreeSet};

/// The first receipt of a conversation goes at once; the ones after it wait this long, and go together.
const PACE_MS: u64 = 30_000;
/// The wait after one that did not get through: offline, or a Beacon that holds back what can wait (ADR-0356).
const RETRY_MS: u64 = 5 * 60_000;
/// How long a Beacon that refused a quiet deposit is taken to be an older one before it is asked again.
const LOUD_MS: u64 = 24 * 60 * 60 * 1000;
/// `receipt.update` names 1 to 256 events.
const MAX_IDS: usize = 256;
const DELIVERED: u64 = 1;
pub(super) const READ: u64 = 2;

impl AppState {
    /// `event_id` (hex) by `device` was accepted for the first time: it is owed a receipt.
    pub(super) fn owe_receipt(&mut self, conv: &str, device: &[u8; 16], event_id: &str) {
        if !self.sends_receipts() {
            return;
        }
        let reads = self.tells_read();
        let r = self.receipts.entry(conv.to_string()).or_default();
        owe(&mut r.owed, &hex(device), [event_id.to_string()]);
        if reads {
            owe(&mut r.unseen, &hex(device), [event_id.to_string()]);
        }
    }

    /// Whether read receipts are sent and shown now: the person's switch, at a level that sends receipts at all.
    pub(crate) fn tells_read(&self) -> bool {
        self.read_receipts && self.sends_receipts()
    }

    pub(crate) fn read_receipts_view(&self) -> crate::api::ReadReceiptsView {
        crate::api::ReadReceiptsView {
            on: self.tells_read(),
            available: self.sends_receipts(),
        }
    }

    /// Receipts are a normal choice at Recommended; the stronger levels send none (SECURITY_PRIVACY_PROFILES).
    pub(super) fn sends_receipts(&self) -> bool {
        crate::api::PrivacyPolicyLevel::rank(self.privacy_level) == 0
    }
}

impl<R: CryptoRng + RngCore> Tx<'_, R> {
    /// The read receipts switch. Turned off, what was read but not told yet is told as delivered only. Turned on, it
    /// covers what arrives from now on: nothing that was already here is told later.
    pub(super) fn set_read_receipts(&mut self, on: bool) -> OutcomeClass {
        let app = &mut self.st.app;
        if on && !app.sends_receipts() {
            return OutcomeClass::Rejected {
                reason: RejectReason::PolicyDenied,
            };
        }
        app.read_receipts = on;
        if !on {
            for r in app.receipts.values_mut() {
                r.unseen.clear();
                for (dev, ids) in std::mem::take(&mut r.read) {
                    owe(&mut r.owed, &dev, ids);
                }
            }
        }
        OutcomeClass::Committed
    }

    /// The chat is in front of the person: what arrived there and still stands is read.
    pub(super) fn mark_seen(&mut self, conv: &str) -> OutcomeClass {
        let app = &self.st.app;
        if !app.relationships.contains_key(conv) && !app.group_msgs.contains_key(conv) {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        }
        // Our other devices learn that it was read (ADR-0409), whether receipts are on or not.
        self.note_seen(conv);
        let app = &mut self.st.app;
        let Some(rel) = app.relationships.get(conv) else {
            return OutcomeClass::Committed; // a group: no receipts
        };
        if let Some(r) = app.receipts.get_mut(conv) {
            for (dev, mut ids) in std::mem::take(&mut r.unseen) {
                // Deleted or expired before it was seen: it was never read.
                ids.retain(|i| {
                    let id = format!("msg-{i}");
                    rel.messages.iter().any(|m| m.id == id && !m.deleted)
                });
                if let Some(o) = r.owed.get_mut(&dev) {
                    o.retain(|i| !ids.contains(i));
                    if o.is_empty() {
                        r.owed.remove(&dev);
                    }
                }
                owe(&mut r.read, &dev, ids);
            }
        }
        OutcomeClass::Committed
    }

    /// Send the receipts that are due. Runs with every transaction, so no timer lives in Core.
    pub(crate) fn maintain_receipts(&mut self) {
        if self.st.app.receipts.is_empty() {
            return;
        }
        let sends = self.st.app.sends_receipts();
        let app = &mut self.st.app;
        app.receipts.retain(|conv, r| {
            if !sends || app.relationships.get(conv).is_none_or(|rel| rel.blocked) {
                r.owed.clear();
                r.read.clear();
                r.unseen.clear();
            }
            // An empty record is kept only for what it still remembers.
            !r.owed.is_empty()
                || !r.read.is_empty()
                || !r.unseen.is_empty()
                || waits(r.next_ms, self.now_ms, RETRY_MS)
                || waits(r.loud_until_ms, self.now_ms, LOUD_MS)
        });
        let due: Vec<(String, String, bool)> = self
            .st
            .app
            .receipts
            .iter()
            .flat_map(|(conv, r)| {
                let loud = waits(r.loud_until_ms, self.now_ms, LOUD_MS);
                let paced = waits(r.next_ms, self.now_ms, RETRY_MS);
                // One receipt for each device at a time: `read` first, `delivered` with the next.
                let devs: BTreeSet<_> = r.owed.keys().chain(r.read.keys()).collect();
                devs.into_iter()
                    .filter(|dev| {
                        if loud {
                            self.message_leaves_for(conv, dev)
                        } else {
                            !paced && !self.receipt_in_outbox(conv)
                        }
                    })
                    .map(|dev| (conv.clone(), dev.clone(), loud))
                    .collect::<Vec<_>>()
            })
            .collect();
        for (conv, dev, loud) in due {
            let gone = !self.send_receipt(&conv, &dev, loud);
            if let Some(r) = self.st.app.receipts.get_mut(&conv) {
                r.next_ms = self.now_ms + PACE_MS;
                if gone {
                    r.owed.remove(&dev);
                    r.read.remove(&dev);
                    r.unseen.remove(&dev);
                }
            }
        }
    }

    fn receipt_in_outbox(&self, conv: &str) -> bool {
        self.st.app.outbox.iter().any(|e| {
            matches!(&e.purpose, Purpose::DepositReceipt { conversation_id, .. } if conversation_id == conv)
        })
    }

    /// Whether a message of ours to that very device waits in the outbox: the receipt goes right behind it.
    fn message_leaves_for(&self, conv: &str, dev: &str) -> bool {
        let first = self
            .st
            .app
            .relationships
            .get(conv)
            .is_some_and(|r| r.peer_device_id == dev);
        self.st.app.outbox.iter().any(|e| match &e.purpose {
            Purpose::DepositMessage {
                conversation_id, ..
            } => first && conversation_id == conv,
            Purpose::DepositFan {
                conversation_id,
                device_id,
                ..
            } => conversation_id == conv && device_id == dev,
            _ => false,
        })
    }

    /// Queue one receipt for what `dev` is owed. `false` when that device can no longer be sent to at all.
    fn send_receipt(&mut self, conv: &str, dev: &str, loud: bool) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return false;
        };
        // As for a message: nothing is encrypted for a contact whose account is being recovered (ADR-0190 section 5).
        if rel.state != RelState::Active || rel.peer_recovery.iter().any(PeerRecoveryRec::is_live) {
            return true;
        }
        self.with_dev(conv, dev, |tx| tx.send_receipt_here(conv, dev, loud))
            .unwrap_or(false)
    }

    fn send_receipt_here(&mut self, conv: &str, dev: &str, loud: bool) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        if !self.cur_device_eligible(&rel) {
            return false;
        }
        let (Some(canon), Some((author_account, author_device))) = (
            rel.canon_id.as_deref().and_then(|c| h32(c).ok()),
            self.st.device.as_ref().map(|d| (d.account_id, d.device_id)),
        ) else {
            return false;
        };
        let owed = self.st.app.receipts.get(conv);
        let read = owed.is_some_and(|r| r.read.contains_key(dev));
        let ids: Vec<Hex> = owed
            .and_then(|r| if read { &r.read } else { &r.owed }.get(dev))
            .map(|o| o.iter().take(MAX_IDS).cloned().collect())
            .unwrap_or_default();
        // The ids are a canonical set: sorted, each once.
        let set: BTreeSet<_> = ids.iter().filter_map(|i| hb(i).ok()).collect();
        let named: Vec<V> = set.into_iter().map(V::B).collect();
        if named.is_empty() {
            return false;
        }
        let clock = Hlc::next(
            Hlc {
                physical_ms: rel.hlc_ms,
                logical: rel.hlc_logical,
            },
            self.now_ms,
        );
        let payload = events::Header {
            event_id: self.rand16(),
            conversation_id: canon,
            author_account,
            author_device,
            clock,
            kind: events::K_RECEIPT,
            body: V::M(vec![
                (0, V::U(if read { READ } else { DELIVERED })),
                (1, V::A(named)),
            ]),
        }
        .encode();
        let sent = ids.len();
        let purpose = Purpose::DepositReceipt {
            conversation_id: conv.to_string(),
            device_id: dev.to_string(),
            ids,
            read,
        };
        if !self.send_control(conv, &payload, purpose) {
            return true; // no usable key or route now: they stay owed
        }
        if let Some(e) = self.st.app.outbox.last_mut() {
            // A receipt is not worth another route: a refusal must never mark a route bad for messages.
            e.failover = None;
            if let NetCall::Deposit { quiet, .. } = &mut e.call {
                *quiet = !loud;
            }
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.hlc_ms = clock.physical_ms;
            r.hlc_logical = clock.logical;
        }
        if let Some(r) = self.st.app.receipts.get_mut(conv) {
            let from = if read { &mut r.read } else { &mut r.owed };
            if let Some(o) = from.get_mut(dev) {
                o.drain(..sent);
                if o.is_empty() {
                    from.remove(dev);
                }
            }
        }
        true
    }

    /// A receipt did not get through: owe its ids again. It never waits in the outbox, where it would keep the app asking.
    /// With `unknown`, the Beacon does not know quiet deposits and stored nothing: they go behind our next message.
    pub(super) fn owe_again(
        &mut self,
        conv: &str,
        dev: &str,
        ids: &[Hex],
        read: bool,
        unknown: bool,
    ) {
        let now = self.now_ms;
        // Read receipts may have been turned off meanwhile.
        let read = read && self.st.app.tells_read();
        let r = self.st.app.receipts.entry(conv.to_string()).or_default();
        if unknown {
            r.loud_until_ms = now + LOUD_MS;
        } else {
            r.next_ms = now + RETRY_MS;
        }
        let to = if read { &mut r.read } else { &mut r.owed };
        to.entry(dev.to_string())
            .or_default()
            .splice(0..0, ids.iter().cloned());
    }
}

fn owe(to: &mut BTreeMap<Hex, Vec<Hex>>, dev: &str, ids: impl IntoIterator<Item = Hex>) {
    let mut ids = ids.into_iter().peekable();
    if ids.peek().is_some() {
        to.entry(dev.to_string()).or_default().extend(ids);
    }
}

/// Whether `until` is still ahead. A clock that was set back never makes a wait longer than `most`.
fn waits(until: u64, now: u64, most: u64) -> bool {
    until > now && until - now <= most
}
