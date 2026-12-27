// SPDX-License-Identifier: MPL-2.0
//! ADR-0409: a chat read on one of the account's devices is read on the others.
//!
//! When a chat is in front of the person, the device tells the account's other devices how far that goes: the event time of
//! the newest message of theirs in it. That time comes with the event, so every device that holds the message agrees on it.
//! The note is a preference record with its own codec (kind 14, ADR-0156), sent only to the account's own devices, never
//! announced by a Beacon; a client that does not know it consumes and ignores it:
//! `{0: 14, 1: codec, 2: 1, 3: account_id, 4: chat key, 5: up to (ms)}`.
//!
//! It follows the privacy level read receipts follow (Recommended only), since it too is sent when the person reads. It is
//! not the read receipt: nothing here reaches the other person.
use super::preferences::{KIND_PREFERENCE, eligible, item_key};
use super::*;
use serde::{Deserialize, Serialize};

const SEEN_CODEC: [u8; 32] = [
    0x3d, 0x91, 0x57, 0x0c, 0xe8, 0x4a, 0x2f, 0xb6, 0x71, 0x05, 0xd3, 0x9c, 0x48, 0xfa, 0x1e, 0x63,
    0xa2, 0x7b, 0xc4, 0x08, 0x5e, 0x99, 0x34, 0xdf, 0x6c, 0x12, 0xb0, 0x87, 0x2a, 0xf5, 0x43, 0xce,
];
/// How often the note for one chat is sent again while the person keeps reading it, at most.
const AGAIN_MS: u64 = 30_000;
/// A time further ahead of this device's clock than this is cut back to it (the frozen skew of account-private records).
const SKEW_MS: u64 = 300_000;
/// Group keys start with this; a one-to-one key is the one nickname records use.
const GROUP: &str = "group/";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenRec {
    /// Event time of the newest message of theirs known to have been read, here or on another of our devices.
    up_to_ms: u64,
    /// Read here, and the other devices are still to be told.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    owed: bool,
    #[serde(default)]
    told_ms: u64,
}

pub(super) fn is_seen(p: &V) -> bool {
    p.get(1).and_then(|v| v.b32()).ok() == Some(SEEN_CODEC)
        && p.get(2).and_then(|v| v.u()).ok() == Some(1)
}

