// SPDX-License-Identifier: MPL-2.0
//! A file asked for again from another of the person's own devices, once the Beacon no longer holds it.
//!
//! Sent from here (ADR-0407): the device that sent it puts the same ciphertext back with the same owner capability, so
//! it returns to the same place under the same read capability and nothing about the message changes.
//!
//! Received from someone else (ADR-0416): the sender's Beacon is not ours to write to, so a device that kept the sealed
//! bytes puts the same ciphertext on the person's own Beacon under a capability of its own, and tells only the account's
//! devices where it is. The message and its digest do not change, and the sender is told nothing.
//!
//! Both records are preference records with their own codecs (kind 14, ADR-0156), sent only to the account's own
//! devices; a client that does not know them consumes and ignores them:
//! the ask `{0: 14, 1: codec, 2: 1, 3: account_id, 4: blob_id}` and
//! the place `{0: 14, 1: codec, 2: 1, 3: account_id, 4: blob_id, 5: location, 6: read capability}`.
//!
//! Core holds no file bytes. The host keeps a sealed copy of what it uploaded or fetched ([`Core::kept_pool`]), reads
//! what was asked for ([`Core::file_wants`]) and hands the copy back ([`Core::answer_file_want`]), where it is checked
//! against the digest the message committed to before anything is sent. [`Core::sweep_kept_files`] names the copies to
//! drop once their message is gone.
use super::preferences::{KIND_PREFERENCE, eligible};
use super::*;
use crate::attach;
use crate::host::{BlobReceipt, KeptPool};
use crate::state::{BlobPlaceRec, OwnCopyRec};
use std::collections::BTreeSet;

const WANT_CODEC: [u8; 32] = [
    0x6b, 0x0e, 0x3f, 0x91, 0xd4, 0x27, 0x4a, 0xc8, 0x95, 0x1b, 0x7d, 0x52, 0xee, 0x03, 0xa9, 0x44,
    0x18, 0xc6, 0x5f, 0x2d, 0x80, 0xb3, 0x76, 0x0a, 0xf1, 0x39, 0xcd, 0x64, 0x9e, 0x22, 0x57, 0xbd,
];
const PLACE_CODEC: [u8; 32] = [
    0xa5, 0xd9, 0xb8, 0xd6, 0xf8, 0x02, 0x21, 0x10, 0x21, 0x1a, 0xd2, 0x75, 0x1d, 0x6d, 0xb7, 0x18,
    0xfe, 0x4c, 0xfa, 0x58, 0xb4, 0x4a, 0x34, 0x5b, 0x28, 0x7e, 0xf2, 0xc4, 0x51, 0xfb, 0xb7, 0xa8,
];
/// Copies put on our own Beacon, and places a sibling told us about, remembered at most (the reference Beacon holds 64
/// objects).
const MAX_COPIES: usize = 64;
/// Asks waiting to be answered, at most.
const MAX_WANTS: usize = 16;
/// Asks this device remembers having sent, and how soon the same file may be asked for again.
const MAX_ASKED: usize = 32;
const ASK_AGAIN_MS: u64 = 60_000;

pub(super) fn is_want(p: &V) -> bool {
    p.get(1).and_then(|v| v.b32()).ok() == Some(WANT_CODEC)
        && p.get(2).and_then(|v| v.u()).ok() == Some(1)
}

pub(super) fn is_place(p: &V) -> bool {
    p.get(1).and_then(|v| v.b32()).ok() == Some(PLACE_CODEC)
        && p.get(2).and_then(|v| v.u()).ok() == Some(1)
}

fn lives(expires_at_s: u64, now_s: u64) -> bool {
    expires_at_s == 0 || expires_at_s > now_s
}

/// A file someone else put on a Beacon: we hold no owner capability, and its reference names a place to fetch from. A file
/// sent straight device to device names none and is never put on a Beacon by its receiver.
fn from_a_beacon(a: &AttachRec) -> bool {
    a.owner_cap.is_none()
        && !a.direct
        && super::blobs::rec_ref(a).is_some_and(|r| !r.locations.is_empty() && r.read_cap.is_some())
}

