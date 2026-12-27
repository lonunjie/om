// SPDX-License-Identifier: MPL-2.0
//! ADR-0407: a file this account sent from one of its devices, asked for again by another of them once the Beacon no
//! longer holds it. The device that sent it puts the same ciphertext back with the same owner capability, so it returns to
//! the same place under the same read capability and nothing about the message changes.
//!
//! The ask is a preference record with its own codec (kind 14, ADR-0156), sent only to the account's own devices; a
//! client that does not know it consumes and ignores it: `{0: 14, 1: codec, 2: 1, 3: account_id, 4: blob_id}`.
//!
//! Core holds no file bytes. The host keeps a sealed copy of what it uploaded ([`Core::keeps_file`]), reads what was
//! asked for ([`Core::file_wants`]) and hands the copy back ([`Core::answer_file_want`]), where it is checked against the
//! digest the message committed to before anything is sent.
use super::preferences::{KIND_PREFERENCE, eligible};
use super::*;

const WANT_CODEC: [u8; 32] = [
    0x6b, 0x0e, 0x3f, 0x91, 0xd4, 0x27, 0x4a, 0xc8, 0x95, 0x1b, 0x7d, 0x52, 0xee, 0x03, 0xa9, 0x44,
    0x18, 0xc6, 0x5f, 0x2d, 0x80, 0xb3, 0x76, 0x0a, 0xf1, 0x39, 0xcd, 0x64, 0x9e, 0x22, 0x57, 0xbd,
];
/// Asks waiting to be answered, at most.
const MAX_WANTS: usize = 16;
/// Asks this device remembers having sent, and how soon the same file may be asked for again.
const MAX_ASKED: usize = 32;
const ASK_AGAIN_MS: u64 = 60_000;

pub(super) fn is_want(p: &V) -> bool {
    p.get(1).and_then(|v| v.b32()).ok() == Some(WANT_CODEC)
        && p.get(2).and_then(|v| v.u()).ok() == Some(1)
}

impl crate::state::AppState {
    /// The record (with its owner capability) of a file sent from this device whose message is still shown: not deleted,
    /// not past its disappearing time, not view once, and not to someone this person blocked (AT-04).
    pub(crate) fn own_sent_file(&self, blob_id: &str, now_s: u64) -> Option<&AttachRec> {
        let lives = |expires_at_s: u64| expires_at_s == 0 || expires_at_s > now_s;
        let ours = |a: &&AttachRec| a.blob_id == blob_id && a.owner_cap.is_some() && !a.direct;
        let chats = self
            .relationships
            .values()
            .filter(|r| !r.blocked)
            .flat_map(|r| r.messages.iter())
            .filter(|m| {
                m.outgoing
                    && !m.deleted
                    && m.social.view_once.is_none()
                    && lives(m.social.expires_at_s)
            })
            .flat_map(|m| m.attachments.iter())
            .find(ours);
        chats.or_else(|| {
            self.group_msgs
                .iter()
                .flat_map(|(room, log)| {
                    log.iter()
                        .filter(|m| {
                            m.outgoing
                                && !m.deleted
                                && m.view_once.is_none()
                                && lives(m.expires_at_s)
                        })
                        .filter_map(move |m| self.group_attachments.get(room)?.get(&m.id))
                })
                .flat_map(|a| a.files())
                .find(ours)
        })
    }

    /// Whether attachment `index` of `message_id` is a file this account sent from another device, which only that
    /// device can put back. Returns its BlobID.
    fn sent_elsewhere(&self, message_id: &str, index: usize) -> Option<Hex> {
        let rec = if let Some(record) = self.room_attachment(message_id) {
            let (room, id) = message_id.strip_prefix("room/")?.split_once('/')?;
            self.group_msgs
                .get(room)?
                .iter()
                .find(|m| m.id == id && m.outgoing && m.view_once.is_none())?;
            record.files().nth(index)?
        } else {
            self.relationships
                .values()
                .flat_map(|r| r.messages.iter())
                .find(|m| {
                    m.id == message_id && m.outgoing && !m.deleted && m.social.view_once.is_none()
                })?
                .attachments
                .get(index)?
        };
        (rec.owner_cap.is_none() && !rec.direct).then(|| rec.blob_id.clone())
    }
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// The account's other devices that may be asked or may ask, if this one may.
    pub(super) fn other_own_devices(&mut self) -> Option<(Acs, Vec<String>)> {
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if !eligible(&head, &me) {
            return None;
        }
        let others: Vec<String> = head
            .control
            .iter()
            .chain(&head.messaging)
            .filter(|d| **d != me && eligible(&head, d))
            .map(|d| hex(d))
            .collect();
        (!others.is_empty()).then_some((head, others))
    }

