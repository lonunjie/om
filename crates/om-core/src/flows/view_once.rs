// SPDX-License-Identifier: MPL-2.0
//! ADR-0400 and ADR-0404: view once. A message marked `om.critical.view-once.v1` holds one picture, video or voice note. The
//! receiver's first opening empties the message's attachment references, which hold the content keys, and tells the
//! person's own other devices to do the same. The sender cannot open it at all. Nothing is sent to the other person.
//!
//! The note to our own devices is a preference record with its own codec (kind 14, ADR-0156), which a client that does
//! not know it consumes and ignores: `{0: 14, 1: codec, 2: 1, 3: account_id, 4: message_id}`.
use super::*;
use crate::api::ViewOnceMedia;

pub(super) const OPENED_CODEC: [u8; 32] = [
    0x1f, 0xc4, 0x88, 0x2a, 0x6e, 0xd1, 0x39, 0x74, 0xb0, 0x05, 0x9a, 0x3d, 0xe7, 0x52, 0xaf, 0x16,
    0x83, 0x4b, 0xfd, 0x20, 0xc9, 0x67, 0x1e, 0xb4, 0x58, 0x0c, 0x92, 0xe3, 0x3f, 0x7a, 0xd5, 0x41,
];
/// Remembered openings; the oldest by id give way past this.
const MAX_OPENED: usize = 4096;

/// What one attachment is, when it is a kind that can be viewed once.
pub(crate) fn media_of(atts: &[AttachRec]) -> Option<ViewOnceMedia> {
    let kind = blobs::rec_ref(atts.first()?)?.media_type;
    match kind.split('/').next()? {
        "image" => Some(ViewOnceMedia::Photo),
        "video" => Some(ViewOnceMedia::Video),
        "audio" => Some(ViewOnceMedia::Voice),
        _ => None,
    }
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    pub(super) fn forget_view_once(&mut self, message_id: &str) {
        for r in self.st.app.relationships.values_mut() {
            for m in r.messages.iter_mut() {
                if m.id == message_id && !m.outgoing && m.social.view_once.is_some() {
                    m.attachments.clear();
                }
            }
        }
        self.st.app.group_forget_view_once(message_id);
        let opened = &mut self.st.app.opened_once;
        opened.insert(message_id.to_string());
        while opened.len() > MAX_OPENED {
            opened.pop_first();
        }
    }

    /// `ConsumeViewOnce`: the host has the bytes and is about to show them. Accepted once.
    pub(super) fn consume_view_once(&mut self, op: &OperationId, conv: &str, message_id: &str) {
        // A group screen names the message by its file reference (`room/{room}/{id}`), which is what it opened.
        let message_id = message_id
            .strip_prefix("room/")
            .and_then(|r| r.split_once('/'))
            .map_or(message_id, |(_, id)| id);
        let openable = self.st.app.group_view_once_openable(conv, message_id)
            || self.st.app.relationships.get(conv).is_some_and(|r| {
                r.messages.iter().any(|m| {
                    m.id == message_id
                        && !m.deleted
                        && !m.outgoing
                        && m.social.view_once.is_some()
                        && !m.attachments.is_empty()
                })
            });
        if !openable {
            let outcome = OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
            self.record(op, "ConsumeViewOnce", outcome, None);
            return;
        }
        self.forget_view_once(message_id);
        self.record(
            op,
            "ConsumeViewOnce",
            OutcomeClass::Committed,
            Some(message_id.to_string()),
        );
        let Some(me) = self.st.device.as_ref() else {
            return;
        };
        let own: Vec<String> = me
            .peer_devices
            .iter()
            .filter(|p| p.3 && p.1 == me.account_id && p.2 != me.device_id)
            .map(|p| hex(&p.2))
            .collect();
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(preferences::KIND_PREFERENCE)),
            (1, V::B(OPENED_CODEC.to_vec())),
            (2, V::U(1)),
            (3, V::B(me.account_id.to_vec())),
            (4, V::T(message_id.to_string())),
        ]));
        for device in own {
            self.deliver_sibling(&device, &payload, true);
        }
    }

    /// One of our own devices opened it.
    pub(super) fn on_view_once_opened(&mut self, sender: &[u8; 16], p: &V) -> Option<()> {
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        let eligible = |d: &[u8; 16]| {
            (head.control.contains(d) || head.messaging.contains(d))
                && !head.quarantined.contains(d)
        };
        if p.get(3).ok()?.b32().ok()? != head.account_id
            || sender == &me
            || !eligible(sender)
            || !eligible(&me)
        {
            return None;
        }
        let id = p.get(4).ok()?.t().ok().filter(|t| t.len() <= 64)?;
        self.forget_view_once(id);
        Some(())
    }
}