impl crate::state::AppState {
    /// The record (with its owner capability) of a file sent from this device whose message is still shown: not deleted,
    /// not past its disappearing time, not view once, and not to someone this person blocked (AT-04).
    pub(crate) fn own_sent_file(&self, blob_id: &str, now_s: u64) -> Option<&AttachRec> {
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
                    && lives(m.social.expires_at_s, now_s)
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
                                && !m.redacted
                                && m.view_once.is_none()
                                && lives(m.expires_at_s, now_s)
                        })
                        .filter_map(move |m| self.group_attachments.get(room)?.get(&m.id))
                })
                .flat_map(|a| a.files())
                .find(ours)
        })
    }

    /// The record of a file received from someone else whose message is still shown: not deleted or removed by a
    /// moderator, not past its disappearing time, not view once, and not from someone this person blocked.
    pub(crate) fn received_file(&self, blob_id: &str, now_s: u64) -> Option<&AttachRec> {
        let theirs = |a: &&AttachRec| a.blob_id == blob_id && from_a_beacon(a);
        let chats = self
            .relationships
            .values()
            .filter(|r| !r.blocked)
            .flat_map(|r| r.messages.iter())
            .filter(|m| {
                !m.outgoing
                    && !m.deleted
                    && m.social.view_once.is_none()
                    && lives(m.social.expires_at_s, now_s)
            })
            .flat_map(|m| m.attachments.iter())
            .find(theirs);
        chats.or_else(|| {
            self.group_msgs
                .iter()
                .flat_map(|(room, log)| {
                    log.iter()
                        .filter(|m| {
                            !m.outgoing
                                && !m.deleted
                                && !m.redacted
                                && m.view_once.is_none()
                                && lives(m.expires_at_s, now_s)
                                && !self
                                    .relationships
                                    .values()
                                    .any(|r| r.blocked && r.peer_account_id == m.sender_account)
                        })
                        .filter_map(move |m| self.group_attachments.get(room)?.get(&m.id))
                })
                .flat_map(|a| a.files())
                .find(theirs)
        })
    }

    /// The BlobIDs of every file some message here still shows, so that kept copies of the others can be dropped
    /// (deletion closure, LOCAL_DATA_LIFECYCLE section 2). Blocking does not drop a copy; it only stops it being sent.
    fn shown_files(&self, now_s: u64) -> BTreeSet<&str> {
        let mut out = BTreeSet::new();
        for m in self
            .relationships
            .values()
            .flat_map(|r| r.messages.iter())
            .chain(self.relationship_history.values().flatten())
        {
            if !m.deleted && lives(m.social.expires_at_s, now_s) {
                out.extend(m.attachments.iter().map(|a| a.blob_id.as_str()));
            }
        }
        for (room, log) in &self.group_msgs {
            for m in log {
                if m.deleted || m.redacted || !lives(m.expires_at_s, now_s) {
                    continue;
                }
                if let Some(a) = self.group_attachments.get(room).and_then(|r| r.get(&m.id)) {
                    out.extend(a.files().map(|a| a.blob_id.as_str()));
                }
            }
        }
        out.extend(
            self.room_uploads
                .values()
                .flat_map(|u| u.files())
                .map(|a| a.blob_id.as_str()),
        );
        out
    }

    /// Whether any of `kept`, or any copy or place remembered here, is of a file no message shows any more.
    pub(crate) fn has_gone_files(&self, kept: &[String], now_s: u64) -> bool {
        let shown = self.shown_files(now_s);
        kept.iter()
            .chain(self.blob_copies.keys())
            .chain(self.blob_places.keys())
            .any(|id| !shown.contains(id.as_str()))
    }

    /// The BlobID of attachment `index` of `message_id` when it is a file received from someone else.
    fn received_at(&self, message_id: &str, index: usize, now_s: u64) -> Option<Hex> {
        let rec = if let Some(record) = self.room_attachment(message_id) {
            record.files().nth(index)?
        } else {
            self.relationships
                .values()
                .flat_map(|r| r.messages.iter())
                .find(|m| m.id == message_id && !m.outgoing)?
                .attachments
                .get(index)?
        };
        self.received_file(&rec.blob_id, now_s)
            .map(|a| a.blob_id.clone())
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

    /// Ask the account's other devices for a file one of them sent, or one received that they may still hold. `true` when
    /// an ask is on its way (now or less than a minute ago). The caller found the file gone from where it looked, so a
    /// place a sibling gave earlier is forgotten.
    pub(crate) fn ask_for_file(&mut self, message_id: &str, index: usize) -> bool {
        let now_s = self.now_s();
        let Some(blob_id) = self
            .st
            .app
            .sent_elsewhere(message_id, index)
            .or_else(|| self.st.app.received_at(message_id, index, now_s))
        else {
            return false;
        };
        self.st.app.blob_places.remove(&blob_id);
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

    /// One of our own devices asks for a file. It is noted only if this device sent it, or received it from someone else,
    /// and it may still be put back.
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
        if (self.st.app.own_sent_file(&blob_id, now_s).is_some()
            || self.st.app.received_file(&blob_id, now_s).is_some())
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
        let Some(ct) = ciphertext else {
            return false;
        };
        let Some(rec) = self.st.app.own_sent_file(blob_id, now_s).cloned() else {
            return self.copy_received_file(blob_id, ct);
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

    /// Put the sealed bytes of a received file on our own Beacon (ADR-0416). The capability is made once per file, so a
    /// repeat puts the same object in the same place.
    fn copy_received_file(&mut self, blob_id: &str, ct: &[u8]) -> bool {
        let now_s = self.now_s();
        let Some(r) = self
            .st
            .app
            .received_file(blob_id, now_s)
            .and_then(super::blobs::rec_ref)
        else {
            return false;
        };
        let length = ct.len() as u64;
        if length != r.plaintext_size + attach::TAG_LEN
            || attach::ciphertext_digest(ct) != r.ciphertext_digest
        {
            return false;
        }
        let Ok(id) = unhex(blob_id) else {
            return false;
        };
        let queued = self
            .st
            .app
            .outbox
            .iter()
            .any(|e| matches!(&e.purpose, Purpose::CopyBlob { blob_id: b } if b == blob_id));
        if queued {
            return true;
        }
        let rec = match self.st.app.blob_copies.get(blob_id) {
            Some(rec) => rec.clone(),
            None => {
                let (mut cap, mut rid) = ([0u8; 32], [0u8; 16]);
                self.rng.fill_bytes(&mut cap);
                self.rng.fill_bytes(&mut rid);
                while self.st.app.blob_copies.len() >= MAX_COPIES {
                    // The one given up simply runs out on the Beacon.
                    self.st.app.blob_copies.pop_first();
                }
                let rec = OwnCopyRec {
                    owner_cap: hex(&cap).into(),
                    request_id: hex(&rid),
                    location: None,
                };
                self.st
                    .app
                    .blob_copies
                    .insert(blob_id.to_string(), rec.clone());
                rec
            }
        };
        let (Ok(owner_cap), Ok(request_id)) = (unhex(&rec.owner_cap), unhex(&rec.request_id))
        else {
            return false;
        };
        self.enqueue(
            NetCall::PutBlob {
                blob_id: id,
                owner_cap,
                request_id,
                digest: r.ciphertext_digest.to_vec(),
                length,
            },
            Purpose::CopyBlob {
                blob_id: blob_id.to_string(),
            },
        );
        true
    }

    /// Our own Beacon stored the copy: tell the account's other devices where it is. A message deleted meanwhile takes the
    /// copy with it.
    pub(super) fn on_blob_copy(&mut self, blob_id: &str, receipt: Option<Vec<u8>>) {
        let now_s = self.now_s();
        let Some(receipt) = receipt.as_deref().and_then(BlobReceipt::from_bytes) else {
            return;
        };
        let Some(location) = receipt
            .locations
            .iter()
            .find(|l| attach::valid_location(l))
            .cloned()
        else {
            return;
        };
        let digest = self
            .st
            .app
            .received_file(blob_id, now_s)
            .and_then(super::blobs::rec_ref)
            .map(|r| r.ciphertext_digest);
        let Some(copy) = self.st.app.blob_copies.get_mut(blob_id) else {
            return;
        };
        copy.location = Some(location.clone());
        if digest != Some(receipt.digest) || !(16..=64).contains(&receipt.read_cap.len()) {
            self.drop_copy(blob_id);
            return;
        }
        let (Some((head, others)), Ok(id)) = (self.other_own_devices(), unhex(blob_id)) else {
            return;
        };
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(KIND_PREFERENCE)),
            (1, V::B(PLACE_CODEC.to_vec())),
            (2, V::U(1)),
            (3, V::B(head.account_id.to_vec())),
            (4, V::B(id)),
            (5, V::T(location)),
            (6, V::B(receipt.read_cap)),
        ]));
        for dev in others {
            self.deliver_sibling(&dev, &payload, true);
        }
    }

    /// One of our own devices says where it put a file. Taken only for a file we asked for and may still open.
    pub(super) fn on_file_place(&mut self, sender: &[u8; 16], p: &V) -> Option<()> {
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
        let location = p.get(5).ok()?.t().ok()?;
        let read_cap = p.get(6).ok()?.b().ok()?;
        let now_s = self.now_s();
        if !attach::valid_location(location)
            || !(16..=64).contains(&read_cap.len())
            || !self.st.app.blob_asked.contains_key(&blob_id)
            || self.st.app.received_file(&blob_id, now_s).is_none()
        {
            return None;
        }
        while self.st.app.blob_places.len() >= MAX_COPIES {
            self.st.app.blob_places.pop_first();
        }
        self.st.app.blob_places.insert(
            blob_id,
            BlobPlaceRec {
                location: location.to_string(),
                read_cap: hex(read_cap).into(),
            },
        );
        Some(())
    }

    /// Forget a copy we put on our own Beacon, and delete it there.
    fn drop_copy(&mut self, blob_id: &str) {
        let Some(copy) = self.st.app.blob_copies.remove(blob_id) else {
            return;
        };
        if let (Ok(id), Ok(owner_cap), Some(location)) =
            (unhex(blob_id), unhex(&copy.owner_cap), copy.location)
        {
            self.enqueue(
                NetCall::DeleteBlob {
                    blob_id: id,
                    owner_cap,
                    location,
                },
                Purpose::DeleteBlob {
                    blob_id: blob_id.to_string(),
                },
            );
        }
    }

    /// The host names the files it keeps sealed copies of; the answer is those no message here shows any more. Copies this
    /// device put on its own Beacon for such a file are deleted there, and places for them forgotten.
    pub(crate) fn sweep_kept_files(&mut self, kept: &[String]) -> Vec<String> {
        let now_s = self.now_s();
        let shown = self.st.app.shown_files(now_s);
        let gone: Vec<String> = kept
            .iter()
            .filter(|id| !shown.contains(id.as_str()))
            .cloned()
            .collect();
        let copies: Vec<String> = self
            .st
            .app
            .blob_copies
            .keys()
            .filter(|id| !shown.contains(id.as_str()))
            .cloned()
            .collect();
        let places: Vec<String> = self
            .st
            .app
            .blob_places
            .keys()
            .filter(|id| !shown.contains(id.as_str()))
            .cloned()
            .collect();
        for id in copies {
            self.drop_copy(&id);
        }
        for id in places {
            self.st.app.blob_places.remove(&id);
        }
        gone
    }

    /// Where the host should keep its sealed copy of `blob_id`, if at all: a file that another of the account's devices
    /// could come to ask for, or a photo that was `shown` and is not to be fetched again (ADR-0473).
    pub(crate) fn kept_pool(&mut self, blob_id: &str, shown: bool) -> Option<KeptPool> {
        let now_s = self.now_s();
        // A group message is made only after its files are stored, so at that moment the file is still an upload.
        let uploading = self
            .st
            .app
            .room_uploads
            .values()
            .flat_map(|u| u.files())
            .any(|a| a.blob_id == blob_id && a.owner_cap.is_some());
        let pool = if uploading || self.st.app.own_sent_file(blob_id, now_s).is_some() {
            KeptPool::Sent
        } else if self.st.app.received_file(blob_id, now_s).is_some() {
            KeptPool::Received
        } else {
            return None;
        };
        if shown {
            return Some(pool);
        }
        self.other_own_devices().map(|_| pool)
    }
}