    /// Ask the account's other devices for a file one of them sent. `true` when an ask is on its way (now or less than a
    /// minute ago).
    pub(crate) fn ask_for_file(&mut self, message_id: &str, index: usize) -> bool {
        let Some(blob_id) = self.st.app.sent_elsewhere(message_id, index) else {
            return false;
        };
        let now = self.now_ms;
        if self
            .st
            .app
            .blob_asked
            .get(&blob_id)
            .is_some_and(|at| now < at.saturating_add(ASK_AGAIN_MS))
        {
            return true;
        }
        let Some((head, others)) = self.other_own_devices() else {
            return false;
        };
        let Ok(id) = unhex(&blob_id) else {
            return false;
        };
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(KIND_PREFERENCE)),
            (1, V::B(WANT_CODEC.to_vec())),
            (2, V::U(1)),
            (3, V::B(head.account_id.to_vec())),
            (4, V::B(id)),
        ]));
        let mut sent = false;
        for dev in others {
            sent |= self.deliver_sibling(&dev, &payload, true);
        }
        if sent {
            let asked = &mut self.st.app.blob_asked;
            asked.insert(blob_id, now);
            while asked.len() > MAX_ASKED {
                let Some(oldest) = asked
                    .iter()
                    .min_by_key(|(_, at)| **at)
                    .map(|(k, _)| k.clone())
                else {
                    break;
                };
                asked.remove(&oldest);
            }
        }
        sent
    }

    /// One of our own devices asks for a file. It is noted only if this device sent it and may still send it again.
    pub(super) fn on_file_want(&mut self, sender: &[u8; 16], p: &V) -> Option<()> {
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if p.get(3).ok()?.b32().ok()? != head.account_id
            || sender == &me
            || !eligible(&head, sender)
            || !eligible(&head, &me)
        {
            return None;
        }
        let blob_id = hex(&p.get(4).ok()?.b32().ok()?);
        let now_s = self.now_s();
        if self.st.app.own_sent_file(&blob_id, now_s).is_some()
            && self.st.app.blob_wants.len() < MAX_WANTS
        {
            self.st.app.blob_wants.insert(blob_id);
        }
        Some(())
    }

    /// The host's answer to an ask: its sealed copy, or `None` when it has none. `true` when an upload was queued. The
    /// ask is finished either way.
    pub(crate) fn answer_file_want(&mut self, blob_id: &str, ciphertext: Option<&[u8]>) -> bool {
        if !self.st.app.blob_wants.remove(blob_id) {
            return false;
        }
        let now_s = self.now_s();
        let (Some(ct), Some(rec)) = (
            ciphertext,
            self.st.app.own_sent_file(blob_id, now_s).cloned(),
        ) else {
            return false;
        };
        let (Ok(id), Some(owner_cap), Some(request_id), Some(r)) = (
            unhex(&rec.blob_id),
            rec.owner_cap.as_ref().and_then(|c| unhex(c).ok()),
            rec.request_id.as_ref().and_then(|c| unhex(c).ok()),
            super::blobs::rec_ref(&rec),
        ) else {
            return false;
        };
        if ct.len() as u64 != rec.ciphertext_len
            || crate::attach::ciphertext_digest(ct) != r.ciphertext_digest
        {
            return false;
        }
        let queued = self.st.app.outbox.iter().any(
            |e| matches!(&e.purpose, Purpose::RestoreBlob { blob_id: b } if *b == rec.blob_id),
        );
        if !queued {
            self.enqueue(
                NetCall::PutBlob {
                    blob_id: id,
                    owner_cap,
                    request_id,
                    digest: r.ciphertext_digest.to_vec(),
                    length: rec.ciphertext_len,
                },
                Purpose::RestoreBlob {
                    blob_id: rec.blob_id.clone(),
                },
            );
        }
        true
    }

    /// Whether the host should keep its sealed copy of `blob_id`: a file sent from here that another of the account's
    /// devices could come to ask for.
    pub(crate) fn keeps_file(&mut self, blob_id: &str) -> bool {
        let now_s = self.now_s();
        // A group message is made only after its files are stored, so at that moment the file is still an upload.
        let uploading = self
            .st
            .app
            .room_uploads
            .values()
            .flat_map(|u| u.files())
            .any(|a| a.blob_id == blob_id && a.owner_cap.is_some());
        (uploading || self.st.app.own_sent_file(blob_id, now_s).is_some())
            && self.other_own_devices().is_some()
    }
}