impl crate::state::AppState {
    /// `(event time, time this device shows)` of every message of theirs in a chat or group.
    fn incoming_times<'a>(&'a self, conv: &str) -> Box<dyn Iterator<Item = (u64, u64)> + 'a> {
        if let Some(rel) = self.relationships.get(conv) {
            let theirs = rel.messages.iter().filter(|m| !m.outgoing && !m.lane);
            return Box::new(theirs.map(|m| (m.sent_at, m.sent_at)));
        }
        let log = self.group_msgs.get(conv).into_iter().flatten();
        Box::new(log.filter(|m| !m.outgoing).map(|m| (m.clock_ms, m.at_ms)))
    }

    /// Per chat and group, the time (as this device shows it) of the newest message of theirs that was read on any of our
    /// devices. A screen counts everything up to it as read.
    pub(crate) fn seen_marks_view(&self) -> crate::api::SeenMarksView {
        let marks = self
            .seen
            .iter()
            .filter_map(|(conv, rec)| {
                let read = self.incoming_times(conv).filter(|t| t.0 <= rec.up_to_ms);
                Some((conv.clone(), read.map(|t| t.1).max()?))
            })
            .collect();
        crate::api::SeenMarksView { marks }
    }

    fn seen_key(&self, conv: &str) -> Option<String> {
        match self.relationships.get(conv) {
            Some(rel) => item_key(rel),
            None => self
                .group_msgs
                .contains_key(conv)
                .then(|| format!("{GROUP}{conv}")),
        }
    }
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// The chat `conv` is in front of the person: note how far, and owe the other devices the news.
    pub(super) fn note_seen(&mut self, conv: &str) {
        if !self.st.app.sends_receipts() || self.other_own_devices().is_none() {
            return;
        }
        let Some(newest) = self.st.app.incoming_times(conv).map(|t| t.0).max() else {
            return;
        };
        let rec = self.st.app.seen.entry(conv.to_string()).or_default();
        if newest > rec.up_to_ms {
            rec.up_to_ms = newest;
            rec.owed = true;
        }
    }

    /// Tell the other devices what is owed. Runs with every transaction, so no timer lives in Core.
    pub(crate) fn maintain_seen(&mut self) {
        let now = self.now_ms;
        let due: Vec<(String, u64)> = self
            .st
            .app
            .seen
            .iter()
            .filter(|(_, r)| {
                r.owed && (r.told_ms == 0 || now >= r.told_ms.saturating_add(AGAIN_MS))
            })
            .map(|(conv, r)| (conv.clone(), r.up_to_ms))
            .collect();
        if due.is_empty() {
            return;
        }
        let devices = self
            .st
            .app
            .sends_receipts()
            .then(|| self.other_own_devices())
            .flatten();
        for (conv, up_to) in due {
            if let (Some((head, others)), Some(key)) = (&devices, self.st.app.seen_key(&conv)) {
                let payload = cbor::encode(&V::M(vec![
                    (0, V::U(KIND_PREFERENCE)),
                    (1, V::B(SEEN_CODEC.to_vec())),
                    (2, V::U(1)),
                    (3, V::B(head.account_id.to_vec())),
                    (4, V::T(key)),
                    (5, V::U(up_to)),
                ]));
                for dev in others {
                    self.deliver_sibling_as(dev, &payload, |conversation_id| {
                        Purpose::DepositSeen {
                            conversation_id,
                            device_id: dev.clone(),
                        }
                    });
                }
            }
            if let Some(r) = self.st.app.seen.get_mut(&conv) {
                r.owed = false;
                r.told_ms = now;
            }
        }
    }

    /// One of our own devices read a chat.
    pub(super) fn on_seen(&mut self, sender: &[u8; 16], p: &V) -> Option<()> {
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if p.get(3).ok()?.b32().ok()? != head.account_id
            || sender == &me
            || !eligible(&head, sender)
            || !eligible(&head, &me)
        {
            return None;
        }
        let key = p.get(4).ok()?.t().ok().filter(|k| k.len() <= 160)?;
        let conv = match key.strip_prefix(GROUP) {
            Some(group) => self
                .st
                .app
                .group_msgs
                .contains_key(group)
                .then(|| group.to_string()),
            None => (self.st.app.relationships.values())
                .find(|r| item_key(r).as_deref() == Some(key))
                .map(|r| r.id.clone()),
        }?;
        let up_to = p
            .get(5)
            .ok()?
            .u()
            .ok()?
            .min(self.now_ms.saturating_add(SKEW_MS));
        let rec = self.st.app.seen.entry(conv).or_default();
        if up_to >= rec.up_to_ms {
            rec.up_to_ms = up_to;
            rec.owed = false;
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use crate::groups::flow::GroupMsg;
    use crate::state::AppState;

    /// A group message's own time is the sender's; a screen shows when this device got it. The mark is matched on the
    /// first and answered in the second.
    #[test]
    fn a_group_mark_is_matched_by_event_time_and_answered_in_this_devices_time() {
        let message = |id: &str, clock_ms: u64, at_ms: u64, outgoing: bool| -> GroupMsg {
            serde_json::from_value(serde_json::json!({
                "id": id, "senderAccount": "a", "senderDevice": "d", "epoch": 1, "text": "t",
                "atMs": at_ms, "outgoing": outgoing, "clockMs": clock_ms
            }))
            .expect("a group message")
        };
        let mut app = AppState::default();
        app.group_msgs.insert(
            "room".into(),
            vec![
                message("1", 100, 900, false),
                message("2", 200, 950, false),
                message("3", 300, 990, true),
            ],
        );
        app.seen.entry("room".into()).or_default().up_to_ms = 150;
        assert_eq!(app.seen_marks_view().marks.get("room"), Some(&900));
        app.seen.entry("room".into()).or_default().up_to_ms = 400;
        assert_eq!(app.seen_marks_view().marks.get("room"), Some(&950));
    }
}
